import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { createTrainerMcpApp } from "@trainer/mcp-engine";

const day = 86_400_000;
const digest = value => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");

function transactionalStore() {
  const records = new Map();
  const doc = key => ({
    key, id: key.split("/").at(-1), get: async () => snapshot(records, key),
    create: async data => { assert.ok(!records.has(key)); records.set(key, data); },
    collection: name => collection(key + "/" + name),
  });
  const collection = name => ({ doc: (id = secret()) => doc(name + "/" + id) });
  function snapshot(data, key) {
    return { exists: data.has(key), data: () => data.get(key), get: field => data.get(key)?.[field] };
  }
  let queue = Promise.resolve();
  return { collection, doc, runTransaction(operation) {
    const result = queue.then(async () => {
      const staged = new Map(records);
      const value = await operation({
        get: async ref => snapshot(staged, ref.key),
        create(ref, row) { assert.ok(!staged.has(ref.key)); staged.set(ref.key, row); },
        set(ref, row) { staged.set(ref.key, row); },
        update(ref, row) { assert.ok(staged.has(ref.key)); staged.set(ref.key, { ...staged.get(ref.key), ...row }); },
        delete(ref) { staged.delete(ref.key); },
      });
      records.clear();
      for (const [key, row] of staged) records.set(key, row);
      return value;
    });
    queue = result.catch(() => {});
    return result;
  } };
}

test("staging discovery, refresh rotation, cross-client isolation, restart, and disconnect", async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const store = transactionalStore();
  let selfServiceEnabled = false;
  const sharedIdentity = {
    isEnrolled: async uid => uid !== "self-serve-account" || selfServiceEnabled,
    enrolled: async uid => ({ enabled: true, writesViaService: true, timezone: "Asia/Makassar",
      selfService: uid === "self-serve-account" && selfServiceEnabled }),
  };
  const shared = await import("../lib/fitness/store.js");
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = "http://127.0.0.1:" + server.address().port;
  const resource = origin + "/mcp";
  const redirectUri = origin + "/callback";
  const clients = ["chatgpt", "other-client"].map(client_id => ({
    client_id, client_name: client_id, redirect_uris: [redirectUri], token_endpoint_auth_method: "none",
  }));
  let app;
  function start(renewableRefresh = true, programmeManagement = renewableRefresh) {
    if (app) server.removeListener("request", app);
    app = createTrainerMcpApp({ origin, store, clients, renewableRefresh, programmeManagement, agentReminders: true, apiKey: "test",
      authEmulator: "127.0.0.1:9099", allowedUids: new Set(["owner", "other-account"]), selfServiceClientId: "chatgpt",
      auth: { getUser: async () => ({ disabled: false }) }, log() {},
      sharedIdentity, fitnessStore: shared.sharedFitnessStore(store, sharedIdentity),
      isFitnessError: error => error?.name === "Error" && Number.isInteger(error.status),
    });
    server.on("request", app);
  }
  const token = params => fetch(origin + "/token", { method: "POST", body: new URLSearchParams(params) });
  const refresh = (value, client_id = "chatgpt", extra = {}) => token({
    client_id, grant_type: "refresh_token", refresh_token: value, resource, ...extra,
  });
  const request = (path, options) => fetch(origin + path, options);
  const rpc = (access, method, params = {}) => request("/mcp", { method: "POST", headers: {
    Authorization: "Bearer " + access, "Content-Type": "application/json", Accept: "application/json, text/event-stream",
  }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const verify = access => rpc(access, "tools/list");
  const meal = { day: "2026-12-05", time: "10:00", category: "snack", description: "Watermelon", kcal: 120,
    protein: 2.4, carbs: 30.2, fat: 0.6, serving: { quantity: 400, unit: "g" }, estimated: true };
  const create = (access, kcal = 120) => rpc(access, "tools/call", {
    name: "create_meal", arguments: { request_id: "retry-across-refresh", meal: { ...meal, kcal } },
  });
  async function issue(scopes, uid = "owner", clientId = "chatgpt", expected = 200) {
    const code = secret();
    const verifier = secret();
    await store.collection("trainerMcpCodes").doc(digest(code)).create({
      uid, authTime: Math.floor(now / 1000), clientId, redirectUri,
      challenge: Buffer.from(digest(verifier), "hex").toString("base64url"), scopes, resource, expiresAt: now + 120_000,
    });
    const response = await token({ client_id: clientId, grant_type: "authorization_code", code,
      code_verifier: verifier, redirect_uri: redirectUri, resource });
    assert.equal(response.status, expected);
    return response.json();
  }

  start(false);
  const legacyMetadata = await (await request("/.well-known/oauth-authorization-server")).json();
  assert.ok(!legacyMetadata.scopes_supported.includes("programmes:write"));
  const legacy = await issue(["meals:read"]);
  assert.equal(legacy.expires_in, 900);
  start();
  const discovery = await (await request("/.well-known/oauth-authorization-server")).json();
  assert.ok(discovery.grant_types_supported.includes("refresh_token"));
  assert.ok(discovery.scopes_supported.includes("offline_access"));
  assert.ok(discovery.scopes_supported.includes("programmes:write"));
  const tools = (await (await verify(legacy.access_token)).json()).result.tools;
  assert.ok(tools.some(tool => tool.name === "get_training_schedule"));
  assert.ok(tools.some(tool => tool.name === "schedule_reminder"));
  assert.ok(discovery.scopes_supported.includes("reminders:write"));
  assert.ok(tools.some(tool => tool.name === "create_training_programme"));
  assert.ok(!tools.some(tool => /push.*garmin|publish.*garmin/.test(tool.name)));
  const protectedResource = await (await request("/.well-known/oauth-protected-resource/mcp")).json();
  assert.ok(!protectedResource.scopes_supported.includes("offline_access"));

  const authorization = await request("/authorize?" + new URLSearchParams({ client_id: "chatgpt",
    response_type: "code", redirect_uri: redirectUri, code_challenge: secret(), code_challenge_method: "S256",
    state: "test", scope: "offline_access meals:read", resource }));
  assert.equal(authorization.status, 200);
  assert.match(await authorization.text(), /Keep this connection active/);

  await issue(["meals:read"], "self-serve-account", "chatgpt", 400);
  selfServiceEnabled = true;
  await issue(["meals:read"], "self-serve-account", "other-client", 400);
  const selfServe = await issue(["meals:read", "meals:write", "offline_access"], "self-serve-account");
  const selfServeMeal = (await (await create(selfServe.access_token)).json()).result.structuredContent;
  assert.ok(selfServeMeal.id);
  assert.equal((await (await create(selfServe.access_token)).json()).result.structuredContent.id, selfServeMeal.id);
  selfServiceEnabled = false;
  assert.equal((await verify(selfServe.access_token)).status, 401);
  assert.equal((await refresh(selfServe.refresh_token)).status, 400);

  const original = await issue(["meals:read", "meals:write", "offline_access"]);
  assert.equal(original.expires_in, 3600);
  assert.equal(original.scope, "meals:read meals:write offline_access");
  assert.equal((await refresh(original.refresh_token, "other-client")).status, 400);
  assert.equal((await refresh(original.refresh_token, "chatgpt", { scope: "workouts:write" })).status, 400);
  const firstMeal = (await (await create(original.access_token)).json()).result.structuredContent;
  assert.ok(firstMeal.id);
  now += 3_601_000;
  assert.equal((await create(original.access_token)).status, 401);
  assert.equal((await verify(original.access_token)).status, 401);

  start();
  const replies = await Promise.all([refresh(original.refresh_token), refresh(original.refresh_token)]);
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 400]);
  const rotated = await replies.find(reply => reply.ok).json();
  assert.notEqual(rotated.refresh_token, original.refresh_token);
  assert.equal((await verify(rotated.access_token)).status, 200);
  const retryMeal = (await (await create(rotated.access_token)).json()).result.structuredContent;
  assert.equal(retryMeal.id, firstMeal.id);
  assert.equal((await (await create(rotated.access_token, 121)).json()).result.structuredContent.error.code, "idempotency_conflict");
  const outsider = await issue(["meals:read"], "other-account");
  const foreignMeal = await rpc(outsider.access_token, "tools/call", {
    name: "get_meal", arguments: { id: firstMeal.id },
  });
  assert.equal((await foreignMeal.json()).result.structuredContent.error.code, "not_found");
  now += 11_000;
  assert.equal((await refresh(original.refresh_token)).status, 400);
  assert.equal((await verify(rotated.access_token)).status, 401);

  const migrated = await (await refresh(legacy.refresh_token)).json();
  assert.equal(migrated.expires_in, 3600);
  now += 89 * day;
  const renewed = await refresh(migrated.refresh_token);
  assert.equal(renewed.status, 200);
  const last = await renewed.json();
  const grantId = (await store.collection("trainerMcpTokens").doc(digest(last.access_token)).get()).data().grantId;
  await assert.rejects(app.locals.aiConnections.revoke("other-account", grantId), { status: 404 });
  assert.equal((await verify(last.access_token)).status, 200);
  await app.locals.aiConnections.revoke("owner", grantId);
  assert.equal((await verify(last.access_token)).status, 401);
  assert.equal((await refresh(last.refresh_token)).status, 400);

  let bounded = await issue(["meals:read"]);
  for (let index = 0; index < 4; index++) {
    now += 89 * day;
    const reply = await refresh(bounded.refresh_token);
    assert.equal(reply.status, 200);
    bounded = await reply.json();
  }
  now += 9 * day;
  assert.equal((await refresh(bounded.refresh_token)).status, 400);

  const idle = await issue(["meals:read"]);
  now += 90 * day;
  assert.equal((await refresh(idle.refresh_token)).status, 400);
});
