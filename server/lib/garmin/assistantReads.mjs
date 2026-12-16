import { garminConnections } from './connectionStore.js';
import { recordedMetrics, recordedStartMs, garminIdentity, GARMIN_COLLECTIONS } from '../../../src/lib/activities/garminSessionLink.js';
import { summariseHealthDoc } from '../../../src/lib/garmin/healthMetrics.mjs';
import { FitnessError } from '../fitness/access.js';

const unit = {
  sleep: 'minutes', deep: 'minutes', light: 'minutes', rem: 'minutes', awake: 'minutes',
  sleepScore: 'score', bodyBattery: 'score', stress: 'score', charged: 'points', drained: 'points',
  hrv: 'ms', restingHr: 'bpm', steps: 'steps', totalCalories: 'kcal', activeCalories: 'kcal',
  restingCalories: 'kcal', intensityMinutes: 'minutes', moderate: 'minutes', vigorous: 'minutes',
};
const healthKinds = new Set(['dailies', 'sleeps', 'hrv', 'stressDetails']);
const linkFields = ['connected','reconnectRequired','garminUserId'];
const matchesLink = (row, link) => !row.garminUserId || String(row.garminUserId) === String(link.garminUserId);

export function recoveryMetrics(rows, link) {
  const metrics = new Map();
  const latest = rows.filter(row => healthKinds.has(row.kind) && matchesLink(row, link))
    .sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
  for (const row of latest) {
    const summary = summariseHealthDoc(row);
    for (const [key, units] of Object.entries(unit)) {
      if (!metrics.has(key) && Number.isFinite(summary[key])) metrics.set(key, { key, value: summary[key], unit: units });
    }
  }
  return [...metrics.values()];
}

export function assistantGarminReads(db, access) {
  async function connection(uid, activity) {
    const { timezone } = await access.enrolled(uid);
    const profiles = activity ? ['garminActivity', 'garmin'] : ['garmin'];
    const snapshots = await db.getAll(...profiles.map(key => db.doc('garminConnections/' + uid + '/profiles/' + key)), {fieldMask: linkFields});
    const index = snapshots.findIndex(snapshot => snapshot.data() != null);
    const link = snapshots[index]?.data();
    if (link?.connected !== true || link.reconnectRequired ||
        await garminConnections(db).findOwner(link.garminUserId, [profiles[index]]) !== uid) throw new FitnessError(409, 'garmin_connection_required');
    return { link, timezone };
  }
  async function bounded(query) {
    const result = await query.limit(501).get();
    if (result.size > 500) throw new FitnessError(503, 'garmin_day_too_large');
    return result.docs;
  }
  return {
    async readGarminActivities(uid, day) {
      const { link, timezone } = await connection(uid, true);
      const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
      const midnight = Date.parse(day + 'T00:00:00Z');
      const low = midnight - 86400000, high = midnight + 172800000;
      const ranges = [
        ...['startTime', 'startDate', 'startedAt'].flatMap(key => [
          [key, new Date(low).toISOString().slice(0, 10), new Date(high).toISOString().slice(0, 10)],
          [key, new Date(low), new Date(high)], [key, low, high],
        ]),
        ...['startTimeMs', 'startDateMs'].map(key => [key, low, high]),
        ...['startTimeInSeconds', 'summaryStartTimeInSeconds'].map(key => [key, low / 1000, high / 1000]),
      ];
      const groups = await Promise.all(GARMIN_COLLECTIONS.flatMap(name => {
        const collection = db.collection('users/' + uid + '/' + name);
        return ranges.map(([key, from, to]) => bounded(collection.where(key, '>=', from).where(key, '<', to)));
      }));
      const activities = new Map();
      for (const doc of groups.flat()) {
        const row = doc.data();
        const time = recordedStartMs(row) || Number(row.summaryStartTimeInSeconds) * 1000;
        if (!Number.isFinite(time) || time <= 0 || calendar.format(time) !== day || !matchesLink(row, link)) continue;
        const id = garminIdentity(row) || doc.id;
        activities.set(id, { id, startTime: new Date(time).toISOString(),
          name: String(row.name || row.activityName || 'Garmin activity').slice(0, 160),
          ...recordedMetrics(row) });
      }
      return [...activities.values()].sort((a, b) => a.startTime.localeCompare(b.startTime));
    },
    async readGarminRecovery(uid, day) {
      const { link } = await connection(uid, false);
      const docs = await bounded(db.collection('users/' + uid + '/garmin_health').where('date', '==', day));
      return recoveryMetrics(docs.map(doc => doc.data()), link);
    },
  };
}
