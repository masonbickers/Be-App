import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import test from 'node:test';

const source = new URL('../shared-staging.js', import.meta.url);
const project = 'be-app-staging-277867142631';
const credential = { project_id: project, client_email: 'be-coach-staging@' + project + '.iam.gserviceaccount.com' };
const env = {
  APP_ENV: 'staging', FIREBASE_PROJECT_ID: project, TRAINER_SHARED_ENABLED: '1',
  TRAINER_SHARED_PROJECT_NUMBER: '970964575206', TRAINER_SHARED_ORIGIN: 'https://trainer-owner-demo-be-staging.vercel.app',
  TRAINER_SHARED_WORKLOAD_AUDIENCE: 'https://be-coach-staging.onrender.com/trainer-shared',
  TRAINER_SHARED_WORKLOAD_SUBJECT: '112037179918386284088',
  TRAINER_SHARED_OWNER_UID: 'synthetic-owner',
  TRAINER_SHARED_FIREBASE_WEB_API_KEY: 'AIza' + 'a'.repeat(35),
  TRAINER_SHARED_MCP_CLIENTS_JSON: '[]',
};

test('restricted candidate accepts no inference secret and rejects non-staging identities', async () => {
  const { validateSharedStaging } = await import(source);
  assert.doesNotThrow(() => validateSharedStaging(env, credential));
  assert.throws(() => validateSharedStaging({ ...env, OPENAI_API_KEY: 'unused-test-secret' }, credential), /inference/);
  assert.throws(() => validateSharedStaging({ ...env, APP_ENV: 'production' }, credential), /staging/);
  assert.throws(() => validateSharedStaging(env, { ...credential, project_id: 'be-app-5cdd1' }), /credential/);
  assert.throws(() => validateSharedStaging(env, { ...credential, client_email: 'other@' + project + '.iam.gserviceaccount.com' }), /credential/);
  assert.throws(() => validateSharedStaging({ ...env, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8280' }, credential), /emulator/);
});

test('restricted staging serves health and rejects unsigned or inference requests', async t => {
  const { createSharedStagingApp } = await import(source);
  let firestoreReads = 0;
  const auth = { app: { options: { projectId: project } } };
  const db = { projectId: project, doc: path => {
    assert.equal(path, '_deployment/readiness');
    return { get: async () => { firestoreReads++; } };
  } };
  const app = createSharedStagingApp({ env, credential, auth, db, fieldValue: {} });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const paths = ['/health', '/ready', '/trainer-shared/web/config', '/trainer-shared/mcp', '/native-fitness/v1/status'];
  const results = await Promise.all(paths.map(path => fetch(origin + path)));
  assert.deepEqual(results.map(r => r.status), [200, 200, 401, 401, 401]);
  assert.equal(firestoreReads, 1);
  for (const path of ['/coach-chat', '/nutrition/typed', '/webhooks/garmin', '/auth/garmin/link']) {
    const response = await fetch(origin + path, { method: 'POST' });
    assert.equal(response.status, 404, path);
  }
});

test('staging exposes only the canonical MCP and OAuth routes, without unlocking the gateway', async t => {
  const { trainerSharedGateway } = await import('../routes/trainer-shared.js');
  const { default: express } = await import('express');
  const stagingOrigin = 'https://be-coach-staging.onrender.com';
  const canonicalHost = new URL(stagingOrigin).host;
  let options, dashboardOptions;
  const auth = { app: { options: { projectId: project } } };
  const db = { projectId: project };
  const config = { env: { ...env, TRAINER_SHARED_TEST_UID: 'second-test', TRAINER_SHARED_PRIVATE_UID: 'private-tester',
    TRAINER_SHARED_VERIFIED_STAGING_UID: 'verified-tester' }, auth, db, exposeStagingMcp: true, loadEngine: async () => ({
    trainerMcpPaths: ['/mcp'],
    verifyFirebaseWebKey: async () => {},
    createSharedDashboardApp: input => { dashboardOptions = input; },
    createTrainerMcpApp: input => {
      options = input;
      const engine = express();
      engine.locals.aiConnections = { list() {}, revoke() {} };
      engine.use((req, res) => res.json({ url: req.url, forwarded: req.get('x-forwarded-host') ?? null,
        workload: req.get('x-trainer-workload') ?? null }));
      return engine;
    },
  }) };
  assert.throws(() => trainerSharedGateway({ ...config, env: { ...env, TRAINER_SHARED_WEB_ONLY: '1' } }),
    /isolated Be staging runtime/);
  assert.throws(() => trainerSharedGateway({ ...config, env: { ...env, APP_ENV: 'production',
    FIREBASE_PROJECT_ID: 'be-app-5cdd1', TRAINER_SHARED_PROJECT_NUMBER: '277867142631' },
    auth: { app: { options: { projectId: 'be-app-5cdd1' } } }, db: { projectId: 'be-app-5cdd1' } }),
    /isolated Be staging runtime/);
  const app = express();
  app.use(trainerSharedGateway(config));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const call = (path, method = 'GET', host = canonicalHost) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: server.address().port, path, method,
      headers: { Host: host, 'x-forwarded-host': canonicalHost, 'x-trainer-workload': 'invalid' } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, json: () => JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal((await call('/mcp', 'POST', 'wrong.example')).status, 403);
  assert.equal((await call('/mcp')).status, 405);
  assert.equal((await call('/admin')).status, 404);
  assert.equal((await call('/MCP', 'POST')).status, 404);
  assert.equal((await call('/mcp/', 'POST')).status, 404);
  assert.equal((await call('/trainer-shared/web/config')).status, 401);
  assert.equal((await call('/trainer-shared/mcp', 'POST')).status, 401);
  assert.equal(options, undefined);
  const discovery = await call('/.well-known/oauth-authorization-server');
  assert.equal(discovery.status, 200);
  assert.deepEqual(await discovery.json(), { url: '/.well-known/oauth-authorization-server', forwarded: null, workload: null });
  assert.equal(options.origin, stagingOrigin);
  assert.deepEqual([...options.allowedUids], ['synthetic-owner', 'second-test', 'private-tester', 'verified-tester']);
  assert.deepEqual([...dashboardOptions.allowedUids], ['synthetic-owner', 'second-test', 'private-tester', 'verified-tester']);
  assert.equal(dashboardOptions.allowedUids.has('unregistered-tester'), false);
  assert.deepEqual(options.clients.map(client => client.redirect_uris), [
    ['https://chatgpt.com/connector_platform_oauth_redirect'],
  ]);
});
