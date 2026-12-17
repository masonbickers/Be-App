import { productionCanary, canUseProgrammes } from '../lib/fitness/canary.js';
import { OAuth2Client } from 'google-auth-library';
import { FitnessError, sharedAccess, sharedAccessConfig } from '../lib/fitness/access.js';
import { sharedFitnessStore } from '../lib/fitness/store.js';

import { assistantGarminReads } from '../lib/garmin/assistantReads.mjs';

const calendarWebRoutes = {
  GET: /^\/web\/(?:config|session|day(?:\/[^/]+)?|schedule\/[^/]+\/[^/]+|workouts\/[^/]+(?:\/[^/]+)?)$/,
  POST: /^\/web\/session$/,
  DELETE: /^\/web\/session$/,
};

const identity = new OAuth2Client();
const verifyGoogleWorkload = async (idToken, audience) =>
  (await identity.verifyIdToken({ idToken, audience })).getPayload();

export function trainerSharedGateway({ env, auth, db, syntheticUids, verifyWorkload = verifyGoogleWorkload, loadEngine = async () => ({
  ...await import('@trainer/mcp-engine'), ...await import('@trainer/mcp-engine/routes'),
  ...await import('@trainer/mcp-engine/environment'), ...await import('@trainer/mcp-engine/dashboard'),
}) }) {
  const config = sharedAccessConfig(env);
  if (!config) return null;
  if (auth.app?.options?.projectId !== config.projectId || db.projectId !== config.projectId) {
    throw new Error('Shared Trainer Admin project mismatch');
  }
  const uid = env.TRAINER_SHARED_OWNER_UID;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid ?? '')) throw new Error('Shared Trainer owner UID required');
  const second = env.TRAINER_SHARED_TEST_UID;
  if ((syntheticUids && env.APP_ENV !== 'development') || (second &&
    (env.APP_ENV !== 'staging' || second === uid || !/^[A-Za-z0-9_-]{1,128}$/.test(second)))) {
    throw new Error('Invalid shared Trainer test identity configuration');
  }
  const allowedUids = new Set(syntheticUids ?? (second ? [uid, second] : [uid]));
  const apiKey = env.TRAINER_SHARED_FIREBASE_WEB_API_KEY;
  if (env.APP_ENV === 'development' ? apiKey !== 'test-key' : !/^AIza[A-Za-z0-9_-]{35}$/.test(apiKey ?? '')) {
    throw new Error('Shared Trainer Firebase web API key required');
  }
  const clients = JSON.parse(env.TRAINER_SHARED_MCP_CLIENTS_JSON);
  const production = env.APP_ENV === 'production' && config.origin === 'https://admin.train-r.com';
  const productionClient = production && clients.some(client => client.client_id === 'be-production-chatgpt') ? 'be-production-chatgpt' : undefined;
  if (env.TRAINER_PRODUCTION_SELF_SERVE_ASSISTANTS === '1' && !productionClient) {
    throw new Error('Self-service requires the registered production Be ChatGPT client');
  }
  const programmeManagement = (Boolean(productionClient && productionCanary(env))) ||
    (env.APP_ENV === 'development' && config.projectId === 'demo-trainer-shared' && env.TRAINER_PROGRAMME_TESTING === '1');
  const access = sharedAccess({ config, auth, db, verifyWorkload });
  const fitnessStore = sharedFitnessStore(db, access);
  const garmin = productionClient ? assistantGarminReads(db, access) : {};
  if (['TRAINER_SHARED_GARMIN_ENABLED', 'TRAINER_SHARED_WEB_ONLY', 'TRAINER_SHARED_NUTRITION_COMMANDS']
    .some(name => env[name] && env[name] !== '0')) {
    throw new Error('Unsupported feature for the internal Be MCP pilot');
  }
  const isFitnessError = error => error instanceof FitnessError;
  let engine;
  async function startEngine() {
    const { createTrainerMcpApp, createSharedDashboardApp, trainerMcpPaths, verifyFirebaseWebKey } = await loadEngine();
    const authEmulator = env.FIREBASE_AUTH_EMULATOR_HOST;
    if (!authEmulator) await verifyFirebaseWebKey({ ...config, apiKey }, env.TRAINER_SHARED_PROJECT_NUMBER);
    const app = createTrainerMcpApp({
      origin: config.origin, apiKey, authEmulator,
      programmeManagement,
      athleteAccess: production && productionClient && productionCanary(env) && env.TRAINER_MCP_ATHLETE_PROFILE === '1'
        ? canUseProgrammes(productionCanary(env), access) : undefined,
      programmeAccess: production ? canUseProgrammes(productionCanary(env),access) : undefined,
      clients, allowedUids, selfServiceClientId: productionClient, renewableRefresh: Boolean(productionClient),
      weightLogging: Boolean(productionClient && productionCanary(env)) && env.TRAINER_MCP_WEIGHT_LOGGING !== "0",
      weightAccess: canUseProgrammes(productionCanary(env), access),
      agentReminders: Boolean(productionClient),
      productionAppleSignIn: Boolean(productionClient) && env.TRAINER_PRODUCTION_MCP_APPLE_SIGN_IN === '1',
      readGarminActivities: garmin.readGarminActivities, readGarminRecovery: garmin.readGarminRecovery,
      auth, store: db, sharedIdentity: access, fitnessStore, isFitnessError,
    });
    const web = programmeManagement ? createSharedDashboardApp({
      origin: config.origin, access, fitnessStore, allowedUids, isFitnessError, programmeManagement,
      firebaseConfig: { projectId: config.projectId, apiKey },
    }) : null;
    return { paths: new Set(trainerMcpPaths), app, web, aiConnections: app.locals.aiConnections };
  }
  const getEngine = () => engine ??= startEngine().catch(error => { engine = undefined; throw error; });
  // This handler must run before any body parser and use the inbound URL as sent by Vercel.
  const gateway = async (req, res, next) => {
    const prefix = '/trainer-shared';
    if (!req.url.startsWith(prefix + '/')) return next();
    res.set('Cache-Control', 'private, no-store');
    const path = req.url.slice(prefix.length);
    const pathname = path.split('?', 1)[0];
    const web = pathname.startsWith('/web/') || pathname === '/web';
    const draft = req.method === 'PUT' && env.TRAINER_WEB_DRAFTS === '1' &&
      /^\/web\/workouts\/\d{4}-\d{2}-\d{2}(?:\/[A-Za-z0-9_-]{1,200})?$/.test(pathname);
    if (web && (!programmeManagement || !(draft || calendarWebRoutes[req.method]?.test(pathname)))) {
      return res.status(404).json({ error: 'not_found' });
    }
    try {
      await access.workload(req.get('x-trainer-workload'));
      const mcp = await getEngine();
      if (!web && !mcp.paths.has(pathname)) return res.status(404).json({ error: 'not_found' });
      req.url = web ? path.slice('/web'.length) : path;
      // Use the configured external identity only after authenticated ingress.
      req.headers.host = new URL(config.origin).host;
      for (const name of ['x-trainer-workload', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto']) delete req.headers[name];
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
