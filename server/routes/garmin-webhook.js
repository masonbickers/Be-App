import { saveDelivery, holdDisputed } from '../lib/garmin/delivery.js';
import { garminConnections } from "../lib/garmin/connectionStore.js";
import { createHealthWebhookHandler } from "../lib/garmin/healthWebhook.js";
import { createSleepWebhookHandler } from "../lib/garmin/sleepWebhook.js";
import express from "express";
import admin from "../admin.js";
// Fixed path: removing the /garmin/ subfolder to match your explorer
// This goes up two levels to leave 'routes' and 'server', then into 'src'
import { stripUndefinedDeep } from "../utils/firestoreSafe.js";
import {
  activityDedupeKey,
  likelySameActivity,
} from "../../src/lib/activities/activityDedupe.js";
const router = express.Router();

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const getServerTimestamp = () => admin.firestore.FieldValue.serverTimestamp();

function normaliseIncomingBody(reqBody) {
  const raw = reqBody || {};
  if (raw && typeof raw === "object" && raw.body && typeof raw.body === "object") return raw.body;
  if (raw && typeof raw === "object" && raw.payload && typeof raw.payload === "object") return raw.payload;
  return raw;
}

function extractDailiesArray(payload) {
  if (!payload) return [];
  if (Array.isArray(payload.dailies)) return payload.dailies;
  if (Array.isArray(payload.dailySummaries)) return payload.dailySummaries;
  if (payload.calendarDate) return [payload]; 
  return [];
}

function extractActivitiesArray(payload) {
  if (!payload) return [];
  if (Array.isArray(payload.activities)) return payload.activities;
  if (Array.isArray(payload.activityDetails)) return payload.activityDetails;
  if (Array.isArray(payload.activitySummaries)) return payload.activitySummaries;
  if (Array.isArray(payload.activityFiles)) return payload.activityFiles;
  if (payload.activityId || payload.summaryId || payload.activitySummaryId) return [payload];
  return [];
}

function pickGarminUserId(payload, item) {
  return item?.userId ?? payload?.userId ?? null;
}

// Do not persist authentication material in user-visible provider snapshots.
function cleanProvider(value) {
  if (Array.isArray(value)) return value.map(cleanProvider);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/token|secret|authorization|credential|password/i.test(key))
    .map(([key, entry]) => [key, cleanProvider(entry)]));
}

// Garmin can deliver summaries for several users in one request. Never route
// the entire body using the identity on the first summary.
async function dispatch(payload, rawWebhookDocId, activities) {
  const items = activities ? extractActivitiesArray(payload) : extractDailiesArray(payload);
  const groups = new Map();
  for (const item of items) {
    const id = pickGarminUserId(payload, item);
    if (!item || !id || !['string','number'].includes(typeof id) ||
        (payload.userId != null && String(id) !== String(payload.userId))) {
      throw Error('Missing or inconsistent Garmin identity');
    }
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  const results = [];
  let unresolved = false;
  for (const [userId, records] of groups) {
    const route = activities ? mapToUserActivities : mapToUserHealth;
    const outcome = await route({rawWebhookDocId, allowUserWrite: !isTestPayload(payload),
      payload: {userId, calendarDate:payload.calendarDate, [activities ? 'activities' : 'dailies']: records}});
    if (!outcome.uid && !isTestPayload(payload)) {
      for (const item of records) {
        const row = activities ? item : {...item,calendarDate:pickCalendarDate(payload,item)};
        if (await holdDisputed(admin.firestore(),userId,activities ? 'activities' : 'dailies',row))
          results.push({mapped:false,outcome:'held'});
        else unresolved = true;
      }
      continue;
    }
    results.push(...outcome.results);
  }
  // Finish independent owners, but keep the unresolved delivery retryable.
  if (unresolved) throw Error('Garmin owner unavailable');
  return results;
}

function pickCalendarDate(payload, item) {
  const raw = item?.calendarDate || payload?.calendarDate || null;
  if (!raw) return null;
  return typeof raw === "string" && raw.includes("T") ? raw.split("T")[0] : raw;
}

function isTestPayload(payload) {
  return payload?.test === true || payload?.type === "test";
}

async function findUidByGarminUserId(garminUserId) {
  return garminConnections(admin.firestore()).findOwner(garminUserId, ["garminActivity","garmin"]);
}

function pickUsefulHeaders(req) {
  const keep = ["content-type", "user-agent", "garmin-client-id"];
  const out = {};
  for (const k of keep) if (req.headers[k]) out[k] = req.headers[k];
  return out;
}

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== "");
}

function toFiniteNumber(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normaliseActivityType(value) {
  if (!value) return "Garmin activity";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    return (
      value.typeKey ||
      value.typeName ||
      value.name ||
      value.displayName ||
      "Garmin activity"
    );
  }
  return String(value);
}

function toIsoStartTime(item) {
  const seconds = toFiniteNumber(
    firstDefined(
      item?.startTimeInSeconds,
      item?.summaryStartTimeInSeconds,
      item?.summary?.startTimeInSeconds,
      item?.summary?.summaryStartTimeInSeconds,
      item?.activitySummary?.startTimeInSeconds,
      item?.activitySummary?.summaryStartTimeInSeconds,
      item?.startTimestampGMT
    )
  );

  if (seconds !== null) return new Date(seconds * 1000).toISOString();

  return (
    item?.startTime ||
    item?.startDate ||
    item?.startDateLocal ||
    item?.startDateGMT ||
    item?.beginTimestamp ||
    item?.beginTimestampGMT ||
    item?.summary?.startTime ||
    item?.summary?.startDate ||
    item?.summary?.startDateLocal ||
    item?.summary?.startDateGMT ||
    item?.activitySummary?.startTime ||
    item?.activitySummary?.startDate ||
    item?.activitySummary?.startDateLocal ||
    item?.activitySummary?.startDateGMT ||
    null
  );
}

function calculatePaceSecPerKm({ item, distanceMeters, durationSeconds }) {
  const explicitSeconds = toFiniteNumber(item?.averagePaceSecPerKm);
  if (explicitSeconds !== null) return explicitSeconds;

  const minutesPerKm = toFiniteNumber(firstDefined(item?.averagePaceInMinutesPerKilometer, item?.summary?.averagePaceInMinutesPerKilometer));
  if (minutesPerKm !== null) return minutesPerKm * 60;

  if (distanceMeters > 0 && durationSeconds > 0) {
    return durationSeconds / (distanceMeters / 1000);
  }

  return null;
}

function activityDocId(activityId, index) {
  const base = activityId || `activity_${Date.now()}_${index}`;
  return String(base).replace(/[\/#?\[\]]/g, "_").slice(0, 140);
}

function mapGarminActivity(item, { garminUserId, rawWebhookDocId, index }) {
  const activityId = String(
    firstDefined(item?.activityId, item?.summaryId, item?.activitySummaryId, item?.id, "")
  ).trim();

  if (!activityId || activityId.length > 140 || activityDocId(activityId, index) !== activityId ||
      activityId === '.' || activityId === '..') throw Error('Missing or unsafe Garmin activity ID');
  const activityType = normaliseActivityType(
    firstDefined(item?.activityType, item?.sport, item?.sportType, item?.type, item?.summary?.activityType)
  );

  const distanceMeters =
    toFiniteNumber(
      firstDefined(
        item?.distanceMeters,
        item?.distanceInMeters,
        item?.distance,
        item?.summary?.distanceInMeters
      )
    ) || null;

  const durationSeconds =
    toFiniteNumber(
      firstDefined(
        item?.durationSeconds,
        item?.durationInSeconds,
        item?.elapsedDurationInSeconds,
        item?.movingDurationInSeconds,
        item?.summary?.durationInSeconds
      )
    ) || null;

  const averagePaceSecPerKm = calculatePaceSecPerKm({
    item,
    distanceMeters,
    durationSeconds,
  });

  const mapped = {
    source: "garmin",
    activityId: activityId || activityDocId(null, index),
    type: activityType,
    name: firstDefined(item?.activityName, item?.name, item?.summary?.activityName, activityType, "Garmin activity"),
    startTime: toIsoStartTime(item),
    distanceMeters,
    durationSeconds,
    averagePaceSecPerKm,
    averageHeartRate: toFiniteNumber(
      firstDefined(
        item?.averageHeartRate,
        item?.averageHeartRateInBeatsPerMinute,
        item?.avgHr,
        item?.summary?.averageHeartRateInBeatsPerMinute
      )
    ),
    calories: toFiniteNumber(
      firstDefined(
        item?.calories,
        item?.activeKilocalories,
        item?.kilocalories,
        item?.summary?.activeKilocalories
      )
    ),
    createdAtMs: Date.now(),
    garminUserId,
    rawWebhookDocId,
    rawGarminActivity: stripUndefinedDeep({...item,userId:garminUserId}),
    updatedAt: getServerTimestamp(),
  };
  mapped.activityDedupeKey = activityDedupeKey(mapped);

  return {
    docId: activityDocId(mapped.activityId, index),
    data: stripUndefinedDeep(mapped),
  };
}

async function loadRecentStravaActivities(uid) {
  try {
    const snap = await admin
      .firestore()
      .collection("users")
      .doc(uid)
      .collection("stravaActivities")
      .limit(250)
      .get();

    return snap.docs.map((docSnap) => ({
      docId: docSnap.id,
      id: docSnap.id,
      source: "strava",
      ...(docSnap.data() || {}),
    }));
  } catch (e) {
    console.warn("Strava activities read failed for Garmin dedupe:", e?.message || e);
    return [];
  }
}

/* -------------------------------------------------------------------------- */
/* Main Mapping Logic                                                         */
/* -------------------------------------------------------------------------- */

async function mapToUserHealth({ payload, rawWebhookDocId, allowUserWrite }) {
  const items = extractDailiesArray(payload);
  
  let garminUserId = null;
  for (const item of items) {
    garminUserId = pickGarminUserId(payload, item);
    if (garminUserId) break;
  }

  const uid = garminUserId ? await findUidByGarminUserId(garminUserId) : null;
  const results = [];

  if (!uid || !allowUserWrite) {
    return { uid, garminUserId, results: [{ mapped: false, reason: "no_uid_match_or_test" }] };
  }

  const db = admin.firestore();

  for (const item of items) {
    const calendarDate = pickCalendarDate(payload, item);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(calendarDate)) throw Error('Invalid health date');

    const docId = `garmin_dailies_${calendarDate}`; 
    const userHealthRef = admin.firestore()
      .collection("users")
      .doc(uid)
      .collection("garmin_health")
      .doc(docId);

    const cleanPayload = stripUndefinedDeep({...item,userId:garminUserId,calendarDate});

    const outcome = await saveDelivery(db, uid, userHealthRef, {
      kind: "dailies",
      date: calendarDate,
      updatedAt: getServerTimestamp(),
      garminUserId,
      rawWebhookDocId,
      data: cleanPayload 
    });

    results.push({ calendarDate, mapped: outcome !== "held", outcome });
  }
  return { uid, garminUserId, results };
}

async function mapToUserActivities({ payload, rawWebhookDocId, allowUserWrite }) {
  const items = extractActivitiesArray(payload);

  let garminUserId = null;
  for (const item of items) {
    garminUserId = pickGarminUserId(payload, item);
    if (garminUserId) break;
  }

  const uid = garminUserId ? await findUidByGarminUserId(garminUserId) : null;
  const results = [];

  if (!uid || !allowUserWrite) {
    return {
      uid,
      garminUserId,
      results: [{ mapped: false, reason: "no_uid_match_or_test", count: items.length }],
    };
  }

  if (!items.length) {
    return {
      uid,
      garminUserId,
      results: [{ mapped: false, reason: "no_activities_in_payload" }],
    };
  }

  const db = admin.firestore();

  const stravaActivities = await loadRecentStravaActivities(uid);

  for (const [index, item] of items.entries()) {
    const { docId, data } = mapGarminActivity(item, {
      garminUserId,
      rawWebhookDocId,
      index,
    });
    const duplicateStrava = stravaActivities.find((candidate) =>
      likelySameActivity(data, candidate)
    );

    const activityRef = admin
      .firestore()
      .collection("users")
      .doc(uid)
      .collection("garmin_activities")
      .doc(docId);

    const outcome = await saveDelivery(db, uid, activityRef,
      {
        ...data,
        hiddenDuplicate: false,
        duplicateOf: duplicateStrava
          ? {
              provider: "strava",
              source: "stravaActivities",
              id: duplicateStrava.id || null,
              activityId: duplicateStrava.activityId || duplicateStrava.id || null,
            }
          : null,
      },
      tx => {
        if (!duplicateStrava?.id) return;
        const stravaRef = db
          .collection("users")
          .doc(uid)
          .collection("stravaActivities")
          .doc(String(duplicateStrava.docId || duplicateStrava.id));
        tx.set(
          stravaRef,
          {
            hiddenDuplicate: true,
            duplicateOf: {
              provider: "garmin",
              source: "garmin_activities",
              id: docId,
              activityId: data.activityId,
            },
            duplicateCheckedAt: getServerTimestamp(),
          },
          { merge: true }
        );
      }
    );

    results.push({
      activityId: data.activityId,
      docId,
      mapped: outcome !== "held", outcome,
      duplicateStravaId: duplicateStrava?.id || null,
    });
  }
  return { uid, garminUserId, results };
}

async function handleActivitiesWebhook(req, res) {
  try {
    const payload = cleanProvider(normaliseIncomingBody(req.body));

    const rawRef = await admin.firestore().collection("garmin_webhooks").add({
      receivedAt: getServerTimestamp(),
      kind: "activities",
      payload: {summaryCount:extractActivitiesArray(payload).length},
      headers: pickUsefulHeaders(req),
      test: isTestPayload(payload),
    });

    const results = await dispatch(payload, rawRef.id, true);
    await rawRef.update({processed:true, results});
    res.status(200).json({ok:true});
  } catch (e) {
    res.status(503).json({ok:false,error:"activity_delivery_failed"});
    await admin.firestore().collection("garmin_errors").add({
      error: "garmin_delivery_failed",
      at: getServerTimestamp(),
      context: "webhook_activities",
    }).catch(() => {});
  }
}

/* -------------------------------------------------------------------------- */
/* Webhook Endpoint                                                           */
/* -------------------------------------------------------------------------- */

function saveHealthSummary(uid, id, data) {
  const db = admin.firestore();
  const ref = db.collection("users").doc(uid).collection("garmin_health").doc(id);
  return saveDelivery(db, uid, ref, {...data, data:cleanProvider(data.data)});
}

router.post("/sleeps", createSleepWebhookHandler({
  findUser: async (garminUserId) => {
    return garminConnections(admin.firestore()).findOwner(garminUserId, ["garmin"]);
  },
  hold: (kind,item) => holdDisputed(admin.firestore(), item.userId, kind, cleanProvider(item)),
  save: saveHealthSummary,
  timestamp: getServerTimestamp,
}));

for (const kind of ["hrv", "stressDetails"]) {
router.post(`/${kind}`, createHealthWebhookHandler(kind, {
  findUser: async (garminUserId) => {
    return garminConnections(admin.firestore()).findOwner(garminUserId, ["garmin"]);
  },
  hold: (kind,item) => holdDisputed(admin.firestore(), item.userId, kind, cleanProvider(item)),
  save: saveHealthSummary,
  timestamp: getServerTimestamp,
}));
}

router.post("/dailies", async (req, res) => {
  try {
    const payload = cleanProvider(normaliseIncomingBody(req.body));

    const rawRef = await admin.firestore().collection("garmin_webhooks").add({
      receivedAt: getServerTimestamp(),
      // Store summaries individually; history envelopes can exceed Firestore's 1 MiB limit.
      payload: { summaryCount: extractDailiesArray(payload).length },
      headers: pickUsefulHeaders(req),
      test: isTestPayload(payload)
    });

    const results = await dispatch(payload, rawRef.id, false);
    await rawRef.update({processed:true, results});

    res.status(200).json({ ok: true });
  } catch (e) {
    console.error("Garmin webhook processing failed");
    res.status(503).json({ ok: false, error: "health_delivery_failed" });
    await admin.firestore().collection("garmin_errors").add({
      error: "garmin_delivery_failed",
      at: getServerTimestamp(),
      context: "webhook_dailies"
    }).catch((logError) => console.error("Webhook error logging failed"));
  }
});

router.post("/activities", handleActivitiesWebhook);
router.post("/activity-details", handleActivitiesWebhook);
router.post("/activityDetails", handleActivitiesWebhook);

export default router;
