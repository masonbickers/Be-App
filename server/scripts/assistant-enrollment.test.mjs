import assert from 'node:assert/strict';
import test from 'node:test';
import { enrollAssistantAccount } from '../lib/fitness/assistantEnrollment.js';

function fixture(entries = {}) {
  const rows = new Map(Object.entries(entries));
  const read = ref => ({ data: () => rows.get(ref) });
  return {
    rows,
    db: {
      doc: path => path,
      runTransaction: fn => fn({
        get: async ref => read(ref),
        set: (ref, row) => rows.set(ref, row),
      }),
    },
  };
}

test('self-service enrollment enables shared saves for the authenticated account only', async () => {
  const { db, rows } = fixture({ 'trainerPilotUsers/other': { enabled: false, timezone: 'UTC' } });
  await enrollAssistantAccount(db, 'member', { timezone: 'Asia/Makassar', sharedSavesVersion: 1 });
  assert.deepEqual(rows.get('trainerPilotUsers/member'), {
    enabled: true, selfService: true, writesViaService: true, timezone: 'Asia/Makassar',
  });
  assert.equal(rows.get('trainerPilotUsers/other').enabled, false);
  await enrollAssistantAccount(db, 'member', { timezone: 'Europe/London', sharedSavesVersion: 1 });
  assert.equal(rows.get('trainerPilotUsers/member').timezone, 'Asia/Makassar');
});

test('only a compatible app with a real timezone can opt in and disabled or pilot accounts stay protected', async () => {
  const { db, rows } = fixture({
    'trainerPilotUsers/blocked': { enabled: false, writesViaService: false, timezone: 'UTC' },
    'trainerPilotUsers/existing': { enabled: true, timezone: 'UTC', writesViaService: false, planIds: ['p'] },
  });
  const body = { timezone: 'Europe/London', sharedSavesVersion: 1 };
  await assert.rejects(enrollAssistantAccount(db, 'member', { timezone: '+08:00', sharedSavesVersion: 1 }), { status: 400 });
  await assert.rejects(enrollAssistantAccount(db, 'member', { ...body, sharedSavesVersion: 0 }), { status: 400 });
  await assert.rejects(enrollAssistantAccount(db, 'blocked', body), { status: 403 });
  await enrollAssistantAccount(db, 'existing', body);
  assert.deepEqual(rows.get('trainerPilotUsers/existing'), {
    enabled: true, selfService: true, timezone: 'UTC', writesViaService: true, planIds: ['p'],
  });
});
