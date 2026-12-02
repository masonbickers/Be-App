import express from 'express';
import { FitnessError, privateStagingUid, sharedAccess, sharedAccessConfig, verifiedStagingUid } from '../lib/fitness/access.js';
import { safeRecordId } from '../lib/fitness/receipts.js';
import { sharedFitnessStore } from '../lib/fitness/store.js';
import { completeNativeWorkout } from '../lib/fitness/nativeCompletion.js';

import { changeWorkout } from '../lib/fitness/nativeChanges.js';

const record = value => value && typeof value === 'object' && !Array.isArray(value);

export function nativeFitnessRouter({ env, auth, db, fieldValue, getAiConnections, syntheticUids }) {
  const config = sharedAccessConfig(env);
  if (!config) return null;
  if (auth.app?.options?.projectId !== config.projectId || db.projectId !== config.projectId) throw Error('Invalid native fitness project');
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
  async function pilot(uid) {
    if (!allowed.has(uid)) return false;
    const enrollment = (await db.doc('trainerPilotUsers/' + uid).get()).data();
    return enrollment?.enabled === true && enrollment.writesViaService === true;
  }
  const core = fn => handler(fn, { allowDeferredVerification: true });
  router.get('/status', core(async uid => ({ shared: await pilot(uid) })));
  router.use(express.json({ limit: '512kb' }));
  if (getAiConnections) {
    const manageConnections = async uid => {
      if (!allowed.has(uid)) throw new FitnessError(403, 'not_enrolled');
      await access.enrolled(uid);
      const manager = await getAiConnections();
      if (!manager) throw new FitnessError(404, 'not_found');
      return manager;
    };
    router.get('/ai-connections', handler(async uid => (await manageConnections(uid)).list(uid)));
    router.post('/ai-connections/revoke', handler(async (uid, req) => {
      const manager = await manageConnections(uid);
      const { id } = req.body ?? {};
      if (!safeRecordId(id) || Object.keys(req.body).length !== 1) throw new FitnessError(400, 'invalid_request');
      return manager.revoke(uid, id);
    }));
  }
  router.post('/meals', core(async (uid, req) => {
    if (!allowed.has(uid)) throw new FitnessError(403, 'not_enrolled');
    const { id, requestId, action, baseline = null, payload = null } = req.body ?? {};
    if ((baseline != null && (typeof baseline !== 'string' || baseline.length > 20000)) ||
      !['create', 'correct', 'void', 'bali'].includes(action) || !safeRecordId(id)) throw new FitnessError(400, 'invalid_meal_command');
    const fitness = await stores(uid);
    const command = { id, action, baseline, payload, ...(action === 'bali' && { requestId }) };
    return fitness.mutation('native:meal:' + action, command, requestId, tx => fitness.nativeMeal(tx, command));
  }));
  router.post('/workouts/complete', core(async (uid, req) => {
    if (!allowed.has(uid)) throw new FitnessError(403, 'not_enrolled');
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
    if (!allowed.has(uid)) throw new FitnessError(403, 'not_enrolled');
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
