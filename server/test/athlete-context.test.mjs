import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { createTrainerMcpApp } from "@trainer/mcp-engine";

import { canUseProgrammes } from "../lib/fitness/canary.js";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");

import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

test(
  "isolated onboarding → consent, coaching, update and calendar sync",
  { skip: !process.env.TRAINR_MOBILE_ROOT, timeout: 30000 },
  async (t) => {
    assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d+$/);
    const mobile = (rel) => import(pathToFileURL(resolve(process.env.TRAINR_MOBILE_ROOT, rel)));
    const model = await mobile("src/lib/onboarding/setupModel.mjs");
    const { normalizeTrainingPlan } = await mobile("src/lib/train/trainingSessionModel.mjs");
    const firebase = initializeApp({ projectId: "demo-trainer-shared" }, "athlete-qa");
    const store = getFirestore(firebase);
    t.after(() => deleteApp(firebase));
    const now = Date.now();
    const owner = "qa_" + secret();
    const access = async (uid, tx) => {
      const ref = store.doc("trainerPilotUsers/" + uid);
      return (await (tx ? tx.get(ref) : ref.get())).data();
    };
    const sharedIdentity = { isEnrolled: async (uid) => !!(await access(uid)), enrolled: access };
    for (const uid of [owner, "other-account"])
      await store.doc("trainerPilotUsers/" + uid).set({
        enabled: true,
        programmeManagement: true,
        writesViaService: true,
        timezone: "Asia/Makassar",
        planIds: [],
      });
    const { assistantGarminReads } = await import("../lib/garmin/assistantReads.mjs");
    const garminUserId = secret();
    const route = store.doc("garminConnectionOwners/" + digest(garminUserId));
    await route.set({ uid: owner, profiles: ["garmin"] });
    await store.doc("garminConnections/" + owner + "/profiles/garmin").set({ connected: true, garminUserId });
    await store.collection("users/" + owner + "/garmin_health").add({
      date: new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Makassar",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(now)),
      kind: "sleeps",
      sleepDurationMinutes: 420,
      garminUserId,
    });
    const gate = canUseProgrammes(owner, sharedIdentity);
    const shared = await import("../lib/fitness/store.js");
    const draft = {
      ...model.createSetupDraft("QA"),
      goal: "Mixed training",
      goals: ["Mixed training"],
      ability: "Advanced",
      preferredDays: ["Tue", "Thu"],
      sessionsPerWeek: "3",
      sessionLength: "45 minutes",
      doubleSessions: "Yes",
      coachingStyle: "Direct",
      weeklyKm: "18",
      nutritionGoal: "Performance",
      dailyCalories: "2500",
      trainingBackground: "private background",
      heightCm: "183",
      limitations: "private note",
      weightKg: "71",
    };
    const root = store.doc("users/" + owner);
    const values = model.buildSetupValues(draft, {});
    // The app uses the modular client SDK. Exercise its rules, including a second account.
    const requireMobile = createRequire(resolve(process.env.TRAINR_MOBILE_ROOT, "package.json"));
    const client = requireMobile("firebase/firestore");
    const apps = requireMobile("firebase/app");
    function asUser(uid) {
      const app = apps.initializeApp({ projectId: "demo-trainer-shared" }, uid);
      const sdk = client.getFirestore(app);
      client.connectFirestoreEmulator(
        sdk,
        "127.0.0.1",
        Number(process.env.FIRESTORE_EMULATOR_HOST.split(":")[1]),
        { mockUserToken: { sub: uid, email_verified: true, firebase: { sign_in_provider: "apple.com" } } },
      );
      t.after(() => apps.deleteApp(app));
      return sdk;
    }
    const device = asUser(owner);
    const outsider = asUser("other-account");
    const userPath = "users/" + owner;
    const privatePath = userPath + "/coachingPrivacy/current";
    await root.set({ email: "private@example.test", integrations: { garmin: { connected: true } } });
    await client.runTransaction(device, async (tx) => {
      const user = client.doc(device, userPath);
      await tx.get(user);
      tx.set(user, { trainingPreferences: values.planPrefs, onboardingComplete: true }, { merge: true });
      tx.set(client.doc(device, userPath + "/planPrefs/current"), values.planPrefs, { merge: true });
      tx.set(
        client.doc(device, userPath + "/nutrition/profile"),
        model.buildSetupNutritionPatch(values.nutritionInput),
        { merge: true },
      );
      tx.set(client.doc(device, privatePath), model.privacyValues(draft), { merge: true });
    });
    const denied = { code: "permission-denied" };
    await assert.rejects(client.getDocFromServer(client.doc(outsider, privatePath)), denied);
    await assert.rejects(client.updateDoc(client.doc(outsider, privatePath), { shareNotes: true }), denied);
    const privacy = { update: (patch) => client.updateDoc(client.doc(device, privatePath), patch) };

    for (const i of [0, 1])
      await root
        .collection("weights")
        .add({ weight: 71 + i, date: new Date(now - 86400000 * i), note: "never share" });
    await root.collection("trainSessions").add({
      title: "Squats",
      status: "completed",
      completedAt: new Date(),
      notes: "never share",
      strengthLog: {
        entries: [{ title: "Squat", performed: { setLogs: [{ completed: true, reps: 10, loadKg: 50 }] } }],
      },
    });
    assert.match(model.coachingPrompt(draft), /Mixed training/);
    assert.doesNotMatch(model.coachingPrompt(draft), /private/);
    const server = createServer();
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const origin = "http://127.0.0.1:" + server.address().port;
    const resource = origin + "/mcp";
    const redirectUri = origin + "/callback";
    const clients = ["be-production-chatgpt", "other-client"].map((client_id) => ({
      client_id,
      client_name: client_id,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
    }));
    let app;
    function start(enabled = true) {
      if (app) server.removeListener("request", app);
      app = createTrainerMcpApp({
        origin,
        store,
        clients,
        weightLogging: true,
        programmeManagement: true,
        agentReminders: true,
        programmeAccess: gate,
        athleteAccess: enabled ? gate : undefined,
        ...assistantGarminReads(store, sharedIdentity),
        weightAccess: canUseProgrammes(owner, sharedIdentity),
        renewableRefresh: true,
        apiKey: "test",
        authEmulator: "127.0.0.1:9099",
        allowedUids: new Set([owner, "other-account"]),
        auth: { getUser: async () => ({ disabled: false }) },
        log() {},
        ...(shared && {
          sharedIdentity,
          fitnessStore: shared.sharedFitnessStore(store, sharedIdentity),
          isFitnessError: (error) => error?.name === "Error" && Number.isInteger(error.status),
        }),
      });
      server.on("request", app);
    }
    const token = (params) => fetch(origin + "/token", { method: "POST", body: new URLSearchParams(params) });
    const request = (path, options) => fetch(origin + path, options);
    const rpc = (access, method, params = {}) =>
      request("/mcp", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + access,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
    const verify = (access) => rpc(access, "tools/list");
    async function issue(scopes, uid = owner) {
      const code = secret();
      const verifier = secret();
      await store
        .collection("trainerMcpCodes")
        .doc(digest(code))
        .create({
          uid,
          authTime: Math.floor(now / 1000),
          clientId: "be-production-chatgpt",
          redirectUri,
          challenge: Buffer.from(digest(verifier), "hex").toString("base64url"),
          scopes,
          resource,
          expiresAt: now + 120_000,
        });
      const response = await token({
        client_id: "be-production-chatgpt",
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        resource,
      });
      assert.equal(response.status, 200);
      return response.json();
    }

    start(false);
    const legacy = await issue(["meals:read", "workouts:read"]);
    const list = async (token) =>
      (await (await verify(token.access_token)).json()).result.tools.map((x) => x.name).sort();
    const baseline = await list(legacy);
    assert.equal(baseline.length, 21);
    assert.deepEqual(baseline,["add_planned_session","change_training_programme_status","correct_meal","create_meal","create_training_programme","delete_meal","get_daily_food_log","get_daily_totals","get_garmin_activities","get_garmin_recovery","get_meal","get_training_programmes","get_training_schedule","get_workout","log_body_weight","record_workout_sets","remove_planned_session","reschedule_planned_session","restore_meal","schedule_reminder","update_planned_session"]);
    start(true);
    const scopes = (await (await request("/.well-known/oauth-authorization-server")).json()).scopes_supported;
    const consent = await request(
      "/authorize?" +
        new URLSearchParams({
          client_id: "be-production-chatgpt",
          response_type: "code",
          redirect_uri: redirectUri,
          code_challenge: secret(),
          code_challenge_method: "S256",
          state: "test",
          scope: scopes.join(" "),
          resource,
        }),
    );
    assert.match(await consent.text(), /Read shared|Read height/);
    const call = async (token, name, args = {}) => {
      const response = await (await rpc(token.access_token, "tools/call", { name, arguments: args })).json();
      if (response.result?.isError || response.error) throw Error(JSON.stringify(response));
      return response.result.structuredContent;
    };
    await assert.rejects(call(legacy, "get_athlete_profile"), /insufficient_scope/);
    const other = await issue(["profile:read"], "other-account");
    assert.ok(!(await list(other)).includes("get_athlete_profile"));
    await assert.rejects(call(other, "get_coaching_context"));
    const limited = await issue(["profile:read"]);
    const full = await issue(scopes);
    assert.deepEqual(
      await list(full),
      [...baseline, "get_athlete_profile", "get_coaching_context", "update_athlete_profile"].sort(),
    );
    const ctx = await call(full, "get_coaching_context");
    assert.deepEqual(ctx.unavailable, []);
    assert.equal(ctx.profile.weeklyKm, 18);
    assert.equal(ctx.trainingHistory[0].exercises[0].sets[0].reps, 10);
    assert.equal(ctx.nutritionTargets.kcal, 2500);
    assert.equal(ctx.recovery.length, 3);
    assert.equal(ctx.recovery[0].metrics.find((m) => m.key === "sleep").value, 420);
    await route.update({ disputed: true });
    const disputed = await call(full, "get_coaching_context");
    assert.deepEqual(disputed.unavailable, ["recovery"]);
    assert.equal(disputed.recovery, undefined);
    assert.doesNotMatch(JSON.stringify(ctx), /private|never share|weightTrend|heightCm|profileWeight/);
    await privacy.update({ shareNotes: true, shareWeight: true });
    assert.doesNotMatch(
      JSON.stringify(await call(limited, "get_coaching_context")),
      /private|weightTrend|heightCm|recovery|nutritionTargets|trainingHistory/,
    );
    const sensitive = await call(full, "get_coaching_context");
    assert.equal(sensitive.optionalNotes.limitations, "private note");
    assert.equal(sensitive.weightTrend.changeKg, -1);
    assert.doesNotMatch(JSON.stringify(sensitive), /never share|private@/);
    await privacy.update({ shareNotes: false, shareWeight: false });
    assert.equal((await call(full, "get_athlete_profile")).optionalNotes, undefined);
    const patch = {
      request_id: "update",
      expectedVersion: ctx.version,
      changes: { preferredTime: "Morning" },
    };
    await assert.rejects(call(limited, "update_athlete_profile", patch));
    await assert.rejects(call(full, "update_athlete_profile", { ...patch, changes: { shareNotes: true } }));
    const update = await call(full, "update_athlete_profile", patch);
    assert.deepEqual(await call(full, "update_athlete_profile", patch), update);
    await assert.rejects(
      call(full, "update_athlete_profile", { ...patch, request_id: "stale" }),
      /version_conflict/,
    );
    assert.equal((await root.get()).data().integrations.garmin.connected, true);
    assert.equal((await call(full, "get_athlete_profile")).profile.preferredTime, "Morning");
    const shift = (n) => new Date(Date.parse(ctx.today) + n * 86400000).toISOString().slice(0, 10);
    const monday = 8 - (new Date(ctx.today).getUTCDay() || 7);
    const startDay = shift(monday),
      end = shift(monday + 6);
    const dates = ctx.profile.preferredDays.map((d) => shift(monday + model.DAYS.indexOf(d)));
    const gym = {
      type: "strength",
      title: "Strength",
      exercises: [{ name: "Squat", sets: 3, reps: "6-8", restSeconds: 120 }],
    };
    const run = { type: "run", title: "Easy", steps: [{ stepType: "work", distanceMeters: 3000 }] };
    const programme = {
      request_id: "week",
      title: "QA hybrid",
      start: startDay,
      end,
      sessions: [
        { day: dates[0], session: gym },
        { day: dates[0], session: run },
        { day: dates[1], session: gym },
      ],
    };
    let stop;
    const incoming = new Promise((ok, fail) => {
      stop = client.onSnapshot(
        client.collection(device, userPath + "/plans"),
        (snap) => {
          if (snap.size) ok(snap.docs[0]);
        },
        fail,
      );
    });
    t.after(() => stop());
    const result = await call(full, "create_training_programme", programme);
    assert.deepEqual(await call(full, "create_training_programme", programme), result);
    const snap = await incoming;
    assert.equal(snap.id, result.planId);
    const path = userPath + "/plans/" + snap.id;
    await assert.rejects(client.getDocFromServer(client.doc(outsider, path)), denied);
    await assert.rejects(client.updateDoc(client.doc(device, path), { weeks: [] }), denied);
    assert.equal((await root.collection("plans").get()).size, 1);
    const days = normalizeTrainingPlan(snap.data()).weeks[0].days;
    assert.equal(days[1].sessions.length, 2);
    assert.equal(days[3].sessions.length, 1);
    const schedule = await call(full, "get_training_schedule", { start: startDay, end });
    assert.deepEqual(
      days.flatMap((d) => d.sessions.map((x) => x.permanentSessionKey)),
      schedule.sessions.map((x) => x.sessionKey),
    );
    start(false);
    assert.deepEqual(await list(full), baseline);
    await assert.rejects(call(full, "get_coaching_context"));
  },
);
