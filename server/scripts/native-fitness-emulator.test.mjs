import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { nativeFitnessRouter } from '../routes/native-fitness.js';
import { sharedFitnessStore } from '../lib/fitness/store.js';
import { createMealOutbox, mealBaseline } from '../../src/lib/nutrition/mealOutbox.mjs';

const project = 'demo-trainer-shared';
const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (process.env.GCLOUD_PROJECT !== project || !/^127\.0\.0\.1:\d+$/.test(host ?? '') ||
  !/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) throw Error('Requires dedicated loopback emulators');

test('native API replays exactly once, rejects stale edits and completes the same workout with both clients’ data', async t => {
  const firebase = initializeApp({ projectId: project }, 'native-fitness-' + randomUUID());
  t.after(() => deleteApp(firebase));
  const db = getFirestore(firebase);
  const auth = getAuth(firebase);
  async function account() {
    const email = randomUUID() + '@example.test';
    const password = randomUUID();
    const { uid } = await auth.createUser({ email, password, emailVerified: true });
    const response = await fetch('http://' + host + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=test-key', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(response.status, 200);
    return { uid, token: (await response.json()).idToken };
  }
  const owner = await account(), other = await account();
  const enrollment = { enabled: true, writesViaService: true, timezone: 'Asia/Makassar', planIds: ['fixture'] };
  const enrollmentRef = db.doc('trainerPilotUsers/' + owner.uid);
  await enrollmentRef.set(enrollment);
  const app = express();
  app.use(nativeFitnessRouter({ auth, db, fieldValue: FieldValue, selfServeAssistants: true,
    getAiConnections: async () => ({
      setup: () => ({ clients: [], connections: [], endpoint: null }),
      list: async () => ({ clients: [], connections: [], endpoint: null }),
    }), env: {
    ...process.env, APP_ENV: 'development', FIREBASE_PROJECT_ID: project, TRAINER_SHARED_ENABLED: '1',
    TRAINER_SHARED_ORIGIN: 'http://127.0.0.1:3000', TRAINER_SHARED_WORKLOAD_AUDIENCE: 'fixture',
    TRAINER_SHARED_WORKLOAD_SUBJECT: '123456789012345678901', TRAINER_SHARED_OWNER_UID: owner.uid,
  } }));
  const server = createServer(app).listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const call = (path, token, body) => fetch('http://127.0.0.1:' + server.address().port + path, {
    headers: { ...(token && { Authorization: 'Bearer ' + token }), ...(body && { 'Content-Type': 'application/json' }) },
    method: body ? 'POST' : 'GET', ...(body && { body: JSON.stringify(body) }),
  });
  assert.equal((await call('/status')).status, 401);
  assert.deepEqual(await (await call('/status', other.token)).json(), { shared: false });
  assert.deepEqual(await (await call('/status', owner.token)).json(), { shared: true });
  const shared = await sharedFitnessStore(db, { enrolled: async (uid, tx) => {
    assert.equal(uid, owner.uid);
    return (await (tx ? tx.get(enrollmentRef) : enrollmentRef.get())).data();
  } })(owner.uid);

  const day = '2026-11-30';
  const mealId = 'native-watermelon';
  const create = { requestId: 'created-on-device', action: 'create', id: mealId,
    payload: { title: 'Watermelon', mealType: 'Snack', dateKey: day, calories: 120, protein: 2.4,
      carbs: 30.2, fat: 0.6, fibre: 1.6, servingText: '400 g', source: 'manual' } };
  assert.equal((await call('/meals', other.token, create)).status, 403);
  const setup = { timezone: 'Asia/Makassar', sharedSavesVersion: 1 };
  const legacySave = (uid, token) => fetch(
    'http://' + process.env.FIRESTORE_EMULATOR_HOST + '/v1/projects/' + project +
      '/databases/(default)/documents/users/' + uid + '/meals/legacy-save', {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { title: { stringValue: 'Unaffected native meal' } } }),
    });
  if (process.env.BE_TEST_STAGING_RULES === '1') {
    assert.equal((await legacySave(other.uid, other.token)).status, 200);
    assert.equal((await legacySave(owner.uid, other.token)).status, 403);
  }
  assert.equal((await call('/ai-connections/enable', undefined, setup)).status, 401);
  assert.equal((await call('/ai-connections/enable', other.token, { ...setup, uid: owner.uid })).status, 400);
  const setupStatus = await fetch('http://127.0.0.1:' + server.address().port + '/ai-connections', {
    headers: { Authorization: 'Bearer ' + other.token, 'X-Be-Shared-Saves': '1' },
  });
  assert.equal((await setupStatus.json()).setupRequired, true);
  assert.equal((await call('/ai-connections/enable', other.token, setup)).status, 200);
  assert.deepEqual(await (await call('/status', other.token)).json(), { shared: true });
  if (process.env.BE_TEST_STAGING_RULES === '1') {
    assert.equal((await legacySave(other.uid, other.token)).status, 403);
  }
  assert.equal((await call('/meals', other.token, create)).status, 200);
  assert.equal((await db.doc(`users/${owner.uid}/meals/${mealId}`).get()).exists, false);
  const otherPlan = db.doc(`users/${other.uid}/plans/self-service-plan`);
  await otherPlan.set({ isActive: true, startDateKey: day, weeks: [{ days: [{ day: 'Mon',
    sessions: [{ id: 'other-row', title: 'Strength', blocks: [{ items: [{ name: 'Row', sets: 3 }] }] }],
  }] }] });
  const otherStore = await sharedFitnessStore(db, { enrolled: async (uid, tx) => {
    const ref = db.doc('trainerPilotUsers/' + uid);
    return (await (tx ? tx.get(ref) : ref.get())).data();
  } })(other.uid);
  const otherSession = (await otherStore.workout(day)).session;
  assert.equal(otherSession.planId, otherPlan.id);
  const sets = [{ exerciseId: otherSession.exercises[0].id, setNumber: 1, reps: 8, completed: true }];
  const draft = { sessionKey: otherSession.sessionKey, planVersion: otherSession.version, expectedVersion: 0, sets };
  const saveSets = () => otherStore.mutation('mcp:record_workout_sets', draft, 'self-service-set',
    tx => otherStore.saveWorkout(tx, day, draft));
  assert.deepEqual(await saveSets(), await saveSets());
  assert.equal((await otherStore.workout(day)).log.sets[0].reps, 8);
  assert.equal((await db.doc(`users/${owner.uid}/trainerWorkoutDrafts/${otherSession.sessionKey}`).get()).exists, false);

  const disk = new Map();
  const storage = { getItem: async key => disk.get(key), setItem: async (key, value) => disk.set(key, value) };
  let loseReply = true;
  const replay = { storage, currentUid: () => owner.uid, send: async command => {
    const reply = await call('/meals', owner.token, command);
    assert.equal(reply.status, 200, await reply.clone().text());
    assert.deepEqual(await reply.json(), { id: mealId, version: 1 });
    if (loseReply) throw Error('response lost after commit');
  } };
  const device = createMealOutbox(replay);
  await device.enqueue(owner.uid, create);
  await device.flush(owner.uid);
  loseReply = false;
  await createMealOutbox(replay).flush(owner.uid);
  const mealRef = db.doc(`users/${owner.uid}/meals/${mealId}`);
  assert.equal((await mealRef.get()).get('fibre'), 1.6);
  assert.deepEqual((await shared.activeMeal(mealId)).meal.serving, { quantity: 400, unit: 'g' });
  assert.equal((await shared.daily(day)).totals.consumed.kcal, 120);
  const disconnectedEdit = { action: 'correct', requestId: 'offline-edit', id: mealId,
    baseline: mealBaseline((await mealRef.get()).data()), payload: { title: 'Offline edit' } };
  // Apply an MCP-shaped correction before the phone reconnects.
  await shared.mutation('mcp:correct_meal', { kcal: 105 }, 'mcp-correction', tx =>
    shared.remedyMeal(tx, mealId, 1, 'correct', { kcal: 105 }, value => value));
  const stale = await call('/meals', owner.token, disconnectedEdit);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'version_conflict');
  assert.equal((await mealRef.get()).get('calories'), 105);
  const correction = { ...disconnectedEdit, requestId: 'reviewed-edit', baseline: mealBaseline((await mealRef.get()).data()),
    payload: { servingText: '350 g', notes: 'Reviewed' } };
  assert.equal((await call('/meals', owner.token, correction)).status, 200);
  const beforeRemoval = (await mealRef.get()).data();
  assert.equal(beforeRemoval.fibre, 1.6);
  const remove = { action: 'void', requestId: 'offline-delete', id: mealId, baseline: mealBaseline(beforeRemoval) };
  for (let count = 0; count < 2; count++) assert.equal((await call('/meals', owner.token, remove)).status, 200);
  assert.equal((await mealRef.get()).exists, false);
  assert.equal((await shared.daily(day)).totals.consumed.kcal, 0);

  await db.doc(`users/${owner.uid}/plans/fixture`).set({ startDateKey: day, weeks: [{ days: [{ day: 'Mon',
    sessions: [{ id: 'planned-row', title: 'Strength', blocks: [{ items: [{ name: 'Row', sets: 3 }] }] }],
  }] }] });
  const { session } = await shared.workout(day);
  const workoutDraft = { sessionKey: session.sessionKey, planVersion: session.version, expectedVersion: 0,
    sets: [{ exerciseId: session.exercises[0].id, setNumber: 2, weightKg: 22, reps: 7, completed: true, notes: 'MCP set' }] };
  await shared.mutation('mcp:record_workout_sets', workoutDraft, 'mcp-set', tx => shared.saveWorkout(tx, day, workoutDraft));
  const logRef = db.doc(`users/${owner.uid}/sessionLogs/${session.sessionKey}`);
  await logRef.set({ garminSync: { workoutId: 'fixture-garmin' }, photoRefs: ['private-photo'], note: 'preserve' });
  const workout = { draftId: 'native-finish', completedAtMs: Date.parse(day + 'T02:00:00Z'), sessionKey: session.sessionKey,
    planId: 'fixture', identity: { expectedSessionId: 'planned-row' }, completion: { notes: 'native workout' },
    activity: { title: 'Strength', photoUrls: ['https://example.test/photo.jpg'], strengthLog: { entries: [
      { title: 'Row', performed: { notes: 'native exercise', setLogs: [{ set: 1, reps: 9, loadKg: 20, completed: true }] } },
    ] } } };
  for (let count = 0; count < 2; count++) {
    const reply = await call('/workouts/complete', owner.token, workout);
    assert.equal(reply.status, 200, await reply.clone().text());
    assert.equal((await reply.json()).id, 'session_' + session.sessionKey);
  }
  const workouts = await db.collection(`users/${owner.uid}/trainSessions`).get();
  assert.equal(workouts.size, 1);
  const saved = workouts.docs[0].data();
  assert.equal(saved.garminSync.workoutId, 'fixture-garmin');
  assert.equal(saved.strengthLog.entries[0].performed.notes, 'native exercise');
  assert.deepEqual(saved.strengthLog.entries[0].performed.setLogs.map(set => [set.set, set.reps]), [[1, 9], [2, 7]]);
  assert.deepEqual((await logRef.get()).data().photoRefs, ['private-photo']);
  const completed = (await shared.workout(day)).log;
  assert.equal(completed.completed, true);
  assert.deepEqual(completed.sets.map(set => [set.setNumber, set.reps]), [[1, 9], [2, 7]]);
  assert.equal((await call('/workouts/complete', owner.token, { ...workout, draftId: 'duplicate-finish' })).status, 409);
  const bali = { requestId: 'bali-create', action: 'bali', id: 'bali_2026-09-16_dinner',
    payload: { date: '2026-09-16', mealId: 'chicken_potatoes', values: { calories: 785, protein: 45, carbs: 70, fat: 20 },
      actual: { title: 'Replacement dinner' }, saveToMyMeals: true } };
  assert.equal((await call('/meals', owner.token, bali)).status, 200);
  assert.equal((await call('/meals', owner.token, bali)).status, 200);
  const baliRef = db.doc(`users/${owner.uid}/meals/${bali.id}`);
  assert.equal((await baliRef.get()).get('planSlot'), 'dinner');
  const { baliMealRevision } = await import('../../src/train/data/baliMeals.js');
  const expectedRevision = baliMealRevision((await baliRef.get()).data());
  const replace = { ...bali, requestId: 'bali-replace', payload: { ...bali.payload, intent: 'update', expectedRevision,
    mealId: 'bolognese', actual: { title: 'Updated dinner' } } };
  assert.equal((await call('/meals', owner.token, replace)).status, 200);
  assert.equal((await baliRef.get()).get('planMealId'), 'chicken_potatoes');
  assert.equal((await call('/meals', owner.token, { ...replace, requestId: 'stale-bali' })).status, 409);
  assert.ok((await db.doc(`users/${owner.uid}/mealTemplates/bali_replacement_bali-replace`).get()).exists);

  const snapshot = await logRef.get();
  const tick = value => value ? value.seconds + ':' + value.nanoseconds : null;
  const target = { sessionKey: session.sessionKey, planId: 'fixture' };
  const edit = { ...target, requestId: 'edit-existing', action: 'edit', id: workouts.docs[0].id,
    expectedLog: tick(snapshot.get('updatedAt')), expectedRecord: tick(saved.updatedAt), changes: { notes: 'Updated native notes' } };
  assert.equal((await call('/workouts/change', owner.token, edit)).status, 200);
  assert.equal((await call('/workouts/change', owner.token, edit)).status, 200);
  assert.equal((await call('/workouts/change', owner.token, { ...edit, requestId: 'stale-edit' })).status, 409);
  const current = (await workouts.docs[0].ref.get()).data();
  assert.equal(current.notes, 'Updated native notes');
  assert.equal(current.garminSync.workoutId, 'fixture-garmin');
  assert.deepEqual(current.strengthLog, saved.strengthLog);
  const skip = { ...edit, action: 'skip', requestId: 'skip', expectedLog: tick((await logRef.get()).get('updatedAt')),
    expectedRecord: tick(current.updatedAt), changes: {} };
  assert.equal((await call('/workouts/change', owner.token, skip)).status, 200);
  assert.equal((await shared.workout(day)).log.completed, false);
  const reopen = { ...skip, action: 'reopen', requestId: 'reopen',
    expectedLog: tick((await logRef.get()).get('updatedAt')), expectedRecord: tick((await workouts.docs[0].ref.get()).get('updatedAt')) };
  assert.equal((await call('/workouts/change', owner.token, reopen)).status, 200);
  assert.equal((await logRef.get()).get('status'), 'planned');
  assert.deepEqual((await workouts.docs[0].ref.get()).get('strengthLog'), saved.strengthLog);

});
