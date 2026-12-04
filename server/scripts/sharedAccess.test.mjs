import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantPilotUids, sharedAccess, sharedAccessConfig } from '../lib/fitness/access.js';

const projectId = 'demo-trainer-shared';
const env = { APP_ENV: 'development', TRAINER_SHARED_ENABLED: '1', FIREBASE_PROJECT_ID: projectId,
  FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
  TRAINER_SHARED_ORIGIN: 'http://127.0.0.1:3000', TRAINER_SHARED_WORKLOAD_AUDIENCE: 'trainer-shared-local',
  TRAINER_SHARED_WORKLOAD_SUBJECT: '123456789012345678901' };
const now = 1900000000;
const claims = { uid: 'synthetic-owner', sub: 'synthetic-owner', aud: projectId,
  iss: 'https://securetoken.google.com/' + projectId, exp: now + 300, auth_time: now - 20,
  firebase: { sign_in_provider: 'password' }, email_verified: true };

test('environment must be enabled explicitly and pinned to paired project, number and hosts', () => {
  assert.equal(sharedAccessConfig({}), null);
  assert.equal(sharedAccessConfig(env).projectId, projectId);
  assert.throws(() => sharedAccessConfig({ ...env, FIREBASE_PROJECT_ID: 'be-app-5cdd1' }));
  assert.throws(() => sharedAccessConfig({ ...env, FIREBASE_AUTH_EMULATOR_HOST: '' }));
  assert.throws(() => sharedAccessConfig({ ...env, TRAINER_SHARED_ORIGIN: 'http://localhost:3000' }));
  const staging = { ...env, APP_ENV: 'staging', FIREBASE_PROJECT_ID: 'be-app-staging-277867142631',
    TRAINER_SHARED_PROJECT_NUMBER: '970964575206', TRAINER_SHARED_ORIGIN: 'https://staging.example.test',
    TRAINER_SHARED_WORKLOAD_AUDIENCE: 'https://be-staging.example.test/trainer' };
  delete staging.FIRESTORE_EMULATOR_HOST;
  delete staging.FIREBASE_AUTH_EMULATOR_HOST;
  assert.equal(sharedAccessConfig(staging).projectId, staging.FIREBASE_PROJECT_ID);
  assert.throws(() => sharedAccessConfig({ ...staging, TRAINER_SHARED_PROJECT_NUMBER: '277867142631' }));
});

function harness(user = claims, workload = {}) {
  const verified = [];
  const auth = {
    async verifyIdToken(token, revoked) { verified.push([token, revoked]); if (token === 'revoked') throw Error(); return user; },
    async verifySessionCookie(token, revoked) { verified.push([token, revoked]); return { ...user, iss: 'https://session.firebase.google.com/' + user.aud }; },
    async createSessionCookie() { return 'test-cookie'; },
  };
  const db = { doc: path => ({ get: async () => ({ data: () => path.endsWith('/synthetic-owner') ? { enabled: true } : undefined }) }) };
  const access = sharedAccess({ config: sharedAccessConfig(env), auth, db, now: () => now,
    verifyWorkload: async () => ({ iss: 'https://accounts.google.com', aud: env.TRAINER_SHARED_WORKLOAD_AUDIENCE,
      sub: env.TRAINER_SHARED_WORKLOAD_SUBJECT, iat: now - 1, exp: now + 240, ...workload }) });
  return { access, verified };
}
test('workload and user require separate pinned credentials, verified identities and current enrolment', async () => {
  const { access, verified } = harness();
  await access.workload('signed-workload');
  assert.equal(await access.user('firebase-id'), claims.uid);
  assert.equal(await access.user('firebase-session', { session: true }), claims.uid);
  assert.equal(await access.session('firebase-id', env.TRAINER_SHARED_ORIGIN), 'test-cookie');
  assert.deepEqual(verified, [['firebase-id', true], ['firebase-session', true], ['firebase-id', true]]);
  await assert.rejects(() => access.session('firebase-id', 'https://untrusted.example.test'));
  await assert.rejects(() => access.user('revoked'));
  await assert.rejects(() => harness({ ...claims, aud: 'be-app-5cdd1' }).access.user('signed'));
  await assert.rejects(() => harness({ ...claims, email_verified: false }).access.user('signed'));
  await assert.rejects(() => harness({ ...claims, uid: 'not-enrolled', sub: 'not-enrolled' }).access.user('signed'));
  await assert.rejects(() => harness({ ...claims, auth_time: now - 301 }).access.session('signed', env.TRAINER_SHARED_ORIGIN));
  await assert.rejects(() => harness(claims, { sub: 'foreign' }).access.workload('signed'));
  await assert.rejects(() => harness(claims, { exp: now - 1 }).access.workload('signed'));
});

test('the canonical meal instant retains the selected local day across midnight and daylight saving', async () => {
  const { localMealInstant } = await import('../lib/fitness/meals.js');
  assert.equal(localMealInstant('2026-12-01', '00:01', 'Asia/Makassar').toISOString(), '2026-11-30T16:01:00.000Z');
  assert.equal(localMealInstant('2026-11-30', '10:00', 'America/New_York').toISOString(), '2026-11-30T15:00:00.000Z');
  assert.equal(localMealInstant('2026-07-01', '10:00', 'America/New_York').toISOString(), '2026-07-01T14:00:00.000Z');
  assert.throws(() => localMealInstant('2026-03-08', '02:30', 'America/New_York'), { code: 'invalid_local_time' });
});

test('production can add one exact relay UID to the assistant pilot without changing native write eligibility', () => {
  const production = { APP_ENV: 'production' };
  const ownerOnly = new Set(['owner']);
  assert.deepEqual([...assistantPilotUids(production, ownerOnly)], ['owner']);
  const withRelay = assistantPilotUids({ ...production, TRAINER_SHARED_APPLE_RELAY_UID: 'relay-user' }, ownerOnly);
  assert.deepEqual([...withRelay], ['owner', 'relay-user']);
  assert.equal(withRelay.has('other-user'), false);
  assert.deepEqual([...ownerOnly], ['owner']);
  for (const [appEnv, uid] of [['staging', 'relay-user'], ['production', '*'], ['production', 'owner']]) {
    assert.throws(() => assistantPilotUids({ APP_ENV: appEnv, TRAINER_SHARED_APPLE_RELAY_UID: uid }, ownerOnly));
  }
});
