import { buildHealthCoachMetrics } from '../../../src/lib/garmin/homeCoach.mjs';
import { FitnessError } from '../fitness/access.js';

const metricUnits = {
  sleep: 'minutes', sleepScore: 'score', deep: 'minutes', light: 'minutes', rem: 'minutes', awake: 'minutes',
  hrv: 'ms', restingHr: 'bpm', bodyBattery: 'score', charged: 'points', drained: 'points', stress: 'score',
};

export async function readGarminRecoveryDay(db, connections, uid, day) {
  const connection = await connections.read(uid, ['garmin'], { allowLegacy: false });
  if (!connection?.integration.connected || connection.integration.reconnectRequired) return [];
  const snapshot = await db.collection('users/' + uid + '/garmin_health').where('date', '==', day).limit(201).get();
  if (snapshot.size > 200) throw new FitnessError(503, 'garmin_recovery_unavailable');
  return buildHealthCoachMetrics(snapshot.docs.map(doc => doc.data()), day)
    .filter(({ key, date, value }) => date === day && Object.hasOwn(metricUnits, key) && Number.isFinite(value))
    .map(({ key, value }) => ({ key, value, unit: metricUnits[key] }));
}
