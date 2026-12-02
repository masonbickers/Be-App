import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import express from 'express';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { nativeFitnessRouter } from '../routes/native-fitness.js';
import { trainerSharedGateway } from '../routes/trainer-shared.js';

const project = 'demo-trainer-shared';
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
assert.equal(process.env.GCLOUD_PROJECT, project);
assert.match(authHost, /^127\.0\.0\.1:\d+$/);
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);

test('owner pilot links, saves one canonical meal and rejects access after native revocation', async t => {
  const firebase = initializeApp({ projectId: project }, randomUUID());
  t.after(() => deleteApp(firebase));
  const auth = getAuth(firebase), db = getFirestore(firebase);
  async function account() {
    const email = randomUUID() + '@example.test', password = randomUUID();
    const { uid } = await auth.createUser({ email, password, emailVerified: true });
    const response = await fetch('http://' + authHost + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=test-key', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(response.status, 200);
    return { uid, idToken: (await response.json()).idToken };
  }
  const owner = await account(), outsider = await account();
  const ownerEnrollment = db.doc('trainerPilotUsers/' + owner.uid);
  const enrollment = { enabled: true, writesViaService: false, timezone: 'Asia/Makassar' };
  await ownerEnrollment.set(enrollment);
  await db.doc('trainerPilotUsers/' + outsider.uid).set(enrollment);
  const app = express();
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const resource = origin + '/mcp', redirect = origin + '/callback', clientId = 'owner-pilot-test';
  const subject = '123456789012345678901', audience = 'pilot-test-audience';
  const env = { ...process.env, APP_ENV: 'development', FIREBASE_PROJECT_ID: project,
    TRAINER_SHARED_ENABLED: '1', TRAINER_SHARED_ORIGIN: origin, TRAINER_SHARED_OWNER_UID: owner.uid,
    TRAINER_SHARED_WORKLOAD_AUDIENCE: audience, TRAINER_SHARED_WORKLOAD_SUBJECT: subject,
    TRAINER_SHARED_FIREBASE_WEB_API_KEY: 'test-key',
    TRAINER_SHARED_MCP_CLIENTS_JSON: JSON.stringify([{
      client_id: clientId, client_name: 'ChatGPT', redirect_uris: [redirect], token_endpoint_auth_method: 'none',
    }]),
  };
  const gateway = trainerSharedGateway({ env, auth, db, verifyWorkload: async token => {
    assert.equal(token, 'signed-fixture');
    const now = Math.floor(Date.now() / 1000);
    return { iss: 'https://accounts.google.com', sub: subject, aud: audience, iat: now, exp: now + 60 };
  } });
  app.use('/native-fitness/v1', nativeFitnessRouter({ env, auth, db, getAiConnections: gateway.aiConnections }));
  app.use(gateway);
  const edge = (path, options = {}) => fetch(origin + '/trainer-shared' + path, {
    ...options, headers: { 'X-Trainer-Workload': 'signed-fixture', ...options.headers },
  });
  const native = (path, identity, body) => fetch(origin + '/native-fitness/v1' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + identity.idToken, 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });

  assert.equal((await fetch(origin + '/trainer-shared/mcp')).status, 401);
  assert.equal((await edge('/web/config')).status, 404);
  assert.equal((await edge('/.well-known/oauth-authorization-server')).status, 200);
  assert.equal((await native('/ai-connections', outsider)).status, 403);
  assert.deepEqual(await (await native('/status', owner)).json(), { shared: false });
  const verifier = randomBytes(32).toString('base64url');
  const consent = await edge('/authorize?' + new URLSearchParams({
    client_id: clientId, redirect_uri: redirect, response_type: 'code', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), state: randomUUID(),
    scope: 'meals:read meals:write', resource,
  }));
  assert.equal(consent.status, 200);
  const flowId = (await consent.text()).match(/name="flowId" value="([^"]+)"/)?.[1];
  assert.ok(flowId);
  const complete = identity => edge('/authorize/complete', {
    method: 'POST', headers: { Origin: origin, Cookie: consent.headers.get('set-cookie').split(';')[0],
      'Content-Type': 'application/json' }, body: JSON.stringify({ flowId, idToken: identity.idToken, decision: 'allow' }),
  });
  assert.equal((await complete(outsider)).status, 403);
  const approved = await complete(owner);
  assert.equal(approved.status, 200);
  const code = new URL((await approved.json()).redirectTo).searchParams.get('code');
  const token = await edge('/token', { method: 'POST', body: new URLSearchParams({
    client_id: clientId, grant_type: 'authorization_code', redirect_uri: redirect, code, code_verifier: verifier, resource,
  }) });
  assert.equal(token.status, 200);
  const authorization = 'Bearer ' + (await token.json()).access_token;
  const mcp = new Client({ name: 'be-owner-pilot-test', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(origin + '/trainer-shared/mcp'), {
    requestInit: { headers: { Authorization: authorization, 'X-Trainer-Workload': 'signed-fixture' } },
  }));
  t.after(() => mcp.close());
  const args = { request_id: randomUUID(), meal: { day: '2026-12-02', time: '10:00', category: 'snack',
    description: 'Watermelon', kcal: 120, protein: 2.4, carbs: 30.2, fat: 0.6, estimated: true,
    serving: { quantity: 400, unit: 'g' } } };
  const create = () => mcp.callTool({ name: 'create_meal', arguments: args });
  const legacyWrite = await create();
  assert.equal(legacyWrite.structuredContent?.error?.code, 'legacy_writes_enabled');
  await ownerEnrollment.update({ writesViaService: true });
  assert.deepEqual(await (await native('/status', owner)).json(), { shared: true });
  const [result, retry] = await Promise.all([create(), create()]);
  assert.equal(result.isError, undefined, JSON.stringify(result.structuredContent));
  assert.deepEqual(result.structuredContent, retry.structuredContent);
  const { id } = result.structuredContent;
  const meals = await db.collection('users/' + owner.uid + '/meals').get();
  assert.deepEqual(meals.docs.map(record => record.id), [id]);
  assert.equal(meals.docs[0].get('calories'), 120);
  assert.equal((await db.collection('users/' + outsider.uid + '/meals').get()).size, 0);
  const { connections } = await (await native('/ai-connections', owner)).json();
  assert.equal(connections.length, 1);
  assert.equal((await native('/ai-connections/revoke', owner, { id: connections[0].id })).status, 200);
  assert.deepEqual((await (await native('/ai-connections', owner)).json()).connections, []);
  const resultAfterRevocation = await edge('/mcp', { method: 'POST',
    headers: { Authorization: authorization, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(resultAfterRevocation.status, 401);
});
