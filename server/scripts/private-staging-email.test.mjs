import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createSharedStagingApp } from '../shared-staging.js';

const project = 'be-app-staging-277867142631';
const privateUid = 'private-tester';
const env = {
  APP_ENV: 'staging', FIREBASE_PROJECT_ID: project, TRAINER_SHARED_ENABLED: '1',
  TRAINER_SHARED_PROJECT_NUMBER: '970964575206', TRAINER_SHARED_ORIGIN: 'https://staging.example.test',
  TRAINER_SHARED_WORKLOAD_AUDIENCE: 'https://api-staging.example.test', TRAINER_SHARED_WORKLOAD_SUBJECT: '123456789012345678901',
  TRAINER_SHARED_OWNER_UID: 'synthetic-owner', TRAINER_SHARED_PRIVATE_UID: privateUid,
  TRAINER_SHARED_FIREBASE_WEB_API_KEY: 'AIza' + 'a'.repeat(35), TRAINER_SHARED_MCP_CLIENTS_JSON: '[]',
};
const credential = { project_id: project, client_email: 'be-coach-staging@' + project + '.iam.gserviceaccount.com' };

test('only the enrolled private staging tester can defer verification for native core routes', async t => {
  let enrollment = { enabled: true, writesViaService: true, allowUnverifiedNative: true };
  const auth = { app: { options: { projectId: project } }, async verifyIdToken(token, checkRevoked) {
    assert.equal(checkRevoked, true);
    if (token === 'revoked') throw Error('revoked');
    const uid = token === 'other' ? 'other' : privateUid;
    const aud = token === 'wrong-project' ? 'be-app-5cdd1' : project;
    return { uid, sub: uid, aud, iss: 'https://securetoken.google.com/' + aud,
      exp: Math.floor(Date.now()/1000) + 60, firebase: { sign_in_provider: 'password' }, email_verified: false };
  }};
  const db = { projectId: project, doc: path => ({ get: async () => ({
    data: () => path === 'trainerPilotUsers/' + privateUid ? enrollment : undefined
  }) }) };
  const app = createSharedStagingApp({ env, credential, auth, db, fieldValue: {} });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + server.address().port + '/native-fitness/v1';
  const call = (path, token, options = {}) => fetch(root + path, {
    ...options, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  });
  const status = await call('/status', 'private');
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { shared: true });
  assert.equal((await call('/meals', 'private', { method: 'POST', body: '{}' })).status, 400);
  assert.equal((await call('/ai-connections', 'private')).status, 401);
  assert.equal((await call('/ai-connections/revoke', 'private', { method: 'POST', body: '{}' })).status, 401);
  for (const token of ['other', 'revoked', 'wrong-project']) assert.equal((await call('/status', token)).status, 401);
  enrollment = { ...enrollment, allowUnverifiedNative: false };
  assert.equal((await call('/status', 'private')).status, 401);
  enrollment = { ...enrollment, enabled: false, allowUnverifiedNative: true };
  assert.equal((await call('/status', 'private')).status, 401);
});
