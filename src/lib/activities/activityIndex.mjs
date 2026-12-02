import { activityStartMs } from './activityDedupe.js';
import { normaliseHomeActivity } from '../home/homeActivities.js';

export const ACTIVITY_INDEX_VERSION = 1;
export const ACTIVITY_COLLECTIONS = ['trainSessions', 'activities', 'stravaActivities', 'garminActivities', 'garmin_activities'];
export function activityIndexFields(source, data) {
  if (!ACTIVITY_COLLECTIONS.includes(source)) return {};
  const ms = source === 'trainSessions' || source.startsWith('garmin')
    ? normaliseHomeActivity({ id: '', data }, source)?.startDateMs
    : activityStartMs(data) || activityStartMs({ startDate: data.when });
  return { activityIndexVersion: ACTIVITY_INDEX_VERSION,
    activityStartV1Ms: Number.isFinite(ms) && ms > 0 ? ms : null };
}
export function activityDocumentIdentity(path) {
  const parts = String(path || '').split('/');
  return parts.length === 4 && parts[0] === 'users' && ACTIVITY_COLLECTIONS.includes(parts[2])
    ? { uid: parts[1], source: parts[2], id: parts[3] } : null;
}
export function hasCurrentActivityIndex(source, data) {
  const expected = activityIndexFields(source, data);
  return data.activityIndexVersion === expected.activityIndexVersion && data.activityStartV1Ms === expected.activityStartV1Ms;
}
