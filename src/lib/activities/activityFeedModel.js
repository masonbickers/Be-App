import { recordedActuals, recordedWorkoutStart, analyticalMeasurements } from './recordedActuals.mjs';
import { ModelDate as Date } from '../profile/modelDate.js';
import { resolveGarminSessionMetrics } from "./garminSessionLink.js";
// Shared activity adapters used by You and Home.
const GARMIN_ACTIVITY_COLLECTION_PRIMARY = "garminActivities";

export function toMillis(value) {
  if (!value) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (value?.seconds != null) return Number(value.seconds) * 1000;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

export function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function readMovingMinutes(activity = {}) {
  const raw = activity.rawGarminActivity || activity.raw || {};
  const seconds =
    toNum(activity.durationSeconds, 0) ||
    toNum(activity.durationInSeconds, 0) ||
    toNum(activity.durationSec, 0) ||
    toNum(activity.movingTimeSec, 0) ||
    toNum(activity.moving_time, 0) ||
    toNum(activity.movingTime, 0) ||
    toNum(activity.elapsedTime, 0) ||
    toNum(activity.elapsedDurationInSeconds, 0) ||
    toNum(activity.movingDurationInSeconds, 0) ||
    toNum(raw.durationSeconds, 0) ||
    toNum(raw.durationInSeconds, 0) ||
    toNum(raw.durationSec, 0) ||
    toNum(raw.movingTimeSec, 0) ||
    toNum(raw.moving_time, 0) ||
    toNum(raw.movingTime, 0) ||
    toNum(raw.elapsedTime, 0) ||
    toNum(raw.elapsedDurationInSeconds, 0) ||
    toNum(raw.movingDurationInSeconds, 0);
  if (seconds > 0) return seconds / 60;

  return toNum(
    activity.movingTimeMin ??
      activity.movingTimeMinutes ??
      activity.durationMin ??
      activity.durationMinutes ??
      raw.movingTimeMin ??
      raw.movingTimeMinutes ??
      raw.durationMin ??
      raw.durationMinutes,
    0
  );
}

export function readActivitySortMs(activity) {
  return toMillis(
    readActualActivityTimeMs(activity) ||
      activity.createdAtMs ||
      activity.updatedAtMs ||
      activity.fetchedAtMs ||
      activity.when
  );
}

// Compatibility name: only persisted links may merge activity rows now.
export { mergePersistedGarminActivities as mergeLinkedGarminStrengthActivities } from "./garminSessionLink.js";

export function readActualActivityTimeMs(activity = {}) {
  const raw = activity.rawGarminActivity || {};
  return toMillis(
    activity.actualStartedAtMs ||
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

function inferSessionType(session = {}) {
  const text = [
    session?.source,
    session?.primaryActivity,
    session?.sessionType,
    session?.type,
    session?.title,
    session?.name,
    session?.linkedActivity?.type,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (/strength|weight|gym|upper|lower|squat|deadlift|press|row/.test(text)) {
    return "WeightTraining";
  }
  if (/run|easy|tempo|speed|interval|long run|race|marathon|hm/.test(text)) {
    return "Run";
  }
  if (/walk/.test(text)) return "Walk";
  if (/ride|cycle|bike/.test(text)) return "Ride";
  return session?.primaryActivity || session?.sessionType || session?.type || "Workout";
}

function firstDefinedValue(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== "");
}

function normalizeActivityValue(value) {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "object") {
    return (
      value.typeName ||
      value.typeKey ||
      value.displayName ||
      value.name ||
      value.activityType ||
      value.sport ||
      ""
    )
      .toString()
      .trim();
  }
  return String(value).trim();
}

function canonicalGarminActivityType(value) {
  const normalized = normalizeActivityValue(value)
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[\s\-_/]+/g, " ")
    .replace(/^\s+|\s+$/g, "")
    .toLowerCase();

  if (!normalized || normalized === "garmin" || normalized === "garmin activity") {
    return "Garmin activity";
  }

  if (/\b(treadmill\s*running|treadmill\s*run|treadmill)\b/.test(normalized)) return "Treadmill run";
  if (/\b(outdoor\s*running|street\s*running|run|running)\b/.test(normalized)) return "Run";
  if (/\b(cycling|biking|bike|road\s*biking|road\s*bike|ride|trainer)\b/.test(normalized)) return "Ride";
  if (/\b(walking|walk)\b/.test(normalized)) return "Walk";
  if (/\b(strength\s*training|strength)\b/.test(normalized)) return "Strength";
  if (/\bcardio\b/.test(normalized)) return "Cardio";

  return normalized
    .split(" ")
    .filter(Boolean)
    .map((chunk) => chunk.charAt(0).toUpperCase() + chunk.slice(1))
    .join(" ");
}

function normalizeGarminActivityType(payload = {}) {
  const raw = payload.rawGarminActivity || payload.raw || {};
  const rawCandidate = firstDefinedValue(
    raw.activityName,
    raw.activity_name,
    raw.activityType,
    raw.activityType?.typeName,
    raw.activityType?.typeKey,
    raw.sport,
    raw.sportType,
    raw.sportType?.typeName,
    raw.sportType?.typeKey,
    raw.type,
    raw.type?.typeName,
    raw.type?.typeKey,
    raw.summary?.activityType,
    raw.summary?.sportType,
    raw.summary?.type,
    raw.activitySummary?.activityType,
    raw.activitySummary?.sportType,
    raw.activitySummary?.type,
    raw.activity?.activityType,
    raw.activity?.sport,
    raw.activity?.type,
    raw.summary?.name,
    raw.summary?.activity_name
  );

  const explicitCandidate = firstDefinedValue(
    payload.type,
    payload.activityType,
    payload.sport,
    payload.sportType,
    payload.typeKey,
    payload.activityType?.typeName,
    payload.activityType?.typeKey,
    payload.activityType?.name,
    payload.sportType?.name,
    payload.sportType?.typeName,
    payload.sport?.name,
    payload.sport?.typeName,
    payload.primaryActivity,
    payload.primaryActivityType,
    payload.typeName,
    payload.activityTypeName,
    payload.sportName,
    payload.summary?.activityType,
    payload.summary?.sportType,
    payload.summary?.type,
    payload.activitySummary?.activityType,
    payload.activitySummary?.sportType,
    payload.activitySummary?.type,
    payload.activity?.activityType,
    payload.activity?.sport,
    payload.activity?.type,
    payload.activityName,
    payload.activity_name,
    payload.name,
    rawCandidate
  );

  const value = canonicalGarminActivityType(explicitCandidate);
  if (!value) return "Workout";

  return value;
}

export function normalizeTrainSessionActivity(session, index) {
  session = resolveGarminSessionMetrics(session);
  const linked = session?.linkedActivity || {};
  const live = session?.live || {};
  const strengthLog = session?.strengthLog || {};
  const strengthEntries = Array.isArray(strengthLog.entries) ? strengthLog.entries : [];
  const strengthSummary = strengthEntries.reduce((summary, entry) => {
    if (entry?.isLoggable === false || entry?.performed?.notDone) return summary;
    const performed = entry?.performed || {};
    const metrics = performed.metrics || {};
    const setLogs = Array.isArray(performed.setLogs) ? performed.setLogs : [];
    const completedRows = setLogs.filter((row) => row?.completed || row?.done);
    const loggedRows = completedRows.length ? completedRows : setLogs.filter((row) =>
      row?.loadKg != null || row?.weightKg != null || row?.reps != null
    );
    const completedSets = Number(metrics.completedSetCount ?? performed.completedSets);
    const trackedSets = Number(metrics.trackedSetCount ?? performed.sets);
    const sets = completedSets > 0 ? completedSets : trackedSets > 0 ? trackedSets : loggedRows.length;
    const loggedVolumeKg = loggedRows.reduce((total, row) => {
      const load = Number(row?.loadKg ?? row?.weightKg);
      const reps = Number(row?.reps);
      return total + (Number.isFinite(load) && load > 0 && Number.isFinite(reps) && reps > 0 ? load * reps : 0);
    }, 0);
    const volumeKg = Number(metrics.volumeKg) > 0 ? Number(metrics.volumeKg) : loggedVolumeKg;
    return {
      sets: summary.sets + sets,
      volumeKg: summary.volumeKg + (Number.isFinite(volumeKg) && volumeKg > 0 ? volumeKg : 0),
    };
  }, { sets: 0, volumeKg: 0 });
  const startMs = recordedWorkoutStart(session);
  const actual = recordedActuals(session);
  const distanceKm = actual.distanceKm ?? 0;
  const durationSec = actual.durationSeconds ?? 0;

  return {
    id: session?.id || `train-session-${index}`,
    clientDraftId: session?.clientDraftId || null,
    planId:session?.planId,linkedPlanId:session?.linkedPlanId,
    weekIndex:session?.weekIndex,dayIndex:session?.dayIndex,sessionIndex:session?.sessionIndex,
    notes:session?.notes || '',

    linkedSessionKey: session?.linkedSessionId || session?.sessionKey || null,
    linkedTrainSessionId: session?.id || null,
    syncStatus: session?.syncStatus || null,
    linkedActivity: session?.linkedActivity || null,
    garminLink: session?.garminLink || null,
    provider: "app",
    source: "trainSessions",
    detailSource: "trainSessions",
    type: inferSessionType(session),
    name: session?.title || session?.name || session?.sessionTitle || "Training session",
    startDateMs: startMs,
    importedAtMs: toMillis(session?.createdAt),
    createdAtMs: toMillis(session?.createdAt),
    hasRecordedDistance: actual.distanceKm !== null,
    hasRecordedDuration: actual.durationSeconds !== null,
    distanceKm: distanceKm > 0 ? distanceKm : 0,
    movingTimeMin: durationSec > 0 ? durationSec / 60 : 0,
    averageHeartRate:
      session?.averageHeartRate ||
      session?.averageHeartrate ||
      session?.avgHeartRate ||
      linked?.averageHeartrate,
    calories: session?.calories ?? null,
    description: session?.notes || session?.description || "",
    photoUrls: Array.isArray(session?.photoUrls)
      ? session.photoUrls
      : Array.isArray(session?.photos)
      ? session.photos
      : session?.imageUrl
      ? [session.imageUrl]
      : [],
    deviceName: linked?.deviceName || session?.deviceName || "",
    location: session?.location || "",
    routeCoordinates: Array.isArray(live?.coords) ? live.coords : [],
    strengthSummary,
  };
}

export function normalizeGarminActivityDocument(docSnap, index, source = GARMIN_ACTIVITY_COLLECTION_PRIMARY) {
  const payload = docSnap.data() || {};
  const startDateMs = toMillis(
    payload.startDateMs ||
      payload.startTimeMs ||
      payload.startTime ||
      payload.startDate ||
      payload.startedAt ||
      payload.when
  );
  const distanceMeters = toNum(
    payload.distanceMeters ||
      payload.distanceInMeters ||
      payload.distance ||
      payload.distanceInMeter ||
      payload.distanceM ||
      payload.summary?.distanceInMeters ||
      payload.summary?.distance ||
      payload.rawGarminActivity?.distanceMeters ||
      payload.rawGarminActivity?.distanceInMeters ||
      payload.raw?.distanceMeters ||
      payload.raw?.distance ||
      payload.summary?.distanceMeters ||
      payload.raw?.distanceMeters ||
      0,
    0
  );
  const durationSeconds = toNum(
    payload.durationSeconds ||
      payload.durationInSeconds ||
      payload.elapsedDurationInSeconds ||
      payload.movingDurationInSeconds ||
      payload.durationSec ||
      payload.duration ||
      payload.elapsedTime ||
      payload.summary?.durationInSeconds ||
      payload.raw?.durationSeconds ||
      payload.raw?.durationInSeconds ||
      payload.raw?.elapsedDurationInSeconds ||
      payload.raw?.movingDurationInSeconds ||
      0,
    0
  );
  const avgHeartRate = toNum(
    payload.averageHeartRate ||
      payload.averageHeartRateInBeatsPerMinute ||
      payload.average_heartrate ||
      payload.average_heart_rate ||
      payload.avg_heartrate ||
      payload.rawGarminActivity?.averageHeartRateInBeatsPerMinute ||
      payload.rawGarminActivity?.averageHeartRate ||
      payload.rawGarminActivity?.average_heart_rate ||
      payload.raw?.averageHeartRateInBeatsPerMinute ||
      payload.raw?.average_heart_rate ||
      payload.raw?.averageHeartRate,
    0
  );
  const maxHeartRate = toNum(
    payload.maxHeartRate ||
      payload.maxHeartRateInBeatsPerMinute ||
      payload.max_heartrate ||
      payload.max_heart_rate ||
      payload.rawGarminActivity?.max_heart_rate ||
      payload.rawGarminActivity?.maxHeartRateInBeatsPerMinute ||
      payload.rawGarminActivity?.maxHeartRate,
    0
  );
  const avgCadence = toNum(
    payload.averageCadence ||
      payload.averageRunCadenceInStepsPerMinute ||
      payload.average_cadence ||
      payload.avg_cadence ||
      payload.rawGarminActivity?.averageRunCadenceInStepsPerMinute ||
      payload.rawGarminActivity?.averageCadence ||
      payload.rawGarminActivity?.average_cadence ||
      payload.raw?.averageRunCadenceInStepsPerMinute ||
      payload.raw?.average_cadence ||
      payload.raw?.averageCadence,
    0
  );
  const elevationGainMeters = toNum(
    payload.elevationGainInMeters ||
      payload.totalElevationGain ||
      payload.total_elevation_gain ||
      payload.elevationGain ||
      payload.rawGarminActivity?.elevationGainInMeters ||
      payload.rawGarminActivity?.totalElevationGainInMeters ||
      payload.rawGarminActivity?.total_elevation_gain ||
      payload.raw?.elevationGainInMeters ||
      payload.raw?.totalElevationGainInMeters ||
      payload.raw?.total_elevation_gain ||
      0,
    0
  );
  const averageSpeedMetersPerSecond = toNum(
    payload.averageSpeedMetersPerSecond ||
      payload.averageSpeedInMetersPerSecond ||
      payload.averageSpeed ||
      payload.average_speed ||
      payload.avgSpeed ||
      payload.rawGarminActivity?.averageSpeedInMetersPerSecond ||
      payload.raw?.averageSpeedInMetersPerSecond ||
      payload.raw?.average_speed ||
      payload.raw?.averageSpeed ||
      payload.raw?.avg_speed,
    0
  );
  const averagePaceSecPerKm = toNum(
    payload.averagePaceSecPerKm ||
      (toNum(payload.averagePaceInMinutesPerKilometer, null) != null
        ? toNum(payload.averagePaceInMinutesPerKilometer, 0) * 60
        : null) ||
      (toNum(payload.average_pace, null) != null ? toNum(payload.average_pace, 0) : null) ||
      (toNum(payload.pace, null) != null ? toNum(payload.pace, 0) * 60 : null) ||
      (Number(payload.average_speed) > 0 ? 1000 / Number(payload.average_speed) : null) ||
      (Number(payload.raw?.average_speed) > 0 ? 1000 / Number(payload.raw.average_speed) : null) ||
      (toNum(payload.rawGarminActivity?.averagePaceSecPerKm, null) != null ? payload.rawGarminActivity?.averagePaceSecPerKm : null) ||
      (toNum(payload.rawGarminActivity?.averagePaceInMinutesPerKilometer, null) != null
        ? toNum(payload.rawGarminActivity?.averagePaceInMinutesPerKilometer, 0) * 60
        : null) ||
      (toNum(payload.rawGarminActivity?.average_pace, null) != null
        ? toNum(payload.rawGarminActivity?.average_pace, 0)
        : null) ||
      (toNum(payload.rawGarminActivity?.averagePace, null) != null
        ? toNum(payload.rawGarminActivity?.averagePace, 0) * 60
        : null) ||
      (durationSeconds && distanceMeters ? durationSeconds / (distanceMeters / 1000) : 0) ||
      payload.raw?.averagePaceSecPerKm ||
      (toNum(payload.raw?.averagePaceInMinutesPerKilometer, null) != null
        ? toNum(payload.raw?.averagePaceInMinutesPerKilometer, 0) * 60
        : null) ||
      (toNum(payload.raw?.average_pace, null) != null ? toNum(payload.raw?.average_pace, 0) : null) ||
      (toNum(payload.raw?.pace, null) != null ? toNum(payload.raw?.pace, 0) * 60 : null) ||
      (Number(payload.raw?.average_speed) > 0 ? 1000 / Number(payload.raw.average_speed) : null) ||
      (durationSeconds && distanceMeters ? durationSeconds / (distanceMeters / 1000) : 0),
    0
  );
  const calories = toNum(
    payload.calories ||
      payload.calorie ||
      payload.activeKilocalories ||
      payload.kilocalories ||
      payload.kilocalorie ||
      payload.kcal ||
      payload.rawGarminActivity?.calories ||
      payload.rawGarminActivity?.activeKilocalories ||
      payload.rawGarminActivity?.kilocalories ||
      payload.rawGarminActivity?.kcal ||
      payload.raw?.calories ||
      payload.raw?.activeKilocalories ||
      payload.raw?.kilocalories ||
      payload.raw?.kcal,
    0
  );

  const activityType = normalizeGarminActivityType(payload);

  const sourceLabel = payload.source || source;
  const raw = payload.rawGarminActivity || payload.raw || {};

  return {
    id: docSnap.id,
    source: sourceLabel,
    detailSource: sourceLabel,
    provider: "garmin",
    activityId: payload.activityId || payload.activitySummaryId || payload.summaryId || docSnap.id,
    type: activityType,
    name: payload.name || payload.activityName || activityType,
    startDateMs,
    startTimeMs: startDateMs,
    hasRecordedDistance: analyticalMeasurements(payload).distanceKm !== null,
    hasRecordedDuration: analyticalMeasurements(payload).seconds !== null,
    durationSeconds: analyticalMeasurements(payload).seconds ?? 0,
    distanceMeters,
    distanceKm: analyticalMeasurements(payload).distanceKm ?? 0,
    averageHeartRate: avgHeartRate,
    averageHeartRateInBeatsPerMinute: avgHeartRate,
    maxHeartRate,
    maxHeartRateInBeatsPerMinute: maxHeartRate,
    averageCadence: avgCadence,
    elevationGainMeters,
    averageSpeedMetersPerSecond,
    averagePaceSecPerKm,
    calories,
    sourceLabel: "garminActivities",
    createdAtMs: toMillis(payload.createdAtMs || payload.createdAt || payload.updatedAt || Date.now()),
    startedAt: payload.startedAt || raw.startedAt || payload.startTime || payload.startDate || null,
    rawGarminActivity: payload.rawGarminActivity || payload.raw || raw,
    hiddenDuplicate: false,
    ...(payload.garminUserId ? { garminUserId: payload.garminUserId } : {}),
    ...(payload.docId ? { docId: payload.docId } : {}),
    index,
    ...(payload || {}),
  };
}

export function normalizeTrainSessionActivities(snap) {
  return snap.docs.map((d, index) =>
    normalizeTrainSessionActivity({ id: d.id, ...(d.data() || {}) }, index)
  );
}
