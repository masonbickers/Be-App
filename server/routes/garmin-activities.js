import { garminConnections } from "../lib/garmin/connectionStore.js";
import express from "express";
import admin from "../admin.js";
import { requireUser } from "../utils/requireUser.js";

const router = express.Router();

const ACTIVITY_COLLECTIONS = ["garmin_activities", "garminActivities"];
const ACTIVITY_BASE =
  process.env.GARMIN_ACTIVITY_BASE ||
  process.env.GARMIN_APIS_BASE ||
  "https://apis.garmin.com/wellness-api/rest";
const TOKEN_ENDPOINT =
  process.env.GARMIN_TOKEN_ENDPOINT ||
  "https://diauth.garmin.com/di-oauth2-service/oauth/token";
const SYNC_COOLDOWN_MS = 75 * 1000;
const BACKFILL_TYPES = new Set(["activityDetails", "activities"]);

async function activityLink(uid) {
  return await garminConnections(admin.firestore()).read(uid, ["garminActivity","garmin"], {allowLegacy:false}) ?? {};
}

function getRefreshCredentials(integrationKey, garmin = {}) {
  const useActivity =
    integrationKey === "garminActivity" || garmin.credentialProfile === "activity";

  return useActivity
    ? {
        clientId: process.env.GARMIN_ACTIVITY_CLIENT_ID || process.env.GARMIN_CLIENT_ID,
        clientSecret:
          process.env.GARMIN_ACTIVITY_CLIENT_SECRET || process.env.GARMIN_CLIENT_SECRET,
        label: "GARMIN_ACTIVITY_CLIENT_ID/GARMIN_ACTIVITY_CLIENT_SECRET",
      }
    : {
        clientId: process.env.GARMIN_CLIENT_ID,
        clientSecret: process.env.GARMIN_CLIENT_SECRET,
        label: "GARMIN_CLIENT_ID/GARMIN_CLIENT_SECRET",
      };
}

async function saveGarminIntegration(uid, integrationKey, integration, expected) {
  if (!await garminConnections(admin.firestore()).write(uid, integrationKey, integration, expected)) throw Error("Garmin link changed");
}

export async function refreshAccessTokenIfNeeded(uid, integrationKey, garmin) {
  if (!garmin) return { ok: false, error: "No Garmin integration" };

  const accessToken = String(garmin.accessToken || "").trim();
  const refreshToken = String(garmin.refreshToken || "").trim();
  const expiresAtMs = Number(garmin.expiresAtMs || 0);

  if (!accessToken) return { ok: false, error: "Missing Garmin access token" };

  const now = Date.now();
  const isExpired = expiresAtMs && now > expiresAtMs;
  if (!isExpired) return { ok: true, accessToken, refreshed: false };

  if (!refreshToken) {
    return {
      ok: false,
      error: "Garmin access token expired and no refresh token is stored",
    };
  }

  const { clientId, clientSecret, label } = getRefreshCredentials(integrationKey, garmin);
  if (!clientId || !clientSecret) {
    return { ok: false, error: `Missing ${label}` };
  }

  const outcome = await garminConnections(admin.firestore()).withRefreshLease(uid, integrationKey, garmin, async () => {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }).toString();

    const resp = await fetch(TOKEN_ENDPOINT, {
      method: "POST",
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });

    const tokenJson = await resp.json().catch(() => ({}));
    if (!resp.ok || !tokenJson?.access_token) {
      return {
        ok: false,
        error: "Garmin token refresh failed",
        status: resp.status,
      };
    }

    const expiresInSec = Number(tokenJson.expires_in || 0);
    const updated = {
      ...garmin,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || refreshToken,
      tokenType: tokenJson.token_type || garmin.tokenType || "bearer",
      scope: tokenJson.scope || garmin.scope || null,
      expiresAtMs: now + Math.max(0, expiresInSec - 600) * 1000,
      refreshedAtMs: now,
      tokenEndpoint: TOKEN_ENDPOINT,
    };

    await saveGarminIntegration(uid, integrationKey, updated, garmin);
    return { ok: true, accessToken: updated.accessToken, refreshed: true };
  });
  return outcome ?? { ok: false, status: 503, error: "Garmin link is updating. Retry shortly." };
}

function dateDaysAgo(days) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - days);
  return d;
}

function endOfTodayUtc() {
  const d = new Date();
  d.setUTCHours(23, 59, 59, 999);
  return d;
}

function toUnixSeconds(date) {
  return Math.floor(date.getTime() / 1000);
}

function boundedBackfillWindow(body = {}) {
  const maxDays = Math.max(
    1,
    Math.min(90, Number(process.env.GARMIN_ACTIVITY_BACKFILL_MAX_DAYS || 90))
  );
  const requestedDays = Number(body.days || process.env.GARMIN_ACTIVITY_BACKFILL_DAYS || 7);
  const days = Math.max(1, Math.min(maxDays, Number.isFinite(requestedDays) ? requestedDays : 7));
  const start = body.from ? new Date(`${body.from}T00:00:00.000Z`) : dateDaysAgo(days);
  const end = body.to ? new Date(`${body.to}T23:59:59.999Z`) : endOfTodayUtc();

  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
    return { ok: false, error: "Invalid backfill date range" };
  }
  if (end.getTime() < start.getTime()) {
    return { ok: false, error: "Backfill end date must be after start date" };
  }

  const maxMs = maxDays * 24 * 60 * 60 * 1000;
  const boundedStart =
    end.getTime() - start.getTime() > maxMs ? new Date(end.getTime() - maxMs) : start;

  return {
    ok: true,
    start: boundedStart,
    end,
    startSec: toUnixSeconds(boundedStart),
    endSec: toUnixSeconds(end),
    days,
  };
}

function pickBackfillType(body = {}) {
  const requested = String(
    body.backfillType ||
      body.type ||
      process.env.GARMIN_BACKFILL_TYPE ||
      process.env.GARMIN_ACTIVITY_BACKFILL_TYPE ||
      "activityDetails"
  ).trim();

  return BACKFILL_TYPES.has(requested) ? requested : "activityDetails";
}

function responseMessage(body) {
  if (typeof body === "string") return body;
  if (body && typeof body === "object") {
    return String(body.errorMessage || body.message || body.error || "");
  }
  return "";
}

function isDuplicateBackfill(body) {
  return /duplicate backfill processed/i.test(responseMessage(body));
}

function endpointNotEnabledSummaryType(body) {
  const message = responseMessage(body);
  const match = message.match(/Endpoint not enabled for summary type:\s*([A-Z_]+)/i);
  return match?.[1] || null;
}

function provisioningErrorForSummaryType(summaryType, backfillType) {
  if (!summaryType) return null;

  if (summaryType === "ACTIVITY_DETAIL") {
    return {
      code: "GARMIN_ACTIVITY_DETAIL_BACKFILL_NOT_ENABLED",
      error:
        "Garmin app is not enabled for Activity Detail backfill (ACTIVITY_DETAIL). Activity API may appear enabled, but Garmin must also enable the Activity Detail backfill data feed for this app.",
      action:
        "Ask Garmin Developer Support to enable ACTIVITY_DETAIL backfill/activity detail delivery for this app.",
    };
  }

  if (summaryType === "CONNECT_ACTIVITY") {
    return {
      code: "GARMIN_CONNECT_ACTIVITY_BACKFILL_NOT_ENABLED",
      error:
        "Garmin app is not enabled for Activity Summary backfill (CONNECT_ACTIVITY). Activity API may appear enabled, but Garmin must also enable the Activity Summary backfill data feed for this app.",
      action:
        "Ask Garmin Developer Support to enable CONNECT_ACTIVITY backfill/activity summary delivery for this app, or configure GARMIN_BACKFILL_TYPE=activityDetails if Activity Detail backfill is enabled.",
    };
  }

  return {
    code: "GARMIN_BACKFILL_ENDPOINT_NOT_ENABLED",
    error: `Garmin app is not enabled for ${summaryType} backfill.`,
    action: `Ask Garmin Developer Support to enable ${summaryType} backfill for this app.`,
    backfillType,
  };
}

function buildBackfillRequest({ backfillType, startSec, endSec }) {
  const params = new URLSearchParams({
    summaryStartTimeInSeconds: String(startSec),
    summaryEndTimeInSeconds: String(endSec),
  });

  return {
    method: "GET",
    url: `${ACTIVITY_BASE}/backfill/${backfillType}?${params.toString()}`,
    body: null,
    params: {
      summaryStartTimeInSeconds: startSec,
      summaryEndTimeInSeconds: endSec,
    },
    backfillType,
  };
}

async function requestActivitiesBackfill({ accessToken, startSec, endSec, backfillType }) {
  const request = buildBackfillRequest({ backfillType, startSec, endSec });


  const resp = await fetch(request.url, {
    method: request.method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });

  const text = await resp.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = text || {};
  }


  return {
    ok: resp.status >= 200 && resp.status < 300,
    duplicate: resp.status === 409 && isDuplicateBackfill(body),
    pending: resp.status === 202,
    status: resp.status,
    retryAfter: resp.headers.get("retry-after") || null,
    endpointNotEnabledSummaryType: endpointNotEnabledSummaryType(body),
    request,
    body,
  };
}

async function getRecentSyncRequest(userRef) {
  const snap = await userRef
    .collection("garmin_sync_requests")
    .orderBy("requestedAtMs", "desc")
    .limit(1)
    .get();

  if (snap.empty) return null;
  return snap.docs[0].data() || null;
}

function rateLimitMessage(retryAfter) {
  const retryText = retryAfter ? ` Wait ${retryAfter} seconds and try again.` : " Wait a minute and try again.";
  return `Garmin rate limit reached.${retryText}`;
}

function toMillis(value) {
  if (!value) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (value?.seconds != null) return Number(value.seconds) * 1000;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

function activitySortMs(activity = {}) {
  return toMillis(
    activity.startTimeMs ||
      activity.startDateMs ||
      activity.startTime ||
      activity.startDate ||
      activity.startedAt ||
      activity.summaryStartTimeInSeconds * 1000 ||
      activity.startTimeInSeconds * 1000 ||
      activity.when
  );
}

async function loadStoredGarminActivities(uid, max = 100) {
  const db = admin.firestore();
  const items = [];
  const sources = [];

  for (const collectionName of ACTIVITY_COLLECTIONS) {
    try {
      const snap = await db
        .collection("users")
        .doc(uid)
        .collection(collectionName)
        .limit(max)
        .get();

      if (!snap.empty) sources.push(collectionName);
      snap.docs.forEach((docSnap) => {
        const data = docSnap.data() || {};
        items.push({
          id: docSnap.id,
          source: collectionName,
          ...data,
          sortMs: activitySortMs(data),
        });
      });
    } catch (e) {
      console.warn(`Garmin activities read failed for ${collectionName}:`, e?.message || e);
    }
  }

  return {
    sources,
    items: items
      .sort((a, b) => Number(b.sortMs || 0) - Number(a.sortMs || 0))
      .slice(0, max),
  };
}

router.get("/status", requireUser, async (req, res) => {
  try {
    const uid = String(req.user?.uid || "").trim();

    if (!uid) {
      return res.status(401).json({ ok: false, error: "Unauthenticated user" });
    }

    const {integration: garmin} = await activityLink(uid);

    return res.json({
      ok: true,
      connected: garmin?.connected === true,
      garminUserId: garmin?.garminUserId || null,
      credentialProfile: garmin?.credentialProfile || null,
    });
  } catch (e) {
    console.error("Garmin activities status error:");
    return res.status(500).json({
      ok: false,
      error: e?.message || "Failed to check Garmin status",
    });
  }
});

router.get("/", requireUser, async (req, res) => {
  try {
    const uid = String(req.user?.uid || "").trim();
    if (!uid) {
      return res.status(401).json({ ok: false, error: "Unauthenticated user" });
    }

    const max = Math.max(1, Math.min(200, Number(req.query.limit || 100)));
    const { sources, items } = await loadStoredGarminActivities(uid, max);

    return res.json({
      ok: true,
      count: items.length,
      sources,
      activities: items,
    });
  } catch (e) {
    console.error("Garmin activities list error:");
    return res.status(500).json({
      ok: false,
      error: e?.message || "Failed to load Garmin activities",
    });
  }
});

router.post("/sync", requireUser, async (req, res) => {
  try {
    const uid = String(req.user?.uid || "").trim();

    if (!uid) {
      return res.status(401).json({
        ok: false,
        error: "Unauthenticated user",
      });
    }

    const userRef = admin.firestore().collection("users").doc(uid);
    const { key: integrationKey, integration: garmin } =
      await activityLink(uid);

    if (garmin?.connected !== true) {
      return res.status(400).json({
        ok: false,
        error: "Garmin is not connected",
      });
    }

    const recentRequest = await getRecentSyncRequest(userRef);
    const recentRequestedAtMs = Number(recentRequest?.requestedAtMs || 0);
    const msSinceRecent = Date.now() - recentRequestedAtMs;
    if (recentRequestedAtMs && msSinceRecent >= 0 && msSinceRecent < SYNC_COOLDOWN_MS) {
      return res.status(429).json({
        ok: false,
        error: `Garmin sync was just requested. Wait ${Math.ceil(
          (SYNC_COOLDOWN_MS - msSinceRecent) / 1000
        )} seconds and try again.`,
        cooldownSeconds: Math.ceil((SYNC_COOLDOWN_MS - msSinceRecent) / 1000),
        lastStatus: recentRequest?.httpStatus || null,
      });
    }

    const tokenResult = await refreshAccessTokenIfNeeded(uid, integrationKey, garmin);
    if (!tokenResult.ok) {
      return res.status(tokenResult.status || 401).json({
        ok: false,
        error: tokenResult.error,
        details: tokenResult.details || null,
      });
    }

    const window = boundedBackfillWindow(req.body || {});
    if (!window.ok) {
      return res.status(400).json({
        ok: false,
        error: window.error,
      });
    }
    const backfillType = pickBackfillType(req.body || {});

    const backfillResult = await requestActivitiesBackfill({
      accessToken: tokenResult.accessToken,
      startSec: window.startSec,
      endSec: window.endSec,
      backfillType,
    });

    await userRef.collection("garmin_sync_requests").add({
      type: "manual_activity_sync",
      mode: "activity_backfill",
      requestedAt: admin.firestore.FieldValue.serverTimestamp(),
      requestedAtMs: Date.now(),
      status: backfillResult.duplicate
        ? "duplicate"
        : backfillResult.ok
        ? "requested"
        : "failed",
      httpStatus: backfillResult.status,
      retryAfter: backfillResult.retryAfter,
      garminRequest: backfillResult.request,
      garminResponse: backfillResult.body ?? null,
      garminUserId: garmin?.garminUserId || null,
      credentialProfile: garmin?.credentialProfile || null,
      integrationKey,
      backfillType,
      refreshedToken: !!tokenResult.refreshed,
      summaryStartTimeInSeconds: window.startSec,
      summaryEndTimeInSeconds: window.endSec,
      from: window.start.toISOString().slice(0, 10),
      to: window.end.toISOString().slice(0, 10),
    });

    if (backfillResult.duplicate) {
      return res.json({
        ok: true,
        duplicate: true,
        message:
          "Garmin already processed this backfill window. Wait for webhook delivery or choose a different date range.",
        garminUserId: garmin?.garminUserId || null,
        from: window.start.toISOString().slice(0, 10),
        to: window.end.toISOString().slice(0, 10),
        status: backfillResult.status,
        backfillType,
        garminRequest: backfillResult.request,
        details: backfillResult.body,
      });
    }

    if (!backfillResult.ok) {
      const isRateLimited = backfillResult.status === 429;
      const provisioningError = provisioningErrorForSummaryType(
        backfillResult.endpointNotEnabledSummaryType,
        backfillType
      );
      return res.status(backfillResult.status || 502).json({
        ok: false,
        error:
          provisioningError?.error ||
          (isRateLimited
            ? rateLimitMessage(backfillResult.retryAfter)
            : "Garmin activity backfill request failed"),
        code: provisioningError?.code || null,
        action: provisioningError?.action || null,
        status: backfillResult.status,
        retryAfter: backfillResult.retryAfter,
        backfillType,
        endpointNotEnabledSummaryType:
          backfillResult.endpointNotEnabledSummaryType || null,
        garminRequest: backfillResult.request,
        details: backfillResult.body,
      });
    }

    return res.json({
      ok: true,
      message:
        "Garmin activity backfill requested. Old activities will appear after Garmin sends them to the activity webhook.",
      garminUserId: garmin?.garminUserId || null,
      from: window.start.toISOString().slice(0, 10),
      to: window.end.toISOString().slice(0, 10),
      status: backfillResult.status,
      backfillType,
      garminRequest: backfillResult.request,
    });
  } catch (e) {
    console.error("Garmin manual sync error:");
    return res.status(500).json({
      ok: false,
      error: e?.message || "Failed to request Garmin sync",
    });
  }
});

export default router;
