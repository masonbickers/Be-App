import assert from 'node:assert/strict';
import test from 'node:test';
import { createNutritionWidget, nutritionWidgetSnapshot } from '../lib/fitness/nutritionWidget.js';

test('widget response contains only nutrition totals and respects the enrollment day', () => {
  const summary = { meals: [{ description: 'private' }], totals: {
    consumed: { kcal: 120, protein: 2.4, carbs: 30.2, fat: 0.6 },
    target: { kcal: 2000, protein: 100, carbs: 200, fat: 60 },
  } };
  const result = nutritionWidgetSnapshot(summary, '2026-12-05', 1796438400000);
  assert.equal(result.consumedCalories, 120);
  assert.equal(result.remainingCalories, 1880);
  assert.equal(result.mealCount, 1);
  assert.equal(result.date, '2026-12-05');
  assert.equal(JSON.stringify(result).includes('private'), false);
});

test('only the owning enrolled account can register, refresh, or receive a push', async () => {
  const records = new Map();
  const pushed = [];
  let now = 1796438400000;
  let enabled = true;
  const db = {
    collection() {
      return {
        doc(id) {
          return { id, get: async () => ({ data: () => records.get(id) }),
            set: async value => records.set(id, value), delete: async () => records.delete(id),
            update: async fields => records.set(id, { ...records.get(id), ...fields }) };
        },
        where(_field, _operator, uid) {
          return { limit: () => ({ get: async () => ({ docs: [...records].filter(([, v]) => v.uid === uid)
            .map(([id, v]) => ({ id, data: () => v })) }) }) };
        },
      };
    },
    runTransaction: async action => action({
      get: ref => ref.get(), set: (ref, row) => ref.set(row), delete: ref => ref.delete(), update: (ref, row) => ref.update(row),
    }),
  };
  const widget = createNutritionWidget({
    db, now: () => now, enabled: uid => enabled && uid === 'owner',
    account: async () => ({ disabled: false }), snapshot: async uid => ({ uid }),
    push: async token => { pushed.push(token); return 200; },
  });
  const uid = 'owner';
  const installation = 'a'.repeat(32);
  const apns = 'f'.repeat(64);
  await assert.rejects(() => widget.issue('other', installation, now / 1000), { status: 403 });
  const { credential } = await widget.issue(uid, installation, now / 1000);
  assert.equal(JSON.stringify([...records.values()]).includes(credential), false);
  await assert.rejects(() => widget.fetch(credential + 'a'), { status: 401 });
  await widget.register(credential, apns);
  assert.deepEqual(await widget.fetch(credential), { uid });
  await widget.notify('other');
  await widget.notify(uid);
  assert.deepEqual(pushed, [apns]);
  enabled = false;
  await assert.rejects(() => widget.fetch(credential), { status: 403 });
  enabled = true;
  await widget.revoke(credential);
  await assert.rejects(() => widget.fetch(credential), { status: 401 });
  const next = await widget.issue(uid, installation, now / 1000);
  now += 31 * 86400000;
  await assert.rejects(() => widget.fetch(next.credential), { status: 401 });
});

test('a committed meal triggers one notification even if the same request is retried', async () => {
  const { fitnessMutation } = await import('../lib/fitness/receipts.js');
  const receipts = new Map();
  let committed = false;
  let pushes = 0;
  let writes = 0;
  const db = {
    doc: path => path,
    async runTransaction(fn) {
      const pending = new Map();
      const result = await fn({
        get: path => ({ data: () => receipts.get(path) }),
        create: (path, row) => pending.set(path, row),
      });
      pending.forEach((row, path) => receipts.set(path, row));
      committed = true;
      return result;
    },
  };
  const change = fitnessMutation(db, 'owner', async () => {}, async () => {
    assert.equal(committed, true);
    pushes++;
  });
  const write = async () => { writes++; return { id: 'meal' }; };
  const args = ['mcp:create_meal', { name: 'meal' }, 'same-id', write];
  assert.deepEqual(await change(...args), { id: 'meal' });
  assert.deepEqual(await change(...args), { id: 'meal' });
  assert.equal(writes, 1);
  assert.equal(pushes, 1);
});
