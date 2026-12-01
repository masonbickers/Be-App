import { isCompletedActivity, recordedWorkoutStart } from '../activities/recordedActuals.mjs';
import { mergeLinkedGarminStrengthActivities, normalizeTrainSessionActivities, normalizeGarminActivityDocument, readActivitySortMs } from '../activities/activityFeedModel.js';
import { mergeYouActivities } from './youProgressModel.js';

export function normalizeYouHistory(sources) {
  const completed = (sources.trainSessions || []).filter(row => isCompletedActivity(row.data, true));
  const train = normalizeTrainSessionActivities({ docs: completed.map(row => ({ id: row.id,
    data: () => ({ ...row.data, targetDistanceKm: null, targetDurationMin: null }) })) }).map((activity, i) => ({ ...activity,
    durationSeconds: activity.movingTimeMin * 60,
    effortRatingNumeric: completed[i].data.effortRatingNumeric ?? completed[i].data.rpe ?? completed[i].data.perceivedEffort ?? completed[i].data.effortRating,
    best_efforts: completed[i].data.best_efforts || completed[i].data.bestEfforts || [] }));
  const recorded = (sources.activities || []).map(row => ({ ...row.data, id: row.id, startDateMs: recordedWorkoutStart(row.data),
    provider: row.data.provider || row.data.source || 'recorded', source: 'activities', detailSource: 'activities' }));
  const strava = (sources.stravaActivities || []).map(row => ({ ...row.data, id: row.id, provider: 'strava', source: 'stravaActivities', detailSource: 'stravaActivities' }));
  const garmin = ['garminActivities', 'garmin_activities'].flatMap(source => (sources[source] || []).map((row, i) => ({
    ...normalizeGarminActivityDocument({ id: row.id, data: () => row.data }, i, source), id: row.id, detailSource: source,
  })));
  return mergeYouActivities(mergeLinkedGarminStrengthActivities([...train, ...recorded, ...strava], garmin))
    .sort((a, b) => readActivitySortMs(b) - readActivitySortMs(a));
}
