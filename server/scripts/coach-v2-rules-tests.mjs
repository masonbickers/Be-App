import { Buffer } from 'node:buffer';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Local emulator only. Admin bypass is used solely for fixture setup/cleanup;
// every permission assertion uses an explicit end-user JWT or anonymous request.
const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = process.env.GCLOUD_PROJECT || 'demo-coach-v2';
if (!host || !/^(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host) || !project.startsWith('demo-')) {
  throw Error('Set FIRESTORE_EMULATOR_HOST to a loopback emulator and GCLOUD_PROJECT to a demo-* project. Production access is forbidden.');
}
const origin = `http://${host}`, base = `${origin}/v1/projects/${project}/databases/(default)/documents`;
const owner = `rules-owner-${Date.now()}`, other = `rules-other-${Date.now()}`;
const collections = ['coachThreads', 'coachGenerations', 'coachOperations', 'coachRecall', 'coachJobs', 'coachSettings', 'coachAttachments'];
const fixtures = [];
function token(uid, { verified = true, provider = 'password' } = {}) {
  const stamp = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ aud: project, iss: `https://securetoken.google.com/${project}`, sub: uid, user_id: uid, iat: stamp, exp: stamp + 3600, auth_time: stamp, email: `${uid}@example.test`, email_verified: verified, firebase: { identities: { email: [`${uid}@example.test`] }, sign_in_provider: provider } })}.`;
}
const ownerToken = token(owner), otherToken = token(other);
async function request(path, method = 'GET', credential, data) {
  const response = await fetch(`${base}/${path}`, { method, headers: { ...(credential ? { Authorization: `Bearer ${credential}` } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}
const document = { fields: { title: { stringValue: 'Rules integrity fixture' }, status: { stringValue: 'applied' }, uid: { stringValue: owner } } };
async function denied(path, method, credential, data) {
  const result = await request(path, method, credential, data);
  assert.equal(result.status, 403, `${method} ${path}: ${JSON.stringify(result.body)}`);
  assert.equal(result.body.error.status, 'PERMISSION_DENIED');
}
before(async () => {
  const content = await readFile(new URL(process.env.TEST_TRAINR_STAGING_RULES === '1' ? '../../firestore.staging.rules' : '../../firestore.rules', import.meta.url), 'utf8');
  const response = await fetch(`${origin}/emulator/v1/projects/${project}:securityRules`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }) });
  assert.equal(response.status, 200, await response.text());
  for (const collection of collections) fixtures.push(`users/${owner}/${collection}/existing`);
  fixtures.push(`users/${owner}/coachThreads/existing/messages/existing`, `users/${owner}/coachOperations/existing/receipts/existing`, `users/${owner}/coachRecall/existing/indexes/existing`, `users/${owner}/coachMemory/legacy`, `users/${owner}/me/goals`);
  for (const path of fixtures) {
    const seeded = await request(path, 'PATCH', 'owner', document);
    assert.equal(seeded.status, 200, JSON.stringify(seeded.body));
  }
});
after(async () => { for (const path of fixtures) await request(path, 'DELETE', 'owner'); });

for (const collection of collections) {
  test(`authenticated owner cannot forge, update, delete or read server-owned ${collection}`, async () => {
    const path = `users/${owner}/${collection}/existing`;
    await denied(path, 'GET', ownerToken);
    await denied(`users/${owner}/${collection}/forged`, 'PATCH', ownerToken, document);
    await denied(path, 'PATCH', ownerToken, document);
    await denied(path, 'DELETE', ownerToken);
    await denied(`users/${owner}/${collection}`, 'GET', ownerToken);
  });
  test(`other account and anonymous clients cannot access ${collection}`, async () => {
    const path = `users/${owner}/${collection}/existing`;
    for (const credential of [otherToken, undefined]) {
      await denied(path, 'GET', credential);
      await denied(path, 'PATCH', credential, document);
      await denied(path, 'DELETE', credential);
    }
  });
}

test('nested messages, receipts, and recall indexes cannot bypass authority rules', async () => {
  for (const suffix of ['coachThreads/existing/messages/existing', 'coachOperations/existing/receipts/existing', 'coachRecall/existing/indexes/existing']) {
    for (const credential of [ownerToken, otherToken, undefined]) {
      await denied(`users/${owner}/${suffix}`, 'GET', credential);
      await denied(`users/${owner}/${suffix}`, 'PATCH', credential, document);
    }
  }
});

test('verified owner retains legacy preference and ordinary account access', async () => {
  for (const suffix of ['coachMemory/legacy', 'me/goals']) {
    const path = `users/${owner}/${suffix}`;
    assert.equal((await request(path, 'GET', ownerToken)).status, 200);
    assert.equal((await request(path, 'PATCH', ownerToken, document)).status, 200);
    await denied(path, 'GET', otherToken);
    await denied(path, 'PATCH', otherToken, document);
    await denied(path, 'GET', undefined);
    await denied(path, 'PATCH', token(owner, { verified: false }), document);
  }
});

test('collection-group query cannot read another account conversation messages', async () => {
  const response = await fetch(`${base}:runQuery`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'messages', allDescendants: true }], limit: 10 } }) });
  assert.equal(response.status, 403, await response.text());
});

test('Garmin credentials and provider routing are server-only, while profile status is readable and protected', async () => {
  const userPath = `users/${owner}`;
  const status = { mapValue: { fields: { connected: { booleanValue: true } } } };
  const profile = { fields: { integrations: { mapValue: { fields: { garmin: status } } }, name: { stringValue: 'Fixture' } } };
  const sensitivePaths = [`garminConnections/${owner}/profiles/garmin`, 'garminConnectionOwners/fixture'];
  try {
    for (const path of [userPath, ...sensitivePaths]) assert.equal((await request(path, 'PATCH', 'owner', profile)).status, 200);
    const before = await request(userPath, 'GET', ownerToken);
    assert.equal(before.status, 200);
    assert.equal(before.body.fields.integrations.mapValue.fields.garmin.mapValue.fields.connected.booleanValue, true);
    await denied(userPath + '?updateMask.fieldPaths=integrations', 'PATCH', ownerToken, { fields: { integrations: { mapValue: { fields: {} } } } });
    await denied(userPath, 'DELETE', ownerToken);
    assert.equal((await request(userPath + '?updateMask.fieldPaths=name', 'PATCH', ownerToken, { fields: { name: { stringValue: 'Edited' } } })).status, 200);
    for (const path of sensitivePaths) for (const credential of [ownerToken, otherToken]) {
      await denied(path, 'GET', credential);
      await denied(path, 'PATCH', credential, document);
    }
  } finally {
    for (const path of [userPath, ...sensitivePaths]) await request(path, 'DELETE', 'owner');
  }
});

test('only the server can enrol pilot accounts in guarded fitness writes', async () => {
  const enrollment = 'trainerPilotUsers/' + owner;
  fixtures.push(enrollment);
  for (const name of ['meals', 'sessionLogs', 'trainSessions']) {
    const path = 'users/' + owner + '/' + name + '/guarded';
    fixtures.push(path);
    assert.equal((await request(path, 'PATCH', ownerToken, document)).status, 200);
  }
  const policy = { fields: { writesViaService: { booleanValue: true }, enabled: { booleanValue: true } } };
  await denied(enrollment, 'PATCH', ownerToken, policy);
  assert.equal((await request(enrollment, 'PATCH', 'owner', policy)).status, 200);
  await denied(enrollment, 'GET', ownerToken);
  for (const name of ['meals', 'sessionLogs', 'trainSessions']) {
    const path = 'users/' + owner + '/' + name + '/guarded';
    assert.equal((await request(path, 'GET', ownerToken)).status, 200);
    await denied(path, 'PATCH', ownerToken, document);
    await denied(path, 'DELETE', ownerToken);
    await denied(path, 'GET', otherToken);
    await denied(path, 'GET');
    const legacy = 'users/' + other + '/' + name + '/legacy-build';
    fixtures.push(legacy);
    assert.equal((await request(legacy, 'PATCH', otherToken, document)).status, 200);
    assert.equal((await request(legacy, 'GET', otherToken)).status, 200);
    assert.equal((await request(legacy, 'DELETE', otherToken)).status, 200);
  }
  const draft = 'users/' + owner + '/trainerWorkoutDrafts/guarded';
  fixtures.push(draft);
  assert.equal((await request(draft, 'PATCH', 'owner', document)).status, 200);
  await denied(draft, 'GET', ownerToken);
  await denied(draft, 'PATCH', ownerToken, document);
});

test('older clients retain legacy plan CRUD but can only read managed programmes', async () => {
  const plan = `users/${owner}/plans/compatibility`;
  const managed = {fields:{...document.fields, programmeSchema:{integerValue:'1'}}};
  try {
    await denied(plan,'PATCH',ownerToken,managed);
    assert.equal((await request(plan,'PATCH',ownerToken,document)).status,200);
    assert.equal((await request(plan,'DELETE',ownerToken)).status,200);
    assert.equal((await request(plan,'PATCH','owner',managed)).status,200);
    assert.equal((await request(plan,'GET',ownerToken)).status,200);
    await denied(plan,'GET',otherToken);
    await denied(plan,'PATCH',ownerToken,document);
    await denied(plan,'PATCH',ownerToken,managed);
    await denied(plan,'DELETE',ownerToken);
    assert.deepEqual((await request(plan,'GET',ownerToken)).body.fields,managed.fields);
  } finally {
    await request(plan,'DELETE','owner');
  }
});

test('managed workout logs remain protected after assistant enrollment is removed', async () => {
  const marker = 'trainerProgrammeOwners/' + other;
  await denied(marker,'PATCH',otherToken,document);
  try {
    assert.equal((await request(marker,'PATCH','owner',document)).status,200);
    for (const collection of ['sessionLogs','trainSessions']) {
      const path = 'users/' + other + '/' + collection + '/previous-session';
      await denied(path,'PATCH',otherToken,document);
      assert.equal((await request(path,'GET',otherToken)).status,404);
    }
    await denied(marker,'DELETE',otherToken);
  } finally {
    await request(marker,'DELETE','owner');
  }
});
