import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createTrainerMcpApp } from '@trainer/mcp-engine';
import { createSharedDashboardApp } from '@trainer/mcp-engine/dashboard';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { sharedFitnessStore } from '../lib/fitness/store.js';
import { migrateProgrammeIdentity } from '../lib/fitness/programmeMigration.js';
import { normalizeTrainingPlan, resolveTrainingSession } from '../../src/lib/train/trainingSessionModel.mjs';
const projectId = 'demo-trainer-shared';
if (process.env.GCLOUD_PROJECT !== projectId || !/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) throw Error('Dedicated emulator required');
test('shared programme commands preserve identities, sets, isolation and transaction receipts', async t => {
  const app = initializeApp({ projectId }, randomUUID());
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  const uid = randomUUID(), other = randomUUID();
  const enroll = id => db.doc('trainerPilotUsers/' + id);
  const fixture = { enabled: true, writesViaService: true, programmeManagement: true, timezone: 'Asia/Makassar', planIds: [] };
  for (const account of [uid,other]) await enroll(account).set(fixture);
  const identity = {
    enrolled: async (id, tx) => (await (tx ? tx.get(enroll(id)) : enroll(id).get())).data(),
    isEnrolled: async id => (await enroll(id).get()).data()?.enabled === true,
  };
  const stores = sharedFitnessStore(db, identity);
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const redirectUri = origin + '/callback';
  const resource = origin + '/mcp';
  const client_id = 'be-production-chatgpt';
  const mcp = createTrainerMcpApp({
    origin, apiKey: 'test', authEmulator: '127.0.0.1:9099',
    store: db, fitnessStore: stores, sharedIdentity: identity, allowedUids: new Set([uid, other]),
    auth: { getUser: async () => ({ disabled: false }) },
    clients: [{ client_id, client_name: 'ChatGPT', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' }],
    renewableRefresh: true, programmeManagement: true, agentReminders: true,
    isFitnessError: error => Number.isInteger(error.status), log() {},
  });
  const web = createSharedDashboardApp({
    origin, access: { user: async () => uid }, allowedUids: new Set([uid]),
    fitnessStore: stores, isFitnessError: error => Number.isInteger(error.status), programmeManagement: true,
  });
  server.on('request', (req, res) => (req.url.startsWith('/schedule/') ? web : mcp)(req, res));
  const webSchedule = async (start, end) => {
    const response = await fetch(origin + '/schedule/' + start + '/' + end);
    assert.equal(response.status, 200);
    return (await response.json()).sessions;
  };
  const secret = () => randomBytes(32).toString('base64url');
  const digest = value => createHash('sha256').update(value);
  async function authorize(account, scopes) {
    const code = secret(), verifier = secret(), now = Date.now();
    await db.collection('trainerMcpCodes').doc(digest(code).digest('hex')).create({
      uid: account, authTime: Math.floor(now / 1000), clientId: client_id, redirectUri,
      challenge: digest(verifier).digest('base64url'), resource, scopes, expiresAt: now + 120_000,
    });
    const response = await fetch(origin + '/token', { method: 'POST', body: new URLSearchParams({
      client_id, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, resource,
    }) });
    assert.equal(response.status, 200);
    return (await response.json()).access_token;
  }
  async function rpc(token, method, params = {}) {
    const response = await fetch(resource, { method: 'POST', headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    assert.equal(response.status, 200);
    return (await response.json()).result;
  }
  const tool = (token, name, args) => rpc(token, 'tools/call', { name, arguments: args });
  const call = async (method,args,id=uid, requestId=randomUUID()) => {
    const store = await stores(id);
    return store.mutation(method,args,requestId,tx => store[method](tx,args));
  };
  const start = '2090-01-02'; // Monday
  const days = Array.from({length:7},(_,i) => new Date(Date.parse(start)+86400000*i).toISOString().slice(0,10));
  const gym = {type:'strength',title:'Gym',exercises:[{name:'Row',sets:3,reps:8,weightKg:40,restSeconds:90}]};
  const run = {type:'run',title:'Intervals',steps:[{stepType:'warmup',durationSec:600},{stepType:'work',distanceMeters:400,repeats:6,paceSecondsPerKm:250},{stepType:'cooldown',durationSec:300}]};
  const input = {title:'Hybrid',start,sessions:[{day:start,session:run},...days.map((day,i)=>({day,session:i%2?run:gym}))]};
  await enroll(other).update({programmeManagement:false});
  await assert.rejects(call('createProgramme',input,other),/programme_write_not_enabled/);
  await enroll(other).update({programmeManagement:true});
  const ownerToken = await authorize(uid, ['workouts:read', 'programmes:write']);
  const readOnly = await authorize(uid, ['workouts:read']);
  const otherToken = await authorize(other, ['workouts:read', 'programmes:write']);
  const listing = await rpc(ownerToken, 'tools/list');
  assert.ok(listing.tools.some(item => item.name === 'reschedule_planned_session'));
  assert.ok(listing.tools.some(item => item.name === 'schedule_reminder'));
  const args = { ...input, request_id: 'create' };
  assert.equal((await tool(readOnly, 'create_training_programme', args)).structuredContent.error.code, 'insufficient_scope');
  const created = (await tool(ownerToken, 'create_training_programme', args)).structuredContent;
  assert.ok(created.planId, JSON.stringify(created));
  assert.deepEqual((await tool(ownerToken, 'create_training_programme', args)).structuredContent, created);
  const range = { start, end: days[6] };
  const mcpSchedule = (await tool(ownerToken, 'get_training_schedule', range)).structuredContent.sessions;
  assert.equal(mcpSchedule.length, 8);
  assert.deepEqual(await webSchedule(start, days[6]), mcpSchedule);
  assert.equal((await tool(otherToken, 'get_training_schedule', range)).structuredContent.sessions.length, 0);
  const savedProgramme = db.doc('users/' + uid + '/plans/' + created.planId);
  assert.ok((await savedProgramme.get()).data().updatedAt, 'programme is visible to native recent-plan queries');

  const read = async id => (await stores(id ?? uid)).trainingSchedule({start,end:days[6]});
  const rows = (await read()).sessions;
  assert.equal(rows.length,8);
  assert.equal((await read(other)).sessions.length,0);
  const [early,later] = rows;
  const store = await stores(uid);
  const {session} = await store.workout(start,later.sessionKey);
  const command = {sessionKey:later.sessionKey,planVersion:session.version,expectedVersion:0,sets:[{exerciseId:session.exercises[0].id,setNumber:1,reps:8,weightKg:40,completed:true}]};
  await store.mutation('record_sets',command,'sets',tx=>store.saveWorkout(tx,start,command));
  const edit = {planId:created.planId,expectedUpdateTime:early.expectedUpdateTime,sessionKey:early.sessionKey,confirm:true};
  await assert.rejects(call('editProgramme',edit,other),/unknown_programme/);
  await Promise.all([call('editProgramme',edit,uid,'remove'),call('editProgramme',edit,uid,'remove')]);
  assert.equal((await store.workout(start,later.sessionKey)).log.sets[0].weightKg,40);
  const after = (await read()).sessions;
  assert.equal(after[0].sessionKey,later.sessionKey);
  await assert.rejects(call('editProgramme',{...edit,expectedUpdateTime:after[0].expectedUpdateTime,sessionKey:later.sessionKey,session:gym}),/session_has_history/);
  const move = {...edit,sessionKey:after[1].sessionKey,expectedUpdateTime:after[1].expectedUpdateTime,day:days[3],position:0}; delete move.confirm;
  const race = await Promise.all([
    tool(ownerToken, 'reschedule_planned_session', { ...move, request_id: 'move-first' }),
    tool(ownerToken, 'reschedule_planned_session', { ...move, position: 1, request_id: 'move-second' }),
  ]);
  assert.equal(race.filter(result => !result.isError).length, 1);
  assert.equal(race.find(result => result.isError).structuredContent.error.code, 'programme_changed');
  const moved = (await read()).sessions.find(s=>s.sessionKey===move.sessionKey);
  assert.equal(moved.day,days[3]);
  assert.equal((await webSchedule(start, days[6])).find(row => row.sessionKey === move.sessionKey).day, days[3]);
  const add = {planId:created.planId, expectedUpdateTime:moved.expectedUpdateTime, day:days[6], session:gym};
  const added = await call('editProgramme',add,uid,'add');
  assert.deepEqual(await call('editProgramme',add,uid,'add'),added);
  const month = await store.trainingSchedule({start:'2090-01-01',end:'2090-01-31'});
  const addedRow = month.sessions.find(row=>row.sessionKey===added.sessionKey);
  assert.equal(addedRow.day,days[6]);
  const revise = {planId:created.planId,sessionKey:added.sessionKey,expectedUpdateTime:addedRow.expectedUpdateTime,
    session:{...gym,title:'Tempo strength',exercises:[{...gym.exercises[0],reps:6,weightKg:45}]}};
  await call('editProgramme',revise);
  const single = await store.trainingSchedule({start:days[6],end:days[6]});
  assert.equal(single.sessions.find(row=>row.sessionKey===added.sessionKey).blocks[0].items[0].reps,6);
  await assert.rejects(call('editProgramme',{...add,session:run},uid,'add'),/idempotency_conflict/);
  const currentIdentity = {permanentSessionKey: moved.sessionKey, prescriptionVersion: 1};
  const assertNative = identity => db.runTransaction(tx => store.assertNativeSession(tx, {planId:created.planId, sessionKey:moved.sessionKey,identity}));
  await assert.rejects(assertNative({expectedSessionTitle:moved.title}),/workout-conflict/);
  await assert.rejects(assertNative({...currentIdentity,prescriptionVersion:99}),/workout-conflict/);
  await assertNative(currentIdentity);
  const irregular = db.doc('users/'+uid+'/plans/irregular');
  await irregular.set({startDateKey:start,weeks:[{days:[null]}]});
  await assert.rejects(migrateProgrammeIdentity(db,uid,'irregular'),/legacy_layout_requires_review/);
  assert.equal((await irregular.get()).data().programmeSchema,undefined);
  const plan = db.doc('users/'+uid+'/plans/'+created.planId);
  const mobile = normalizeTrainingPlan({...(await plan.get()).data(),id:created.planId});
  assert.equal(resolveTrainingSession(mobile,move.sessionKey).session.dateKey,days[3]);
  assert.equal((await store.dashboard(start)).session.sessionKey,later.sessionKey);
  const legacy = db.doc('users/'+uid+'/plans/legacy');
  const historical = {startDateKey:start,weeks:[{days:['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map((day,i)=>({day,sessions:i?[]:[{title:'Old',blocks:[{items:gym.exercises}]}]}))}]};
  await legacy.set(historical);
  await enroll(uid).update({planIds:['legacy',created.planId]});
  const pastStore = await stores(uid);
  const key = 'legacy_0_0_0';
  const before = (await pastStore.workout(start,key)).session;
  assert.deepEqual(await migrateProgrammeIdentity(db,uid,'legacy'),{changed:true});
  assert.deepEqual(await migrateProgrammeIdentity(db,uid,'legacy'),{changed:false});
  assert.deepEqual((await pastStore.workout(start,key)).session,before);
  await legacy.update({programmeRevision:2});
  await assert.rejects(migrateProgrammeIdentity(db,uid,'legacy',{rollback:true}),/programme_changed_after_migration/);
  await legacy.update({programmeRevision:null});
  assert.deepEqual(await migrateProgrammeIdentity(db,uid,'legacy',{rollback:true}),{changed:true});
  assert.deepEqual((await legacy.get()).data().weeks,historical.weeks);
  assert.deepEqual((await pastStore.workout(start,key)).session,before);
});
