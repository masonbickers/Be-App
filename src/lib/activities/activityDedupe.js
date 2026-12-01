import { ModelDate as Date } from '../profile/modelDate.js';
import { isGarminLink, garminIdentity } from "./garminSessionLink.js";

function toMillis(value) {
  if (!value) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (value?.seconds != null) return Number(value.seconds) * 1000;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function activityProvider(activity = {}) {
  const source = String(activity.source || activity.provider || "").toLowerCase();
  if (source.includes("garmin")) return "garmin";
  if (source.includes("strava")) return "strava";
  return source || "activity";
}

export function activityExternalId(activity = {}) {
  return String(
    activity.activityId ||
      activity.upstreamId ||
      activity.stravaId ||
      activity.garminActivityId ||
      activity.id ||
      activity.rawGarminActivity?.activityId ||
      activity.raw?.activityId ||
      ""
  ).trim();
}

export function activityStartMs(activity = {}) {
  const raw = activity.rawGarminActivity || activity.raw || {};
  return toMillis(
    activity.activityStartTimeMs ||
      activity.startTimeMs ||
      activity.startDateMs ||
      activity.startTime ||
      activity.startDate ||
      activity.startedAt ||
      activity.startDateLocal ||
      activity.startDateGMT ||
      activity.beginTimestamp ||
      activity.beginTimestampGMT ||
      activity.summary?.startTimeInSeconds * 1000 ||
      activity.summary?.summaryStartTimeInSeconds * 1000 ||
      activity.activitySummary?.startTimeInSeconds * 1000 ||
      activity.activitySummary?.summaryStartTimeInSeconds * 1000 ||
      activity.summaryStartTimeInSeconds * 1000 ||
      activity.startTimeInSeconds * 1000 ||
      raw.activityStartTimeMs ||
      raw.startTimeMs ||
      raw.startDateMs ||
      raw.startTime ||
      raw.startDate ||
      raw.startedAt ||
      raw.startDateLocal ||
      raw.startDateGMT ||
      raw.beginTimestamp ||
      raw.beginTimestampGMT ||
      raw.summary?.startTimeInSeconds * 1000 ||
      raw.summary?.summaryStartTimeInSeconds * 1000 ||
      raw.activitySummary?.startTimeInSeconds * 1000 ||
      raw.activitySummary?.summaryStartTimeInSeconds * 1000 ||
      raw.summaryStartTimeInSeconds * 1000 ||
      raw.startTimeInSeconds * 1000
  );
}

export function activityDistanceMeters(activity = {}) {
  const raw = activity.rawGarminActivity || activity.raw || {};
  const direct =
    toNumber(activity.distanceMeters) ||
    toNumber(activity.distanceInMeters) ||
    toNumber(activity.distanceM) ||
    toNumber(activity.distance) ||
    toNumber(raw.distanceMeters) ||
    toNumber(raw.distanceInMeters) ||
    toNumber(raw.distance);
  if (direct > 0) return direct;

  const km = toNumber(activity.distanceKm);
  return km > 0 ? km * 1000 : 0;
}

export function activityDurationSeconds(activity = {}) {
  const raw = activity.rawGarminActivity || activity.raw || {};
  return (
    toNumber(activity.durationSeconds) ||
    toNumber(activity.durationInSeconds) ||
    toNumber(activity.durationSec) ||
    toNumber(activity.movingTimeSec) ||
    toNumber(activity.moving_time) ||
    toNumber(activity.movingTime) ||
    toNumber(activity.elapsedTime) ||
    toNumber(activity.elapsedDurationInSeconds) ||
    toNumber(activity.movingDurationInSeconds) ||
    toNumber(raw.durationSeconds) ||
    toNumber(raw.durationInSeconds) ||
    toNumber(raw.elapsedDurationInSeconds) ||
    toNumber(raw.movingDurationInSeconds)
  );
}

export function activityDedupeKey(activity = {}) {
  const provider = activityProvider(activity);
  const externalId = activityExternalId(activity);
  if (provider && externalId) return `${provider}:${externalId}`;

  const start = activityStartMs(activity);
  const distance = Math.round(activityDistanceMeters(activity) / 50) * 50;
  const duration = Math.round(activityDurationSeconds(activity) / 30) * 30;
  const type = String(activity.type || activity.activityType || activity.sport || "").toLowerCase();

  return [type, start ? Math.round(start / 60000) : "", distance || "", duration || ""]
    .filter(Boolean)
    .join(":");
}

export function likelySameActivity(a = {}, b = {}) {
  const aProvider = activityProvider(a);
  const bProvider = activityProvider(b);
  const aId = activityExternalId(a);
  const bId = activityExternalId(b);

  if (aProvider && bProvider && aProvider === bProvider && aId && bId) {
    return aId === bId;
  }

  const aStart = activityStartMs(a);
  const bStart = activityStartMs(b);
  if (!aStart || !bStart) return false;

  const aDuration = activityDurationSeconds(a);
  const bDuration = activityDurationSeconds(b);
  const aType = String(a.type || a.activityType || a.sport || "").toLowerCase();
  const bType = String(b.type || b.activityType || b.sport || "").toLowerCase();
  const aIsStrength = /strength|weight|gym/.test(aType);
  const bIsStrength = /strength|weight|gym/.test(bType);
  const aIsApp = aProvider === "app" || String(a.source || a.detailSource || "").toLowerCase() === "trainsessions";
  const bIsApp = bProvider === "app" || String(b.source || b.detailSource || "").toLowerCase() === "trainsessions";
  const aIsGarmin = aProvider.includes("garmin");
  const bIsGarmin = bProvider.includes("garmin");
  // Be/Garmin strength ownership is server-persisted. Similar timestamps must
  // not hide an ambiguous recording or discard Be lifting data in a feed.
  if (aIsStrength && bIsStrength && ((aIsApp && bIsGarmin) || (bIsApp && aIsGarmin))) {
    const be = aIsApp ? a : b, garmin = aIsGarmin ? a : b;
    return (isGarminLink(be.linkedActivity) && garminIdentity(be.linkedActivity) === activityExternalId(garmin))
      || String(garmin.linkedTrainSessionId || '') === String(be.detailId || be.id);
  }
  const startDiffMs = Math.abs(aStart - bStart);
  if (startDiffMs > 10 * 60 * 1000) return false;

  const aDistance = activityDistanceMeters(a);
  const bDistance = activityDistanceMeters(b);
  if (aDistance > 0 && bDistance > 0) {
    const distanceDiff = Math.abs(aDistance - bDistance);
    const tolerance = Math.max(200, Math.min(aDistance, bDistance) * 0.04);
    if (distanceDiff > tolerance) return false;
  }

  if (aDuration > 0 && bDuration > 0) {
    const durationDiff = Math.abs(aDuration - bDuration);
    const tolerance = Math.max(120, Math.min(aDuration, bDuration) * 0.08);
    if (durationDiff > tolerance) return false;
  }

  return aDistance > 0 || bDistance > 0 || aDuration > 0 || bDuration > 0;
}

function activityCompletenessScore(activity = {}) {
  return [
    activityStartMs(activity),
    activityDistanceMeters(activity),
    activityDurationSeconds(activity),
    activity.averageHeartRate || activity.averageHeartrate || activity.average_heartrate,
    activity.calories || activity.activeKilocalories,
    activity.summaryPolyline || activity.polyline,
    activity.routeCoordinates?.length,
  ].filter(Boolean).length;
}

function sourceRank(activity = {}) {
  if (activity.hiddenDuplicate === true) return 99;
  const source = String(activity.source || activity.provider || "").toLowerCase();
  if (source === "garmin_activities" || source === "garmin") return 0;
  if (source === "stravaactivities" || source === "strava") return 1;
  if (source === "garminactivities") return 2;
  return 5;
}

export function choosePreferredActivity(existing, incoming) {
  if (!existing) return incoming;
  const isBe = a => String(a.source || a.detailSource || '').toLowerCase() === 'trainsessions' || activityProvider(a) === 'app';
  const canonical = isBe(existing) ? existing : isBe(incoming) ? incoming : null;
  const other = canonical === existing ? incoming : existing;
  if (canonical && /strength|weight|gym/.test(String(canonical.type || canonical.activityType || '').toLowerCase())
    && activityProvider(other) === 'garmin'
    && ((isGarminLink(canonical.linkedActivity) && garminIdentity(canonical.linkedActivity) === activityExternalId(other))
      || String(other.linkedTrainSessionId || '') === String(canonical.detailId || canonical.id))) return canonical;

  const existingRank = sourceRank(existing);
  const incomingRank = sourceRank(incoming);
  if (incomingRank < existingRank) return incoming;
  if (incomingRank > existingRank) return existing;

  return activityCompletenessScore(incoming) > activityCompletenessScore(existing)
    ? incoming
    : existing;
}

// The index only narrows candidates; likelySameActivity remains the authority.
// Same-provider IDs can match at any date. Other matches must start within ten
// minutes, except overlapping Be/Garmin strength recordings.
export function createActivityIndex(activities = []) {
  const rows = (Array.isArray(activities) ? activities : []).filter(a => a && a.hiddenDuplicate !== true);
  const byId = new Map();
  const metadata = new Map();
  let longestStrengthMs = 0;
  const describe = activity => {
    const provider = activityProvider(activity);
    const id = activityExternalId(activity);
    const strength = /strength|weight|gym/.test(String(activity.type || activity.activityType || activity.sport || '').toLowerCase());
    const canContain = strength && (provider === 'app' || provider.includes('garmin') ||
      String(activity.source || activity.detailSource || '').toLowerCase() === 'trainsessions');
    return { id: id ? JSON.stringify([provider, id]) : '', start: activityStartMs(activity),
      durationMs: canContain ? Math.max(0, activityDurationSeconds(activity) * 1000) : 0, canContain };
  };
  const timed = [];
  rows.forEach((activity, index) => {
    const info = describe(activity);
    metadata.set(activity, info);
    if (info.id) {
      if (!byId.has(info.id)) byId.set(info.id, []);
      byId.get(info.id).push(index);
    }
    if (info.start && Number.isFinite(info.start)) timed.push({ index, start: info.start });
    longestStrengthMs = Math.max(longestStrengthMs, info.durationMs);
  });
  timed.sort((a, b) => a.start - b.start);

  function matchingIndices(activity) {
    const info = metadata.get(activity) || describe(activity);
    const candidates = new Set(byId.get(info.id) || []);
    if (info.start) {
      const from = info.start - Math.max(600000, info.canContain ? longestStrengthMs : 0);
      const until = info.start + Math.max(600000, info.durationMs);
      let low = 0, high = timed.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (timed[middle].start < from) low = middle + 1;
        else high = middle;
      }
      for (let i = low; i < timed.length && timed[i].start <= until; i++) candidates.add(timed[i].index);
    }
    return [...candidates].sort((a, b) => a - b).filter(index => likelySameActivity(rows[index], activity));
  }

  return {
    matches: activity => matchingIndices(activity).map(index => rows[index]),
    dedupe() {
      const result = [], representatives = [], slots = new Map();
      rows.forEach((activity, index) => {
        // A later, preferred record can replace an earlier representative. Pick
        // the first output slot, preserving the original non-transitive rules.
        let slot = Infinity;
        for (const candidate of matchingIndices(activity)) {
          if (slots.has(candidate)) slot = Math.min(slot, slots.get(candidate));
        }
        if (slot === Infinity) {
          slots.set(index, result.length);
          representatives.push(index);
          result.push(activity);
        } else if (choosePreferredActivity(result[slot], activity) === activity) {
          slots.delete(representatives[slot]);
          slots.set(index, slot);
          representatives[slot] = index;
          result[slot] = activity;
        }
      });
      return result;
    },
  };
}

export function dedupeActivities(activities = []) {
  return createActivityIndex(activities).dedupe();
}
