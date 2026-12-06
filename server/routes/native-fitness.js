import { programmeEnabled } from '../lib/fitness/programmeEnabled.js';
import express from 'express';
import { FitnessError, privateStagingUid, sharedAccess, sharedAccessConfig, verifiedStagingUid } from '../lib/fitness/access.js';
import { enrollAssistantAccount } from '../lib/fitness/assistantEnrollment.js';
import { safeRecordId } from '../lib/fitness/receipts.js';
import { sharedFitnessStore } from '../lib/fitness/store.js';
import { completeNativeWorkout } from '../lib/fitness/nativeCompletion.js';

import { changeWorkout } from '../lib/fitness/nativeChanges.js';

const record = value => value && typeof value === 'object' && !Array.isArray(value);

export function nativeFitnessRouter({ env, auth, db, fieldValue, getAiConnections, syntheticUids, selfServeAssistants = false }) {
  const config = sharedAccessConfig(env);
  if (!config) return null;
  if (auth.app?.options?.projectId !== config.projectId || db.projectId !== config.projectId) throw Error('Invalid native fitness project');
  if (selfServeAssistants && !['staging', 'development'].includes(env.APP_ENV)) throw new Error('Self-service rollout is staging only');
  if (syntheticUids && env.APP_ENV !== 'development') throw new Error('Synthetic users require emulators');
  const personal = privateStagingUid(env);
  const allowed = new Set(syntheticUids ?? [
    env.TRAINER_SHARED_OWNER_UID, env.APP_ENV === 'staging' ? env.TRAINER_SHARED_TEST_UID : null, personal,
    verifiedStagingUid(env),
  ].filter(Boolean));
  const access = sharedAccess({ config, auth, db });
  const stores = sharedFitnessStore(db, access);
  const router = express.Router();

  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  async function canDeferEmailVerification(uid) {
    if (uid !== personal) return false;
    const enrollment = (await db.doc('trainerPilotUsers/' + uid).get()).data();
    return enrollment?.enabled === true && enrollment.writesViaService === true &&
      enrollment.allowUnverifiedNative === true;
  }

  const handler = (fn, { allowDeferredVerification = false } = {}) => async (req, res) => {
    try {
      const token = /^Bearer ([^\s]+)$/i.exec(req.get('authorization') || '')?.[1];
      const uid = await access.verifiedUid(token, allowDeferredVerification ? canDeferEmailVerification : undefined);
      return res.json(await fn(uid, req));
    } catch (error) {
      if (error instanceof FitnessError || (error?.status === 404 && error.code === 'not_found')) {
        return res.status(error.status).json({ code: error.code });
      }
      console.error(JSON.stringify({ event: 'native_fitness_unavailable' }));
      return res.status(503).json({ code: 'service_unavailable' });
    }
  };
  // Turning off enrollment must preserve saves for accounts already migrated.
  const supportsEnrolledAccounts = env.APP_ENV === 'staging' || selfServeAssistants;
  async function pilot(uid) {
    if (!allowed.has(uid) && !supportsEnrolledAccounts) return false;
    const enrollment = (await db.doc('trainerPilotUsers/' + uid).get()).data();
    return enrollment?.enabled === true && enrollment.writesViaService === true &&
      (allowed.has(uid) || enrollment.selfService === true);
  }
  const core = fn => handler(fn, { allowDeferredVerification: true });
  router.get('/status', core(async uid => ({ shared: await pilot(uid) })));
  router.use(express.json({ limit: '512kb' }));
  if (getAiConnections) {
    async function manager() {
      const connections = await getAiConnections();
      if (!connections) throw new FitnessError(404, 'not_found');
      return connections;
    }
    async function manageConnections(uid) {
      if (!allowed.has(uid) && !supportsEnrolledAccounts) throw new FitnessError(403, 'not_enrolled');
      const enrollment = await access.enrolled(uid);
      if (!allowed.has(uid) && enrollment.selfService !== true) throw new FitnessError(403, 'not_enrolled');
      return manager();
    }
    router.get('/ai-connections', handler(async (uid, req) => {
      if (!selfServeAssistants || req.get('x-be-shared-saves') !== '1') return (await manageConnections(uid)).list(uid);
      const enrollment = (await db.doc('trainerPilotUsers/' + uid).get()).data();
      if (enrollment && enrollment.enabled !== true) throw new FitnessError(403, 'not_enrolled');
      const active = await pilot(uid);
      const connections = await manager();
      const payload = active || allowed.has(uid) ? await connections.list(uid) : connections.setup();
      return { ...payload, setupRequired: !active };
    }));
    if (selfServeAssistants) router.post('/ai-connections/enable', handler(async (uid, req) => {
      await manager();
      return enrollAssistantAccount(db, uid, req.body);
    }));
    router.post('/ai-connections/revoke', handler(async (uid, req) => {
      const manager = await manageConnections(uid);
      const { id } = req.body ?? {};
      if (!safeRecordId(id) || Object.keys(req.body).length !== 1) throw new FitnessError(400, 'invalid_request');
      return manager.revoke(uid, id);
    }));
  }
  if (programmeEnabled(env)) {
    router.post('/programmes/move', handler(async (uid, req) => {
      if (!await pilot(uid)) throw new FitnessError(403, 'not_enrolled');
      const { planId, sessionKey, expectedRevision, day, requestId } = req.body ?? {};
      if (!safeRecordId(planId) || !safeRecordId(sessionKey) || !Number.isSafeInteger(expectedRevision) ||
          typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new FitnessError(400, 'invalid_request');
      const store = await stores(uid);
      const command = {planId, sessionKey, expectedRevision, day};
      return store.mutation('native:programme_move', command, requestId, tx => store.editProgramme(tx, command));
    }));
  }
  router.post('/meals', core(async (uid, req) => {
    if (!allowed.has(uid) && !await pilot(uid)) throw new FitnessError(403, 'not_enrolled');
    const { id, requestId, action, baseline = null, payload = null } = req.body ?? {};
    if ((baseline != null && (typeof baseline !== 'string' || baseline.length > 20000)) ||
      !['create', 'correct', 'void', 'bali'].includes(action) || !safeRecordId(id)) throw new FitnessError(400, 'invalid_meal_command');
    const fitness = await stores(uid);
    const command = { id, action, baseline, payload, ...(action === 'bali' && { requestId }) };
    return fitness.mutation('native:meal:' + action, command, requestId, tx => fitness.nativeMeal(tx, command));
  }));
  router.post('/workouts/complete', core(async (uid, req) => {
    if (!allowed.has(uid) && !await pilot(uid)) throw new FitnessError(403, 'not_enrolled');
    const { draftId, sessionKey = null, planId = null, identity = {}, activity, completion, completedAtMs } = req.body ?? {};
    if (!safeRecordId(draftId) || (sessionKey !== null && (!safeRecordId(sessionKey) || !safeRecordId(planId))) ||
      !Number.isSafeInteger(completedAtMs) || completedAtMs < Date.UTC(2000, 0, 1) || completedAtMs > Date.now() + 86400000 ||
      !record(activity) || !record(completion) || !record(identity)) throw new FitnessError(400, 'invalid_workout_command');
    const command = { draftId, sessionKey, planId: sessionKey ? planId : null, identity, activity, completion, completedAtMs };
    const fitness = await stores(uid);
    return fitness.mutation('native:workout:complete', command, draftId,
      tx => completeNativeWorkout({ db, tx, uid, command, fitness, fieldValue }));
  }));
  router.post('/workouts/change', core(async (uid, req) => {
    if (!allowed.has(uid) && !await pilot(uid)) throw new FitnessError(403, 'not_enrolled');
    const { requestId, action, sessionKey = null, planId = null, id = null, expectedLog = null,
      expectedRecord = null, identity = {}, changes = {} } = req.body ?? {};
    const version = value => value === null || (typeof value === 'string' && /^\d+:\d{1,9}$/.test(value));
    if (!['edit', 'skip', 'reopen', 'discard_draft'].includes(action) || (!sessionKey && !id) ||
      (sessionKey !== null && (!safeRecordId(sessionKey) || !safeRecordId(planId))) ||
      (id !== null && !safeRecordId(id)) || !version(expectedLog) || !version(expectedRecord) ||
      !record(identity) || !record(changes)) throw new FitnessError(400, 'invalid_workout');
    const fitness = await stores(uid);
    const command = { action, sessionKey, planId, id, expectedLog, expectedRecord, identity, changes };
    return fitness.mutation('native:workout:' + action, command, requestId,
      tx => changeWorkout({ db, tx, uid, fitness, command, fieldValue }));
  }));
  // Express identifies the error handler by its four parameters.
  router.use((error, _req, res, next) => {
    if (!['entity.too.large', 'entity.parse.failed'].includes(error.type)) return next(error);
    return res.status(error.status).json({ code: 'invalid_request' });
  });
  return router;
}
