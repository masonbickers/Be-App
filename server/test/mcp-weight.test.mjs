import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { createTrainerMcpApp } from "@trainer/mcp-engine";

import { canUseProgrammes } from "../lib/fitness/canary.js";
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
  return { records, collection, doc, runTransaction(operation) {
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

test("weight OAuth discovery, concurrency, account isolation, restart and disconnect", async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const store = transactionalStore();
  const sharedStorePath = "../lib/fitness/store.js";
  let allowTx = true;
  const sharedIdentity = { isEnrolled: async () => true, enrolled: async (uid, tx) => ({ programmeManagement: !tx || allowTx,
    enabled: true, writesViaService: true, timezone: "Asia/Makassar",
  }) };
  const shared = sharedStorePath ? await import(sharedStorePath) : null;
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = "http://127.0.0.1:" + server.address().port;
  const resource = origin + "/mcp";
  const redirectUri = origin + "/callback";
  const clients = ["be-production-chatgpt", "other-client"].map(client_id => ({
    client_id, client_name: client_id, redirect_uris: [redirectUri], token_endpoint_auth_method: "none",
  }));
  let app;
  function start(weightLogging = true) {
    if (app) server.removeListener("request", app);
    app = createTrainerMcpApp({ origin, store, clients, weightLogging, weightAccess: canUseProgrammes("owner", sharedIdentity), renewableRefresh:true, apiKey: "test",
      authEmulator: "127.0.0.1:9099", allowedUids: new Set(["owner", "other-account"]),
      auth: { getUser: async () => ({ disabled: false }) }, log() {},
      ...(shared && { sharedIdentity, fitnessStore: shared.sharedFitnessStore(store, sharedIdentity),
        isFitnessError: error => error?.name === "Error" && Number.isInteger(error.status) }),
    });
    server.on("request", app);
  }
  const token = params => fetch(origin + "/token", { method: "POST", body: new URLSearchParams(params) });
  const refresh = (value, client_id = "be-production-chatgpt", extra = {}) => token({
    client_id, grant_type: "refresh_token", refresh_token: value, resource, ...extra,
  });
  const request = (path, options) => fetch(origin + path, options);
  const rpc = (access, method, params = {}) => request("/mcp", { method: "POST", headers: {
    Authorization: "Bearer " + access, "Content-Type": "application/json", Accept: "application/json, text/event-stream",
  }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const verify = access => rpc(access, "tools/list");
  async function issue(scopes, uid = "owner") {
    const code = secret();
    const verifier = secret();
    await store.collection("trainerMcpCodes").doc(digest(code)).create({
      uid, authTime: Math.floor(now / 1000), clientId: "be-production-chatgpt", redirectUri,
      challenge: Buffer.from(digest(verifier), "hex").toString("base64url"), scopes, resource, expiresAt: now + 120_000,
    });
    const response = await token({ client_id: "be-production-chatgpt", grant_type: "authorization_code", code,
      code_verifier: verifier, redirect_uri: redirectUri, resource });
    assert.equal(response.status, 200);
    return response.json();
  }

  start(false);
  const old = await issue(["meals:read","offline_access"]);
  const tools = async () => (await (await verify(old.access_token)).json()).result.tools.map(t=>t.name);
  const baseline = await tools();
  assert.ok(!baseline.includes("log_body_weight"));
  start();
  assert.deepEqual((await tools()).sort(), [...baseline,"log_body_weight"].sort());
  const discovery = await (await request("/.well-known/oauth-authorization-server")).json();
  assert.ok(discovery.scopes_supported.includes("weights:write"));
  const consent = await request("/authorize?" + new URLSearchParams({ client_id:"be-production-chatgpt",response_type:"code",
    redirect_uri:redirectUri,code_challenge:secret(),code_challenge_method:"S256",state:"test",
    scope:"meals:read weights:write offline_access",resource }));
  assert.match(await consent.text(), /Record body weight measurements/);
  const log = (access, weight=78.2) => rpc(access,"tools/call",{name:"log_body_weight",
    arguments:{weight,unit:"kg",request_id:"weigh-in-1"}});
  const result = async (access,weight) => (await (await log(access,weight)).json()).result.structuredContent;
  const weights = () => [...store.records.keys()].filter(key=>key.includes("/weights/"));
  assert.equal((await result(old.access_token)).error.code,"insufficient_scope");
  assert.deepEqual(weights(),[]);
  const scopes = ["weights:write","offline_access"];
  const owner = await issue(scopes);
  const [first,second] = await Promise.all([result(owner.access_token),result(owner.access_token)]);
  assert.ok(first.id, JSON.stringify(first));
  assert.deepEqual(first,second);
  assert.deepEqual(weights(),["users/owner/weights/"+first.id]);
  const entry = store.records.get(weights()[0]);
  assert.equal(entry.weight,78.2);
  assert.equal(entry.unit,"kg");
  assert.equal(entry.date.toISOString(),first.measuredAt);
  assert.equal((await result(owner.access_token,80)).error.code,"idempotency_conflict");
  const other = await issue(scopes,"other-account");
  assert.ok(!(await (await verify(other.access_token)).json()).result.tools.some(t=>t.name==="log_body_weight"));
  const denied = await (await log(other.access_token)).json();
  assert.ok(denied.error || denied.result?.isError);
  allowTx = false;
  assert.equal((await result(owner.access_token)).error.code,"forbidden");
  allowTx = true;
  now += 3601000;
  start();
  const rotated = await (await refresh(owner.refresh_token)).json();
  assert.deepEqual(await result(rotated.access_token),first);
  const grant = store.records.get("trainerMcpTokens/"+digest(rotated.access_token)).grantId;
  await app.locals.aiConnections.revoke("owner",grant);
  assert.equal((await log(rotated.access_token)).status,401);
  assert.equal(weights().length,1);
});
