import { ModelDate as Date } from '../profile/modelDate.js';
import { recordedSessionStartMs } from './garminSessionLink.js';
const measured = (...values) => values.filter(v => v !== null && v !== undefined && v !== '')
  .map(Number).find(v => Number.isFinite(v) && v >= 0) ?? null;
const scaled = (value, factor) => measured(value) == null ? null : Number(value) * factor;
const epoch = value => {
  if (!value) return 0;
  const ms = typeof value?.toMillis === 'function' ? value.toMillis() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : 0;
};
// Executed measurements only. Retained prescriptions must never fill actuals.
export function recordedActuals(row = {}) {
  const live = row.live || {}, linked = row.linkedActivity || {};
  return {
    distanceKm: row.hasRecordedDistance===false?null:measured(row.actualDistanceKm, live.distanceKm, row.distanceKm, scaled(row.distanceMeters, .001),
      linked.distanceKm, scaled(linked.distanceMeters, .001)),
    durationSeconds: row.hasRecordedDuration===false?null:measured(row.durationSeconds, row.durationSec, row.actualDurationSec, live.durationSec,
      live.movingDurationSec, row.strengthLog?.durationSec, scaled(row.actualDurationMin, 60),
      linked.durationSeconds, scaled(linked.movingTimeMin, 60)),
  };
}
export function recordedWorkoutStart(row = {}) {
  for (const value of [row.actualStartedAtMs, row.activityStartTimeMs, row.startDateMs, row.startTimeMs,
    row.live?.startedAt, row.startedAt, row.startDate, row.linkedActivity?.startDateLocal, row.linkedActivity?.startDate]) {
    const ms = epoch(value); if (ms) return ms;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(row.date || '')) {
    const clock = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(row.startTime || '') ? row.startTime : '00:00:00';
    return epoch(`${row.date}T${clock}`);
  }
  return recordedSessionStartMs(row) || epoch(row.date) || epoch(row.completedAt);
}

export function isCompletedActivity(row = {}, requireMarker = false) {
  if (row.hiddenDuplicate || row.deleted || row.deletedAt) return false;
  const status = String(row.status || '').trim().toLowerCase();
  return status ? ['completed', 'complete', 'done'].includes(status) : !requireMarker || !!(row.completedAt || row.endedAt);
}

export function analyticalMeasurements(row={}) {
 const raw=row.rawGarminActivity || row.raw || {},actual=recordedActuals(row),summary=raw.summary || raw.activitySummary || {};
 return {
  distanceKm:row.hasRecordedDistance===false?null:measured(actual.distanceKm,scaled(row.distanceInMeters,.001),scaled(row.distance,.001),scaled(raw.distanceMeters,.001),scaled(raw.distance,.001),scaled(row.distanceM,.001),scaled(raw.distanceInMeters,.001),scaled(summary.distanceInMeters,.001)),
  seconds:row.hasRecordedDuration===false?null:measured(actual.durationSeconds,row.moving_time,row.movingTimeSec,row.elapsed_time,row.durationInSeconds,scaled(row.movingTimeMin,60),scaled(row.durationMin,60),row.elapsedTime,row.elapsedDurationInSeconds,row.movingDurationInSeconds,row.movingTime,raw.durationSeconds,raw.durationInSeconds,raw.elapsedDurationInSeconds,raw.movingDurationInSeconds,summary.durationInSeconds,summary.durationSeconds),
 };
}
