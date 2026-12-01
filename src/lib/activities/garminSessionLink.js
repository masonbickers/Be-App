import { ModelDate as Date } from '../profile/modelDate.js';
// Shared, side-effect-free matching and metric contract for stored Garmin links.
export const GARMIN_MATCH_VERSION = 2;
export const GARMIN_COLLECTIONS = ['garminActivities', 'garmin_activities'];
const positive = (...values) => values.map(Number).find(n => Number.isFinite(n) && n > 0) ?? null;
const measured = (...values) => values.filter(v => v !== null && v !== undefined && v !== '').map(Number).find(n => Number.isFinite(n) && n >= 0) ?? null;

export function epochMs(value) {
  if (value?.toMillis) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (value?.seconds) return value.seconds * 1000;
  if (typeof value === 'number') return Number.isFinite(value) && value > 1e11 ? value : 0;
  // Bare dates/local clocks are not reliable absolute workout times.
  if (typeof value !== 'string' || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(value)) return 0;
  return Date.parse(value) || 0;
}

export function recordedStartMs(row = {}) {
  const raw = row.rawGarminActivity || row.raw || {};
  return [row.actualStartedAtMs, row.activityStartTimeMs, row.startTimeMs, row.startDateMs,
    row.startedAt, row.startDate, row.startTime, row.live?.startedAt,
    raw.startTimeMs, raw.startDate, raw.startTime].map(epochMs).find(Boolean)
    || positive(row.startTimeInSeconds, row.summary?.startTimeInSeconds, raw.startTimeInSeconds,
      raw.summary?.startTimeInSeconds) * 1000 || 0;
}

export function recordedSessionStartMs(row = {}) {
  // Be's generic startDate/startTime can describe a plan or form default.
  const recorded = [row.actualStartedAtMs, row.activityStartTimeMs, row.live?.startedAt, row.startedAt]
    .map(epochMs).find(Boolean);
  if (recorded) return recorded;

  // Older Be completions sometimes kept only the end/save timestamp. A measured
  // duration makes that timestamp useful without treating a planned date as a
  // workout time.
  const ended = [row.actualEndedAtMs, row.completedAt].map(epochMs).find(Boolean);
  const durationSeconds = recordedMetrics(row).durationSeconds;
  return ended && durationSeconds > 0 ? ended - durationSeconds * 1000 : 0;
}

export function strengthRecordingContainsSession(sessionStartMs, sessionDurationSeconds, recordingStartMs, recordingDurationSeconds) {
  const sessionStart = Number(sessionStartMs);
  const sessionDuration = Number(sessionDurationSeconds);
  const recordingStart = Number(recordingStartMs);
  const recordingDuration = Number(recordingDurationSeconds);
  if (![sessionStart, sessionDuration, recordingStart, recordingDuration].every(Number.isFinite)) return false;
  if (sessionStart <= 0 || recordingStart <= 0 || sessionDuration < 20 * 60 || recordingDuration < sessionDuration) return false;
  if (recordingDuration > sessionDuration * 4) return false;

  const sessionEnd = sessionStart + sessionDuration * 1000;
  const recordingEnd = recordingStart + recordingDuration * 1000;
  const overlapMs = Math.max(0, Math.min(sessionEnd, recordingEnd) - Math.max(sessionStart, recordingStart));
  return overlapMs >= sessionDuration * 1000 * 0.9;
}

export function recordedMetrics(row = {}) {
  const raw = row.rawGarminActivity || row.raw || {};
  const summary = row.summary || raw.summary || {};
  return {
    durationSeconds: positive(row.durationSeconds, row.durationInSeconds, row.durationSec,
      row.moving_time, row.live?.movingDurationSec, row.live?.durationSec,
      row.strengthLog?.durationSec, Number(row.actualDurationMin) * 60,
      Number(row.movingTimeMin) * 60, raw.durationInSeconds, summary.durationInSeconds),
    distanceKm: measured(row.actualDistanceKm, row.distanceKm,
      row.distanceMeters != null ? Number(row.distanceMeters) / 1000 : null,
      row.distanceInMeters != null ? Number(row.distanceInMeters) / 1000 : null,
      row.live?.distanceKm, raw.distanceInMeters != null ? Number(raw.distanceInMeters) / 1000 : null,
      summary.distanceInMeters != null ? Number(summary.distanceInMeters) / 1000 : null),
    averageHeartRate: positive(row.averageHeartRate, row.averageHeartrate, row.average_heartrate,
      row.avgHeartRate, row.avgHr, row.workout?.avgHeartRate, row.averageHeartRateInBeatsPerMinute, raw.averageHeartRateInBeatsPerMinute,
      summary.averageHeartRateInBeatsPerMinute),
    maxHeartRate: positive(row.maxHeartRate, row.maxHeartrate, row.max_heartrate, row.maxHr,
      row.maxHeartRateInBeatsPerMinute, raw.maxHeartRateInBeatsPerMinute, summary.maxHeartRateInBeatsPerMinute),
    calories: measured(row.calories, row.activeKilocalories, raw.activeKilocalories, summary.activeKilocalories),
  };
}

export function garminIdentity(row = {}) {
  return String(row.activityId || row.rawGarminActivity?.activityId || row.upstreamId || row.id || row.sourceDocId || '');
}
export function isGarminLink(link) {
  return !!link && (GARMIN_COLLECTIONS.includes(link.source || link.collection) || /garmin/i.test(link.provider || ''));
}
export function sessionSport(row = {}) {
  const raw = row.rawGarminActivity || row.raw || {};
  const value = row.activityType || row.primaryActivity || row.sessionType || row.type || row.workout?.sport || raw.activityType;
  const sport = String(typeof value === 'object' ? value?.typeKey || value?.typeName || '' : value || '').trim().toLowerCase().replace(/[_ -]/g, '');
  if (['run','running','treadmillrunning','trailrunning','treadmill'].includes(sport)) return 'run';
  if (['strength','strengthtraining','weighttraining','gym','weights'].includes(sport)) return 'strength';
  if (['ride','cycling','biking','indoorcycling','roadbiking','mountainbiking','bike'].includes(sport)) return 'ride';
  if (['walk','walking','hiking'].includes(sport)) return 'walk';
  if (['swim','swimming','lapswimming','openwaterswimming'].includes(sport)) return 'swim';
  return null;
}
export function isCompletedSession(row) {
  return !row.deleted && !row.deletedAt && (row.status === 'completed' || (!row.status && !!row.completedAt));
}
// No name/sourceId/activityId inference: only an explicitly labelled workout ID.
// These optional raw fields are retained by the importer; round-trip availability
// must still be verified against a real Garmin recording.
export function garminWorkoutReferences(row = {}) {
  const raw = row.rawGarminActivity || row.raw || {};
  const values = [row.workoutId, raw.workoutId, raw.summary?.workoutId, raw.workout?.workoutId]
    .filter(v => (typeof v === 'string' && v.trim()) || (typeof v === 'number' && Number.isSafeInteger(v) && v > 0))
    .map(v => String(v).trim());
  return [...new Set(values)];
}
export function garminWorkoutReference(row = {}) {
  const values = garminWorkoutReferences(row);
  return values.length === 1 ? values[0] : null;
}
export function completedSessionMatchMethod(session, activity) {
  if (!isCompletedSession(session) || session.linkedActivity || activity.linkedTrainSessionId || activity.linkedSessionKey || activity.linkStatus === 'ignored') return null;
  if (session.rejectedGarminActivityIds?.includes(garminIdentity(activity))) return null;
  const sport = sessionSport(session);
  if (!sport || sport !== sessionSport(activity)) return null;
  if (garminWorkoutReferences(activity).length > 1) return null;
  const reference = garminWorkoutReference(activity);
  const exported = session.garminSync?.workoutId;
  const start = recordedSessionStartMs(session), other = recordedStartMs(activity);
  // A reused template ID cannot tie a new recording to an old completion.
  if (reference && exported != null && reference === String(exported) && start && other && Math.abs(start - other) <= 18 * 3600000) return 'garmin_workout_reference';
  // An explicit, different workout ID contradicts a time-only guess.
  if (reference && exported != null && reference !== String(exported)) return null;
  return matchesCompletedSession(session, activity) ? 'time_match' : null;
}
export function garminSessionState(row = {}) {
  if (isGarminLink(row.linkedActivity) || row.linkStatus === 'linked') return 'Linked to Garmin';
  if (row.linkStatus === 'needs_linking' || row.garminRecordingState === 'needs_linking' || (row.sessionLinkPending && !row.linkedTrainSessionId)) return 'Garmin recording needs linking';
  if (['failed', 'uncertain'].includes(row.garminSync?.status) || row.garminRecordingState === 'issue') return 'Garmin sync issue';
  if (!row.garminSync?.workoutId || row.garminSync?.status !== 'sent') return null;
  return isCompletedSession(row) ? 'Waiting for Garmin' : 'Sent to Garmin';
}
export function matchesCompletedSession(session, activity) {
  if (!isCompletedSession(session) || session.linkedActivity || activity.linkedTrainSessionId || activity.linkedSessionKey || activity.linkStatus === 'ignored') return false;
  if (session.rejectedGarminActivityIds?.includes(garminIdentity(activity))) return false;
  const sport = sessionSport(session);
  if (!sport || sport !== sessionSport(activity)) return false;
  const start = recordedSessionStartMs(session), other = recordedStartMs(activity);
  const a = recordedMetrics(session), b = recordedMetrics(activity);
  if (!start || !other || !a.durationSeconds || !b.durationSeconds) return false;
  const containedStrength = sport === 'strength'
    && strengthRecordingContainsSession(start, a.durationSeconds, other, b.durationSeconds);
  if (Math.abs(start - other) > 600000 && !containedStrength) return false;
  if (!containedStrength && Math.abs(a.durationSeconds - b.durationSeconds) > Math.max(300, Math.min(a.durationSeconds, b.durationSeconds) * 0.2)) return false;
  if (sport !== 'strength' && a.distanceKm != null && b.distanceKm != null && Math.abs(a.distanceKm - b.distanceKm) > Math.max(0.5, Math.min(a.distanceKm, b.distanceKm) * 0.15)) return false;
  return true;
}

export function resolveGarminSessionMetrics(session = {}) {
  if (!isGarminLink(session.linkedActivity)) return session;
  const original = recordedMetrics(session), watch = recordedMetrics(session.linkedActivity);
  const duration = watch.durationSeconds ?? original.durationSeconds;
  const distance = watch.distanceKm ?? original.distanceKm;
  const hr = watch.averageHeartRate ?? original.averageHeartRate;
  const maxHr = watch.maxHeartRate ?? original.maxHeartRate;
  const calories = watch.calories ?? original.calories;
  return { ...session,
    ...(duration != null ? { durationSeconds: duration, durationSec: duration, actualDurationMin: duration / 60, movingTimeMin: duration / 60, moving_time: duration } : {}),
    ...(distance != null ? { actualDistanceKm: distance, distanceKm: distance, distanceMeters: distance * 1000 } : {}),
    ...(hr != null ? { averageHeartRate: hr, averageHeartrate: hr, average_heartrate: hr, avgHr: hr } : {}),
    ...(maxHr != null ? { maxHeartRate: maxHr, maxHeartrate: maxHr, max_heartrate: maxHr } : {}),
    ...(calories != null ? { calories } : {}),
    averagePaceSecPerKm: duration && distance > 0 ? duration / distance : null,
    paceSecondsPerKm: duration && distance > 0 ? duration / distance : null,
    speedKmh: duration && distance != null ? distance * 3600 / duration : null,
    averageSpeedMetersPerSecond: duration && distance != null ? distance * 1000 / duration : null,
  };
}

export function buildGarminLink(activity) {
  const m = recordedMetrics(activity), start = recordedStartMs(activity);
  return { provider: 'Garmin', source: activity.source, sourceDocId: activity.id,
    reference: activity.id, id: activity.id, activityId: garminIdentity(activity),
    type: activity.activityType || activity.type || sessionSport(activity) || 'Workout',
    ...m, movingTimeMin: m.durationSeconds == null ? null : m.durationSeconds / 60,
    averageHeartrate: m.averageHeartRate,
    workoutId: garminWorkoutReference(activity),
    startTimeMs: start || null,
    endTimeMs: start && m.durationSeconds ? start + m.durationSeconds * 1000 : null,
    maxHeartrate: m.maxHeartRate,
    rawWebhookDocId: activity.rawWebhookDocId || null,
    startDate: start ? new Date(start).toISOString() : null,
    deviceName: activity.deviceName || activity.rawGarminActivity?.deviceName || null,
  };
}

export function recordingTimeFields(activity = {}, { now = Date.now(), timezone = Intl.DateTimeFormat().resolvedOptions().timeZone } = {}) {
  const start = recordedSessionStartMs(activity);
  return { recordingTimezone: timezone || null, recordingUtcOffsetMinutes: -new Date(start || now).getTimezoneOffset(),
    ...(start ? { actualStartedAtMs: start, actualEndedAtMs: epochMs(activity.actualEndedAtMs) || now } : {}) };
}

// Persisted relationships only. Similar looking workouts are never hidden here.
export function mergePersistedGarminActivities(sessions = [], activities = []) {
  const identities = new Set(sessions.filter(s => isGarminLink(s.linkedActivity)).map(s => garminIdentity(s.linkedActivity)));
  const ids = new Set(sessions.map(s => String(s.id)));
  return [...sessions.map(resolveGarminSessionMetrics), ...activities.filter(a =>
    !identities.has(garminIdentity(a)) && !ids.has(String(a.linkedTrainSessionId || '')))];
}
