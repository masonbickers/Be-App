import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import test from 'node:test';
import { trainerSharedGateway } from '../routes/trainer-shared.js';
import { createSharedDashboardApp } from '@trainer/mcp-engine/dashboard';

test('production can publish the owner calendar only behind workload and session authentication', async t => {
  const projectId = 'be-app-5cdd1';
  const origin = 'https://admin.train-r.com';
  const audience = 'https://example.test/trainer-shared';
  const subject = '123456789012345678901';
  const owner = 'calendar-owner';
  const expires = Math.floor(Date.now() / 1000) + 600;
  const claims = uid => ({ aud: projectId, iss: 'https://session.firebase.google.com/' + projectId,
    uid, sub: uid, exp: expires, firebase: { sign_in_provider: 'apple.com' } });
  const auth = { app: { options: { projectId } }, verifySessionCookie: async token => claims(token) };
  const enrollment = { enabled: true, programmeManagement: true, timezone: 'Asia/Makassar', planIds: [] };
  const doc = () => ({ get: async () => ({ data: () => enrollment }), collection });
  function collection() { return { doc }; }
  const db = { projectId, doc, collection };
  const loadEngine = async () => ({
    createSharedDashboardApp, createTrainerMcpApp: () => ({locals: {}}),
    trainerMcpPaths: [], verifyFirebaseWebKey: async () => {},
  });
  const env = {
    APP_ENV: 'production', FIREBASE_PROJECT_ID: projectId, TRAINER_SHARED_ENABLED: '1',
    TRAINER_SHARED_ORIGIN: origin, TRAINER_SHARED_PROJECT_NUMBER: '277867142631',
    TRAINER_SHARED_WORKLOAD_AUDIENCE: audience, TRAINER_SHARED_WORKLOAD_SUBJECT: subject,
    TRAINER_SHARED_OWNER_UID: owner, TRAINER_SHARED_FIREBASE_WEB_API_KEY: 'AIza' + 'A'.repeat(35),
    TRAINER_SHARED_MCP_CLIENTS_JSON: '[{"client_id":"be-production-chatgpt"}]',
    TRAINER_PRODUCTION_PROGRAMMES: '1',
  };
  const verifyWorkload = async (token, aud) => {
    assert.equal(token, 'fixture-workload');
    return { aud, sub: subject, iss: 'https://accounts.google.com', iat: expires - 600, exp: expires };
  };
  const app = express().use(trainerSharedGateway({ env, auth, db, loadEngine, verifyWorkload }));
  const server = createServer(app).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port + '/trainer-shared/web';
  const request = (path, id, method = 'GET', workload = true) => fetch(base + path, { method, headers: {
    ...(id && {cookie: '__Host-trainer_session=' + id}),
    ...(workload && {'x-trainer-workload': 'fixture-workload'}),
  }});
  const path = '/schedule/2026-12-01/2026-12-07';
  assert.equal((await request(path, owner, 'GET', false)).status, 401);
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, 'other')).status, 403);
  const accepted = await request(path, owner);
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { sessions: [] });
  assert.equal((await request('/meals', owner, 'POST')).status, 404);
});
