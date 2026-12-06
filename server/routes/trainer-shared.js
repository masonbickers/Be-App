import { programmeEnabled } from '../lib/fitness/programmeEnabled.js';
import { STAGING_PROJECT } from '../lib/deployment/environment.mjs';
import { OAuth2Client } from 'google-auth-library';
import { FitnessError, privateStagingUid, sharedAccess, sharedAccessConfig, verifiedStagingUid } from '../lib/fitness/access.js';
import { sharedFitnessStore } from '../lib/fitness/store.js';
import { createActivityService } from '../lib/activities/activityService.mjs';
import { firestoreActivityHistory } from '../lib/activities/firestoreActivityHistory.mjs';
import { garminConnections } from '../lib/garmin/connectionStore.js';
import { readGarminRecoveryDay } from '../lib/garmin/recoveryReadModel.mjs';

const identity = new OAuth2Client();
const verifyGoogleWorkload = async (idToken, audience) =>
  (await identity.verifyIdToken({ idToken, audience })).getPayload();

const stagingMcpOrigin = 'https://be-coach-staging.onrender.com';
const stagingMcpMethods = new Map([
  ['/mcp', 'POST'],
  ['/authorize', 'GET'],
  ['/authorize/complete', 'POST'],
  ['/token', 'POST'],
  ['/revoke', 'POST'],
  ['/.well-known/oauth-authorization-server', 'GET'],
  ['/.well-known/oauth-protected-resource/mcp', 'GET'],
]);
const stagingChatGptClient = {
  client_id: 'be-staging-chatgpt',
  client_name: 'ChatGPT',
  redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
  token_endpoint_auth_method: 'none',
};

export function trainerSharedGateway({ env, auth, db, syntheticUids, loadGarmin, afterFitnessCommit, selfServeAssistants = false, exposeStagingMcp = false, verifyWorkload = verifyGoogleWorkload, loadEngine = async () => ({
  ...await import('@trainer/mcp-engine'), ...await import('@trainer/mcp-engine/routes'),
  ...await import('@trainer/mcp-engine/dashboard'), ...await import('@trainer/mcp-engine/environment'),
}) }) {
  const config = sharedAccessConfig(env);
  if (!config) return null;
  if (auth.app?.options?.projectId !== config.projectId || db.projectId !== config.projectId) {
    throw new Error('Shared Trainer Admin project mismatch');
  }
  const uid = env.TRAINER_SHARED_OWNER_UID;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid ?? '')) throw new Error('Shared Trainer owner UID required');
  const webOnly = env.TRAINER_SHARED_WEB_ONLY === '1';
  if (env.TRAINER_SHARED_WEB_ONLY && env.TRAINER_SHARED_WEB_ONLY !== '0' && !webOnly) {
    throw new Error('Invalid shared Trainer web-only flag');
  }
  if (webOnly && (!['development', 'staging'].includes(env.APP_ENV) || env.TRAINER_SHARED_TEST_UID ||
    (syntheticUids && syntheticUids.some(user => user !== uid)))) {
    throw new Error('Shared Trainer web-only preview requires one staging owner');
  }
  if (exposeStagingMcp && (env.APP_ENV !== 'staging' || config.projectId !== STAGING_PROJECT || webOnly ||
    config.audience !== stagingMcpOrigin + '/trainer-shared' || config.origin === stagingMcpOrigin)) {
    throw new Error('Public MCP transport requires the isolated Be staging runtime');
  }
  if (selfServeAssistants && !exposeStagingMcp) throw new Error('Self-service rollout requires Be staging');
  const appleSignIn = exposeStagingMcp && env.TRAINER_STAGING_MCP_APPLE_SIGN_IN === '1';
  const mcpOrigin = exposeStagingMcp ? stagingMcpOrigin : config.origin;
  const authClients = webOnly ? [] : JSON.parse(env.TRAINER_SHARED_MCP_CLIENTS_JSON);
  const mcpClients = exposeStagingMcp ? [
    ...authClients.filter(client => client.client_id === 'trainer-independent-staging' &&
      client.redirect_uris?.length === 1 && client.redirect_uris[0] === 'http://127.0.0.1:3389/callback'),
    stagingChatGptClient,
  ] : authClients;
  const second = env.TRAINER_SHARED_TEST_UID;
  if ((syntheticUids && env.APP_ENV !== 'development') || (second &&
    (env.APP_ENV !== 'staging' || second === uid || !/^[A-Za-z0-9_-]{1,128}$/.test(second)))) {
    throw new Error('Invalid shared Trainer test identity configuration');
  }
  const personal = privateStagingUid(env);
  const verifiedTester = verifiedStagingUid(env);
  const allowedUids = new Set(syntheticUids ?? [uid, second, personal, verifiedTester].filter(Boolean));
  const apiKey = env.TRAINER_SHARED_FIREBASE_WEB_API_KEY;
  if (env.APP_ENV === 'development' ? apiKey !== 'test-key' : !/^AIza[A-Za-z0-9_-]{35}$/.test(apiKey ?? '')) {
    throw new Error('Shared Trainer Firebase web API key required');
  }
  const access = sharedAccess({ config, auth, db, verifyWorkload });
  const fitnessStore = sharedFitnessStore(db, access, exposeStagingMcp ? afterFitnessCommit : undefined);
  const garminMcpFlag = env.TRAINER_SHARED_GARMIN_MCP_ENABLED ?? '0';
  if (!['0', '1'].includes(garminMcpFlag)) throw new Error('Invalid shared Trainer Garmin MCP flag');
  const garminActivity = !webOnly && garminMcpFlag === '1'
    ? createActivityService(firestoreActivityHistory(db, { sources: ['garminActivities', 'garmin_activities'] }))
    : null;
  const recoveryFlag = env.TRAINER_SHARED_GARMIN_RECOVERY_ENABLED ?? '0';
  const nutritionFlag = env.TRAINER_SHARED_NUTRITION_COMMANDS ?? '0';
  if (![recoveryFlag, nutritionFlag].every(flag => ['0', '1'].includes(flag))) throw new Error('Invalid shared tool flag');
  const connections = garminConnections(db);
  const readGarminActivities = garminActivity ? async (userId, day) => {
    const { timezone } = await access.enrolled(userId);
    if (env.APP_ENV === 'production') {
      const current = await connections.read(userId, ['garminActivity', 'garmin'], { allowLegacy: false });
      if (!current?.integration.connected || current.integration.reconnectRequired) return [];
    }
    return garminActivity.garminDay(userId, day, timezone);
  } : undefined;
  const readGarminRecovery = !webOnly && recoveryFlag === '1' ? async (userId, day) => {
    await access.enrolled(userId);
    return readGarminRecoveryDay(db, connections, userId, day);
  } : undefined;
  const isFitnessError = error => error instanceof FitnessError;
  let engine;
  async function startEngine() {
    const { createTrainerMcpApp, trainerMcpPaths, createSharedDashboardApp, verifyFirebaseWebKey } = await loadEngine();
    const authEmulator = env.FIREBASE_AUTH_EMULATOR_HOST;
    if (!authEmulator) await verifyFirebaseWebKey({ ...config, apiKey }, env.TRAINER_SHARED_PROJECT_NUMBER);
    const firebaseConfig = { projectId: config.projectId, apiKey, authEmulator };
    const garmin = loadGarmin && env.APP_ENV === 'development' ? await loadGarmin() :
      env.APP_ENV === 'production' && env.TRAINER_SHARED_GARMIN_ENABLED === '1'
        ? (await import('../lib/garmin/trainerWeb.js')).trainerGarminWeb(db, access) : null;
    const app = webOnly ? null : createTrainerMcpApp({
      origin: mcpOrigin, apiKey, authEmulator, clients: mcpClients, allowedUids,
      auth, store: db, sharedIdentity: access, fitnessStore, isFitnessError, stagingAppleSignIn: appleSignIn,
      programmeManagement: programmeEnabled(env),
      renewableRefresh: exposeStagingMcp, selfServiceClientId: exposeStagingMcp ? stagingChatGptClient.client_id : undefined,
      readGarminActivities, readGarminRecovery, sharedNutritionTools: nutritionFlag === '1',
    });
    const aiConnections = app?.locals.aiConnections;
    return {
      paths: new Set(webOnly ? [] : trainerMcpPaths),
      web: createSharedDashboardApp({ origin: config.origin, access, fitnessStore, allowedUids, isFitnessError,
        programmeManagement: programmeEnabled(env), firebaseConfig, garmin, aiConnections, readGarminActivities, readGarminRecovery, nutritionCommands: nutritionFlag === '1' }),
      app, aiConnections,
    };
  }
  const getEngine = () => engine ??= startEngine().catch(error => { engine = undefined; throw error; });
  const clearProxyHeaders = req => {
    for (const name of ['x-trainer-workload', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto']) {
      delete req.headers[name];
    }
  };
  // This handler must run before any body parser and use the inbound URL as sent by Vercel.
  const gateway = async (req, res, next) => {
    const prefix = '/trainer-shared';
    if (!req.url.startsWith(prefix + '/')) {
      const path = req.url.split('?', 1)[0];
      const method = exposeStagingMcp && stagingMcpMethods.get(path);
      const appleHelper = appleSignIn && path.startsWith('/__/');
      if (!method && !appleHelper) return next();
      res.set('Cache-Control', 'private, no-store');
      if (req.get('host') !== new URL(mcpOrigin).host) return res.status(403).json({ error: 'invalid_host' });
      if (method && req.method !== method && !(method === 'GET' && req.method === 'HEAD')) {
        return res.status(405).set('Allow', method).end();
      }
      clearProxyHeaders(req);
      try {
        return (await getEngine()).app(req, res);
      } catch {
        console.error(JSON.stringify({ event: 'trainer_staging_mcp_unavailable' }));
        return res.status(503).json({ error: 'service_unavailable' });
      }
    }
    res.set('Cache-Control', 'private, no-store');
    const path = req.url.slice(prefix.length);
    const web = path.startsWith('/web/');
    if (webOnly && !web) return res.status(404).json({ error: 'not_found' });
    try {
      await access.workload(req.get('x-trainer-workload'));
      if (exposeStagingMcp && !web) return res.status(404).json({ error: 'not_found' });
      const mcp = await getEngine();
      if (!web && !mcp.paths.has(path.split('?', 1)[0])) return res.status(404).json({ error: 'not_found' });
      req.url = web ? path.slice(4) : path;
      // Use the configured external identity only after authenticated ingress.
      req.headers.host = new URL(config.origin).host;
      clearProxyHeaders(req);
      return (web ? mcp.web : mcp.app)(req, res);
    } catch (error) {
      if (error instanceof FitnessError) return res.status(error.status).json({ error: error.code });
      console.error(JSON.stringify({ event: 'trainer_shared_gateway_unavailable' }));
      return res.status(503).json({ error: 'service_unavailable' });
    }
  };
  gateway.aiConnections = async () => (await getEngine()).aiConnections;
  return gateway;
}
