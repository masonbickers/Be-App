import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantGarminReads } from '../lib/garmin/assistantReads.mjs';

function fixture({ connected = true, reconnectRequired = false } = {}) {
  const link = { connected, reconnectRequired, garminUserId: 'linked' };
  const activity = { activityId: 'run', startTime: '2026-12-01T21:30:00Z', distanceMeters: 5000,
    garminUserId: 'linked', rawGarminActivity: { secret: 'never-expose' } };
  const health = { kind: 'dailies', date: '2026-12-02', data: { steps: 1234, accessToken: 'never-expose' } };
  const records = {
    garmin_activities: [activity, { ...activity, activityId: 'old-link', garminUserId: 'previous' }],
    garminActivities: [activity], garmin_health: [health, { ...health, garminUserId: 'previous', data: { steps: 1 } }],
  };
  const db = {
    doc: path => path,
    getAll: async (path, options) => {
      assert.equal(path, 'users/me');
      assert.ok(options.fieldMask.every(field => !/token/i.test(field)));
      return [{ data: () => ({ integrations: { garmin: link } }) }];
    },
    collection(path) {
      const [, uid, name] = path.split('/');
      assert.equal(uid, 'me');
      let rows = records[name];
      return {
        where(key, op, value) {
          rows = rows.filter(row => op === '==' ? row[key] === value :
            typeof row[key] === typeof value && (op === '>=' ? row[key] >= value : row[key] < value));
          return this;
        },
        limit() { return this; },
        async get() { return { size: rows.length, docs: rows.map(row => ({ data: () => row })) }; },
      };
    },
  };
  return assistantGarminReads(db, { enrolled: async uid => {
    assert.equal(uid, 'me'); return { timezone: 'Asia/Makassar' };
  } });
}

test('activities respect local day, current link and own account, collapse duplicate deliveries and redact vendor payloads', async () => {
  const reader = fixture();
  const rows = await reader.readGarminActivities('me', '2026-12-02');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'run');
  assert.equal(rows[0].distanceKm, 5);
  assert.doesNotMatch(JSON.stringify(rows), /never-expose|garminUserId/);
  assert.deepEqual(await reader.readGarminActivities('me', '2026-12-01'), []);
});

test('daily metrics return only permitted numbers and units', async () => {
  assert.deepEqual(await fixture().readGarminRecovery('me', '2026-12-02'), [{ key: 'steps', value: 1234, unit: 'steps' }]);
});

test('unlink or reconnect-required blocks reads of saved records', async () => {
  for (const state of [{ connected: false }, { reconnectRequired: true }]) {
    const readers = fixture(state);
    for (const read of Object.values(readers)) await assert.rejects(read('me', '2026-12-02'), { code: 'garmin_connection_required' });
  }
});
