import { garminConnections } from "../lib/garmin/connectionStore.js";
// server/routes/garmin.js
import crypto from "crypto";
import express from "express";
import admin from "../admin.js";
import { createRequireUser, requireUser } from "../utils/requireUser.js";

const router = express.Router();

function base64url(buf) {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function sha256(input) {
  return crypto.createHash("sha256").update(input).digest();
}

function randomString(len = 64) {
  return base64url(crypto.randomBytes(len)).slice(0, 96);
}

// --- Redirect helpers ---
function defaultDeepLinkOk() {
  return process.env.APP_DEEPLINK_SUCCESS || "version10app://garmin-linked";
}

function defaultDeepLinkFail() {
  return process.env.APP_DEEPLINK_FAIL || "version10app://garmin-linked";
}

function withQuery(url, paramsObj) {
  const hasQ = url.includes("?");
  const qs = new URLSearchParams(paramsObj).toString();
  return url + (hasQ ? "&" : "?") + qs;
}

function isAllowedAppReturn(url) {
  return (
    typeof url === "string" &&
    (url.startsWith("version10app://") || url.startsWith("exp://"))
  );
}

function pickBestReturnUrl(preferred, fallback) {
  if (isAllowedAppReturn(preferred)) return preferred;
  if (isAllowedAppReturn(fallback)) return fallback;
  return defaultDeepLinkOk();
}

/**
 * Store PKCE verifier by state so callback can complete exchange.
 */
async function putState(state, payload) {
  const db = admin.firestore();
  await db.collection("garmin_oauth_states").doc(state).set({
    ...payload,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    expiresAtMs: Date.now() + 15 * 60 * 1000,
  });
}

async function getState(state) {
  const db = admin.firestore();
  const ref = db.collection("garmin_oauth_states").doc(state);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (data?.expiresAtMs && Date.now() > Number(data.expiresAtMs)) return null;
  if (!data?.trainerWeb) return { ref, data };
  return db.runTransaction(async tx => {
    const pending = (await tx.get(ref)).data();
    if (!pending?.trainerWeb || !Number.isFinite(pending.expiresAtMs) || pending.expiresAtMs <= Date.now()) return null;
    tx.delete(ref);
    return { data: pending };
  });
}

async function deleteStateByRef(ref) {
  try {
    await ref.delete();
  } catch (e) {
    console.warn("Garmin state delete failed");
  }
}

const TOKEN_ENDPOINT = "https://diauth.garmin.com/di-oauth2-service/oauth/token";
const USER_ID_ENDPOINT = "https://apis.garmin.com/wellness-api/rest/user/id";

function hasAnyActivityCredentialEnv() {
  return !!(
    process.env.GARMIN_ACTIVITY_CLIENT_ID ||
    process.env.GARMIN_ACTIVITY_CLIENT_SECRET ||
    process.env.GARMIN_ACTIVITY_REDIRECT_URI
  );
}

function hasAnyTrainingCredentialEnv() {
  return !!(
    process.env.GARMIN_TRAINING_CLIENT_ID ||
    process.env.GARMIN_TRAINING_CLIENT_SECRET ||
    process.env.GARMIN_TRAINING_REDIRECT_URI
  );
}

function getGarminOAuthConfig(profile = "activity") {
  const useActivity = profile === "activity" && hasAnyActivityCredentialEnv();
  const useTraining = profile === "training" && hasAnyTrainingCredentialEnv();
  const useHealth = profile === "health";

  const config = useActivity
    ? {
        profile: "activity",
        integrationKey: "garminActivity",
        clientId: process.env.GARMIN_ACTIVITY_CLIENT_ID,
        clientSecret: process.env.GARMIN_ACTIVITY_CLIENT_SECRET,
        redirectUri:
          process.env.GARMIN_ACTIVITY_REDIRECT_URI ||
          process.env.GARMIN_REDIRECT_URI,
        missingClientMessage:
          "Missing GARMIN_ACTIVITY_CLIENT_ID or GARMIN_ACTIVITY_REDIRECT_URI",
        missingSecretMessage:
          "Missing GARMIN_ACTIVITY_CLIENT_ID, GARMIN_ACTIVITY_CLIENT_SECRET, or GARMIN_ACTIVITY_REDIRECT_URI",
      }
    : useTraining
      ? {
          profile: "training",
          integrationKey: "garminTraining",
          clientId: process.env.GARMIN_TRAINING_CLIENT_ID,
          clientSecret: process.env.GARMIN_TRAINING_CLIENT_SECRET,
          redirectUri:
            process.env.GARMIN_TRAINING_REDIRECT_URI ||
            process.env.GARMIN_REDIRECT_URI,
          missingClientMessage:
            "Missing GARMIN_TRAINING_CLIENT_ID or GARMIN_TRAINING_REDIRECT_URI",
          missingSecretMessage:
            "Missing GARMIN_TRAINING_CLIENT_ID, GARMIN_TRAINING_CLIENT_SECRET, or GARMIN_TRAINING_REDIRECT_URI",
        }
    : useHealth
    ? {
        profile: "health",
        integrationKey: "garmin",
        clientId: process.env.GARMIN_HEALTH_CLIENT_ID || process.env.GARMIN_CLIENT_ID,
        clientSecret:
          process.env.GARMIN_HEALTH_CLIENT_SECRET || process.env.GARMIN_CLIENT_SECRET,
        redirectUri:
          process.env.GARMIN_HEALTH_REDIRECT_URI || process.env.GARMIN_REDIRECT_URI,
        missingClientMessage:
          "Missing GARMIN_HEALTH_CLIENT_ID/GARMIN_CLIENT_ID or GARMIN_HEALTH_REDIRECT_URI/GARMIN_REDIRECT_URI",
        missingSecretMessage:
          "Missing GARMIN_HEALTH_CLIENT_ID/GARMIN_CLIENT_ID, GARMIN_HEALTH_CLIENT_SECRET/GARMIN_CLIENT_SECRET, or GARMIN_HEALTH_REDIRECT_URI/GARMIN_REDIRECT_URI",
      }
    : {
        profile: "default",
        integrationKey: "garmin",
        clientId: process.env.GARMIN_CLIENT_ID,
        clientSecret: process.env.GARMIN_CLIENT_SECRET,
        redirectUri: process.env.GARMIN_REDIRECT_URI,
        missingClientMessage: "Missing GARMIN_CLIENT_ID or GARMIN_REDIRECT_URI",
        missingSecretMessage:
          "Missing GARMIN_CLIENT_ID, GARMIN_CLIENT_SECRET, or GARMIN_REDIRECT_URI",
      };

  return config;
}

/** Save tokens in the server-owned Garmin connection store. */
async function saveGarminIntegration(uid, integration, integrationKey, linkEpoch) {
  const saved = await garminConnections(admin.firestore()).write(uid, integrationKey, integration, null, { requireProfile: true, linkEpoch });
  if (!saved) throw new Error('Garmin profile is unavailable');
}

async function safeJson(resp) {
  try {
    return await resp.json();
  } catch {
    return {};
  }
}

function trainerWebReturn() {
  if (process.env.APP_ENV !== "production" || process.env.TRAINER_SHARED_GARMIN_ENABLED !== "1") return null;
  try {
    const origin = new URL(process.env.TRAINER_SHARED_ORIGIN);
    if (origin.protocol === "https:" && origin.origin === process.env.TRAINER_SHARED_ORIGIN) return new URL("/admin/garmin-return", origin).href;
  } catch {
    return null;
  }
  return null;
}

export function trainerGarminActivityAvailable() {
  const config = getGarminOAuthConfig("activity");
  if (!trainerWebReturn() || !config.clientId || !config.clientSecret) return false;
  try {
    const callback = new URL(config.redirectUri);
    return callback.protocol === "https:" && !callback.username && !callback.password && !callback.hash;
  } catch {
    return false;
  }
}

export async function startTrainerGarminActivity(uid) {
  if (!trainerGarminActivityAvailable()) throw new Error("Garmin web linking unavailable");
  return (await buildGarminAuthUrl({ uid, profile: "activity", trainerWeb: true })).authUrl;
}

async function buildGarminAuthUrl({ uid, requestedReturnUrl, profile = "health", trainerWeb = false }) {
  const oauthConfig = getGarminOAuthConfig(profile);
  const { clientId, redirectUri } = oauthConfig;

  if (!clientId || !redirectUri) {
    const error = new Error(oauthConfig.missingClientMessage);
    error.statusCode = 500;
    throw error;
  }

  const safeRedirectToApp = trainerWeb ? trainerWebReturn() : pickBestReturnUrl(
    requestedReturnUrl,
    defaultDeepLinkOk()
  );

  const state = base64url(crypto.randomBytes(24));
  const codeVerifier = randomString(64);
  const codeChallenge = base64url(sha256(codeVerifier));

  await putState(state, {
    uid,
    codeVerifier,
    linkEpoch: await garminConnections(admin.firestore()).linkEpoch(uid),
    credentialProfile: oauthConfig.profile,
    integrationKey: oauthConfig.integrationKey,
    redirectToApp: safeRedirectToApp,
    ...(trainerWeb ? { trainerWeb: true } : {}),
  });

  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    redirect_uri: redirectUri,
    state,
  });

  return {
    authUrl: `https://connect.garmin.com/oauth2Confirm?${params.toString()}`,
    credentialProfile: oauthConfig.profile,
    redirectUri,
    returnUrl: safeRedirectToApp,
  };
}

router.post("/disconnect", createRequireUser(token => admin.auth().verifyIdToken(token, true)), async (req, res) => {
  try {
    await garminConnections(admin.firestore()).disconnect(req.user.uid);
    return res.json({ ok: true });
  } catch {
    console.error("Garmin disconnect failed");
    return res.status(503).json({ error: "Could not disconnect Garmin. Try again." });
  }
});

router.post("/start-url", requireUser, async (req, res) => {
  try {
    const uid = String(req.user?.uid || "").trim();
    const requestedReturnUrl = String(req.body?.returnUrl || "").trim();
    const requestedProfile = String(req.body?.profile || "health").trim();
    if (!uid) return res.status(401).json({ error: "Unauthenticated user" });

    const safeProfile =
      requestedProfile === "activity"
        ? "activity"
        : requestedProfile === "training"
          ? "training"
        : requestedProfile === "health"
          ? "health"
          : "default";

    const result = await buildGarminAuthUrl({
      uid,
      requestedReturnUrl,
      profile: safeProfile,
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    console.error("Garmin start-url failed");
    return res
      .status(error?.statusCode || 500)
      .json({ error: error?.message || "Failed to start Garmin OAuth" });
  }
});

/**
 * Local-development fallback. Production app builds use POST /auth/garmin/start-url.
 */
router.get("/start", async (req, res) => {
  try {
    if (process.env.NODE_ENV === "production") {
      return res.status(410).send("Use POST /auth/garmin/start-url.");
    }

    const { uid, redirectToApp, returnUrl } = req.query;
    if (!uid) return res.status(400).send("Missing uid");

    const requestedReturnUrl =
      typeof redirectToApp === "string"
        ? redirectToApp
        : typeof returnUrl === "string"
        ? returnUrl
        : "";

    const { authUrl, redirectUri, returnUrl: safeRedirectToApp } =
      await buildGarminAuthUrl({
        uid: String(uid),
        requestedReturnUrl,
      });

    return res.redirect(authUrl);
  } catch (e) {
    console.error("Garmin start failed");
    return res.status(500).send("Failed to start Garmin OAuth");
  }
});

/**
 * GET /auth/garmin/callback?code=...&state=...
 */
router.get("/callback", async (req, res) => {
  let webReturn;
  try {
    const { code, state, error } = req.query;


    // If Garmin returns an oauth error before we can look up state,
    // use the configured fallback deep link.
    if (error && !state) {
      const failUrl = defaultDeepLinkFail();
      return res.redirect(
        withQuery(failUrl, {
          success: "0",
          reason: "oauth_error",
          error: String(error),
        })
      );
    }

    if (!state) {
      const failUrl = defaultDeepLinkFail();
      return res.redirect(
        withQuery(failUrl, {
          success: "0",
          reason: "missing_state",
        })
      );
    }

    const stateRecord = await getState(String(state));
    const stateData = stateRecord?.data || null;
    const stateRef = stateRecord?.ref || null;

    if (stateData?.trainerWeb) {
      webReturn = trainerWebReturn();
      if (!webReturn || webReturn !== stateData.redirectToApp) return res.status(400).send("Garmin web authorization expired.");
    }
    const returnResult = values => res.redirect(webReturn
      ? withQuery(webReturn, { garmin: values.success === "1" ? "linked" : "cancelled" })
      : withQuery(appReturnUrl, values));
    const appReturnUrl = pickBestReturnUrl(
      stateData?.redirectToApp,
      defaultDeepLinkFail()
    );

    if (error) {
      console.warn("Garmin authorization was not completed");
      if (stateRef) await deleteStateByRef(stateRef);
      return returnResult({
          success: "0",
          reason: "oauth_error",
          error: String(error),
        });
    }

    if (!code) {
      if (stateRef) await deleteStateByRef(stateRef);
      return returnResult({
          success: "0",
          reason: "missing_code",
        });
    }

    if (!stateData?.uid || !stateData?.codeVerifier) {
      if (stateRef) await deleteStateByRef(stateRef);
      return returnResult({
          success: "0",
          reason: "invalid_or_expired_state",
        });
    }

    const oauthConfig = getGarminOAuthConfig(
      stateData?.credentialProfile || "default"
    );
    const { clientId, clientSecret, redirectUri } = oauthConfig;

    if (!clientId || !clientSecret || !redirectUri) {
      console.error("Garmin callback misconfig:", {
        credentialProfile: oauthConfig.profile,
        hasClientId: !!clientId,
        hasClientSecret: !!clientSecret,
        hasRedirectUri: !!redirectUri,
      });
      if (stateRef) await deleteStateByRef(stateRef);
      return returnResult({
          success: "0",
          reason: "server_misconfig",
          profile: oauthConfig.profile,
        });
    }

    const tokenParams = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      client_secret: clientSecret,
      code: String(code),
      code_verifier: String(stateData.codeVerifier),
      redirect_uri: redirectUri,
    });

    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 10000);

    const tokenResp = await fetch(
      TOKEN_ENDPOINT,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: tokenParams.toString(),
        signal: controller.signal,
      }
    ).finally(() => clearTimeout(t));

    const tokenJson = await safeJson(tokenResp);

    console.log("Garmin token exchange:", {
      status: tokenResp.status,
      ok: tokenResp.ok,
      hasAccessToken: !!tokenJson?.access_token,
    });

    if (!tokenResp.ok || !tokenJson?.access_token) {
      console.error("Garmin token exchange failed", { status: tokenResp.status });
      if (stateRef) await deleteStateByRef(stateRef);
      return returnResult({
          success: "0",
          reason: "token_exchange_failed",
          status: String(tokenResp.status),
        });
    }

    // Try to fetch Garmin userId
    let garminUserId = null;
    try {
      const idCtrl = new AbortController();
      const idT = setTimeout(() => idCtrl.abort(), 10000);

      const idResp = await fetch(
        USER_ID_ENDPOINT,
        {
          headers: { Authorization: `Bearer ${tokenJson.access_token}` },
          signal: idCtrl.signal,
        }
      ).finally(() => clearTimeout(idT));

      const idJson = await safeJson(idResp);

      if (idResp.ok) {
        garminUserId = idJson?.userId || null;
      } else {
        console.warn("Garmin user id fetch failed", { status: idResp.status });
      }
    } catch {
      console.warn("Garmin user id request failed");
    }

    if (webReturn && !garminUserId) return returnResult({ success: "0" });

    const now = Date.now();
    const expiresInSec = Number(tokenJson.expires_in || 0);
    const expiresAtMs = now + Math.max(0, expiresInSec - 600) * 1000;

    await saveGarminIntegration(stateData.uid, {
      connected: true,
      reconnectRequired: false,
      connectionError: null,
      garminUserId,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token,
      scope: tokenJson.scope || null,
      tokenType: tokenJson.token_type || "bearer",
      expiresAtMs,
      refreshTokenExpiresIn: tokenJson.refresh_token_expires_in || null,
      refreshTokenExpiresAtMs: Number(tokenJson.refresh_token_expires_in) > 0
        ? now + Number(tokenJson.refresh_token_expires_in) * 1000 : null,
      credentialProfile: oauthConfig.profile,
      apiProduct: oauthConfig.profile,
      linkedAtMs: now,
      tokenEndpoint: TOKEN_ENDPOINT,
      userIdEndpointAttempted: USER_ID_ENDPOINT,
    }, stateData.integrationKey || oauthConfig.integrationKey, stateData.linkEpoch ?? 0);

    if (stateRef) await deleteStateByRef(stateRef);

    return returnResult({ success: "1" });
  } catch {
    console.error("Garmin callback failed");
    if (webReturn) return res.redirect(withQuery(webReturn, { garmin: "cancelled" }));
    return res.redirect(
      withQuery(defaultDeepLinkFail(), {
        success: "0",
        reason: "server_error",
      })
    );
  }
});

export default router;
