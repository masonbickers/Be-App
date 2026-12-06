import assert from 'node:assert/strict';
import test from 'node:test';
import { createTrainerMcpApp } from '@trainer/mcp-engine';
import { registerTrainerTools } from '../node_modules/@trainer/mcp-engine/mcp/tools.mjs';
import { reminderTime } from '../lib/fitness/agentReminderTime.mjs';

test('requires an explicit offset and supports valid UTC timestamps', () => {
  const now = Date.parse('2026-12-06T13:00:00Z');
  assert.equal(reminderTime('2026-12-07T07:00:00+08:00', now), Date.parse('2026-12-06T23:00:00Z'));
  assert.equal(reminderTime('2026-12-07T07:00:00.000Z', now), Date.parse('2026-12-07T07:00:00Z'));
  for (const invalid of ['2026-12-07T07:00', '2027-02-29T07:00:00Z', '2026-12-06T13:00:30Z', '2027-12-15T07:00:00Z']) {
    assert.equal(reminderTime(invalid, now), null);
  }
});

test('the scoped MCP write uses the authenticated account and the existing idempotency wrapper', async () => {
  const tools = new Map();
  const principal = { extra: { uid: 'owner' }, scopes: ['meals:read'] };
  const transaction = {};
  const args = { request_id: 'once', confirm: true, scheduledFor: '2026-12-20T07:00:00+08:00', title: 'Training', body: 'Go for a run.' };
  let writes = 0;
  let grantChecks = 0;
  registerTrainerTools({ registerTool: (name, config, run) => tools.set(name, { config, run }) }, {
    principal, store: {}, agentReminders: true, log: () => {},
    resourceMetadata: 'https://example.com/.well-known/oauth-protected-resource/mcp',
    oauth: { async authorizeMutation(tx, user, scope) {
      assert.equal(tx, transaction);
      assert.equal(user.extra.uid, 'owner');
      assert.equal(scope, 'reminders:write');
      grantChecks++;
    } },
    fitnessStore: {
      async mutation(operation, value, id, perform, authorize) {
        assert.equal(operation, 'mcp:schedule_reminder');
        assert.equal(id, 'mcp:once');
        assert.deepEqual(value, args);
        await authorize(transaction);
        return perform(transaction);
      },
      scheduleAgentReminder(tx, value) {
        assert.equal(tx, transaction);
        assert.deepEqual(value, args);
        writes++;
        return { id: 'new-reminder', status: 'pending' };
      },
    },
  });
  const schedule = tools.get('schedule_reminder');
  assert.deepEqual(schedule.config._meta.securitySchemes[0].scopes, ['reminders:write']);
  assert.equal(schedule.config.inputSchema.safeParse({ ...args, confirm: false }).success, false);
  assert.equal((await schedule.run(args)).structuredContent.error.code, 'insufficient_scope');
  assert.equal(writes, 0);
  principal.scopes.push('reminders:write');
  assert.equal((await schedule.run(args)).structuredContent.id, 'new-reminder');
  assert.equal(writes, 1);
  assert.equal(grantChecks, 1);
  assert.equal(typeof createTrainerMcpApp, 'function');
});
