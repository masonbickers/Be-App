import { localWorkoutRows } from '../train/localWorkoutRows.mjs';
import { isCompletedActivity, recordedActuals, recordedWorkoutStart } from '../activities/recordedActuals.mjs';
import { ModelDate as Date } from '../profile/modelDate.js';
import { resolveGarminSessionMetrics } from "../activities/garminSessionLink.js";
import { activityDistanceMeters, activityDurationSeconds, activityStartMs, dedupeActivities } from "../activities/activityDedupe.js";
import { mergeLinkedGarminStrengthActivities, normalizeGarminActivityDocument, normalizeTrainSessionActivity, readActualActivityTimeMs } from "../activities/activityFeedModel.js";

export const HOME_ACTIVITY_SOURCES = ["trainSessions", "activities", "stravaActivities", "garminActivities", "garmin_activities"];
const positive = (...values) => values.map(Number).find(value => Number.isFinite(value) && value > 0) ?? null;

export function localActivityDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function homeWeekDates(now = new Date()) {
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday);
    date.setDate(date.getDate() + index);
    return date;
  });
}

export function normaliseHomeActivity(record, source, index = 0) {
  const payload = source === "trainSessions" ? resolveGarminSessionMetrics(record.data || {}) : record.data || {};
  if (!isCompletedActivity(payload, source === "trainSessions")) return null;
  const isTrain = source === "trainSessions";
  const isApp = isTrain || source === "activities";
  const raw = payload.rawGarminActivity || payload.raw || {};
  const linked = payload.linkedActivity || {};
  const normal = isApp
    ? normalizeTrainSessionActivity({ ...payload, id: record.id }, index)
    : normalizeGarminActivityDocument({ id: record.id, data: () => payload }, index, source);
  // Home totals are recorded work: never use target values or import timestamps.
  const manualDate = typeof payload.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(payload.date) ? payload.date : null;
  const manualClock = typeof payload.startTime === "string" && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(payload.startTime) ? payload.startTime : null;
  const actual = recordedActuals(payload);
  const startMs = isApp ? recordedWorkoutStart(payload) : readActualActivityTimeMs(payload) || activityStartMs(payload);
  const durationSeconds = isApp ? actual.durationSeconds
    : positive(activityDurationSeconds(payload), normal.durationSeconds, raw.summary?.durationInSeconds, payload.summary?.durationInSeconds);
  const distanceKm = isApp ? actual.distanceKm
    : positive(activityDistanceMeters(payload) / 1000, payload.summary?.distanceInMeters / 1000, raw.summary?.distanceInMeters / 1000, normal.distanceKm);
  let type = String(normal.type || "Activity");
  if (/^(garmin activity|workout|activity|other|generic)$/i.test(type)) {
    const rawType = raw.activityType?.typeKey || raw.activityType?.typeName || raw.activityType || raw.sport || payload.sport;
    if (typeof rawType === "string") type = rawType.replace(/_/g, " ");
  }
  type = /strength|weight|gym/i.test(type) ? "Strength" : /run|treadmill/i.test(type) ? "Run" : /cycling|ride|bike/i.test(type) ? "Ride" : /walk/i.test(type) ? "Walk" : type;
  const suppliedName = String(normal.name || "");
  const name = /^(garmin activity|activity|workout|training session)$/i.test(suppliedName) || !suppliedName ? type : suppliedName;
  return {
    id: record.id, source, detailSource: source, provider: isApp ? "app" : source === "stravaActivities" ? "strava" : "garmin",
    clientDraftId: payload.clientDraftId || null,
    syncStatus: payload.syncStatus || null,
    activityId: normal.activityId || record.id,
    linkedActivity: isApp ? linked : undefined,
    linkedTrainSessionId: payload.linkedTrainSessionId || null,
    startDateMs: startMs || null, hasRecordedTime: !(isApp && manualDate && !manualClock), type, name,
    durationSeconds, movingTimeMin: durationSeconds == null ? null : durationSeconds / 60,
    distanceKm, distanceMeters: distanceKm == null ? null : distanceKm * 1000,
    averageHeartRate: normal.averageHeartRate || null,
  };
}

function mergeHomeActivities(sources) {
  let train = [...(sources.trainSessions?.rows || []), ...(sources.activities?.rows || []), ...(sources.stravaActivities?.rows || [])];
  let garmin = dedupeActivities([...(sources.garminActivities?.rows || []), ...(sources.garmin_activities?.rows || [])]);
  const linkedIds = new Set();
  train = train.map(row => {
    const linked = row.linkedActivity || {};
    const id = String(linked.activityId || linked.id || linked.upstreamId || "");
    const match = id && garmin.find(activity => String(activity.activityId) === id || String(activity.id) === id);
    if (!match) return row;
    linkedIds.add(match.id);
    return { ...row, durationSeconds: row.durationSeconds ?? match.durationSeconds,
      movingTimeMin: row.movingTimeMin ?? match.movingTimeMin,
      distanceKm: row.distanceKm ?? match.distanceKm, distanceMeters: row.distanceMeters ?? match.distanceMeters };
  });
  garmin = garmin.filter(row => !linkedIds.has(row.id));
  return dedupeActivities(mergeLinkedGarminStrengthActivities(train, garmin));
}

// Each source can fail independently. Cached rows retain their original timestamps.
export async function loadHomeActivities({ readSource, previousSources = {}, now = new Date() }) {
  const results = await Promise.allSettled(HOME_ACTIVITY_SOURCES.map(source => Promise.resolve().then(() => readSource(source))));
  const week = homeWeekDates(now);
  const end = new Date(week[6]); end.setDate(end.getDate() + 1);
  const sources = {};
  const failedSources = [];
  let missingDates = 0;
  results.forEach((result, index) => {
    const source = HOME_ACTIVITY_SOURCES[index];
    if (result.status === "rejected") {
      failedSources.push(source);
      sources[source] = previousSources[source] || { rows: [], loadedAt: null };
      missingDates += sources[source].missingDates || 0;
      return;
    }
    let missing = 0;
    const rows = result.value.map((record, i) => normaliseHomeActivity(record, source, i)).filter(row => {
      if (!row) return false;
      if (!row.startDateMs) { missing += 1; return false; }
      return row.startDateMs >= week[0].getTime() && row.startDateMs < end.getTime() && row.startDateMs <= now.getTime();
    });
    missingDates += missing;
    sources[source] = { rows, loadedAt: now.getTime(), missingDates: missing };
  });
  const cached = failedSources.some(source => sources[source].loadedAt);
  const status = failedSources.length === HOME_ACTIVITY_SOURCES.length
    ? cached ? "stale" : "error"
    : failedSources.length || missingDates ? "partial" : "ready";
  return { sources, status, failedSources, missingDates, loadedAt: now.getTime() };
}

export function homeActivityRoute(activity) {
  return { pathname: "/history/[id]", params: { id: String(activity.id), source: activity.detailSource || activity.source } };
}

export function formatActivityMinutes(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1 && seconds > 0) return "<1 min";
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ""}` : `${minutes} min`;
}

export function buildHomeActivitySummary(feed, now = new Date()) {
  const today = localActivityDate(now);
  const days = homeWeekDates(now).map(date => ({
    key: localActivityDate(date), isoDate: localActivityDate(date),
    day: date.toLocaleDateString("en-GB", { weekday: "short" }), date: String(date.getDate()),
    isToday: localActivityDate(date) === today, activities: [],
  }));
  const dayMap = new Map(days.map(day => [day.key, day]));
  const rows = mergeHomeActivities(feed?.sources || {}).filter(row => {
    const day = dayMap.get(localActivityDate(row.startDateMs));
    return Boolean(row.startDateMs && day && row.startDateMs <= now.getTime());
  }).sort((a, b) => b.startDateMs - a.startDateMs);
  let timeSeconds = 0; let knownTimeCount = 0; let runKm = 0; let runCount = 0; let knownRunCount = 0;
  rows.forEach(row => {
    const seconds = row.durationSeconds ?? (row.movingTimeMin == null ? null : Number(row.movingTimeMin) * 60);
    if (seconds != null) { timeSeconds += seconds; knownTimeCount += 1; }
    if (row.type === "Run") {
      runCount += 1;
      if (row.distanceKm != null) { runKm += row.distanceKm; knownRunCount += 1; }
    }
    const meta = [row.hasRecordedTime === false ? null : new Date(row.startDateMs).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }), seconds == null ? null : formatActivityMinutes(seconds), row.distanceKm == null ? null : `${Number(row.distanceKm.toFixed(1))} km`].filter(Boolean).join(" · ");
    dayMap.get(localActivityDate(row.startDateMs)).activities.push({ ...row, meta, action: { route: homeActivityRoute(row) } });
  });
  const unknownMetrics = knownTimeCount < rows.length || knownRunCount < runCount;
  return {
    status: feed?.status || "loading", days, count: rows.length,
    timeSeconds: knownTimeCount ? timeSeconds : rows.length ? null : 0,
    runKm: knownRunCount ? runKm : null,
    incomplete: unknownMetrics || ["partial", "stale"].includes(feed?.status),
    latestToday: dayMap.get(today)?.activities[0] || null,
  };
}

export function overlayLocalHomeActivities(feed, items) {
  const sources = {...feed?.sources};
  for (const source of ['trainSessions', 'activities']) {
    const existing = sources[source] || {rows:[],loadedAt:null};
    const local = localWorkoutRows(items, existing.rows, source)
      .map(row => normaliseHomeActivity({id:row.id,data:row},source)).filter(Boolean);
    sources[source] = {...existing,rows:[...local,...existing.rows]};
  }
  return {...feed,sources};
}
