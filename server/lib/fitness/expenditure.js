import { activityIndexFields } from '../../../src/lib/activities/activityIndex.mjs';
import { buildManualActivityPayload } from '../../../src/lib/recording/createFlow.mjs';
import { FitnessError } from './access.js';
import { localMealInstant } from './meals.js';

export function canonicalExpenditure(db, uid, zone) {
  const activities = db.collection('users/' + uid + '/activities');
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  function expenditureView(id, data, day) {
    return {
      id, version: data.trainerExpenditureVersion, source: 'manual', title: data.title,
      day, time: clock.format(data.startDateMs), durationMinutes: data.movingTimeMin,
      distanceKm: null, activeKcal: data.calories,
    };
  }

  async function logExpenditure(tx, { day, time, title, durationMinutes, activeKcal }) {
    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    if (!cleanTitle || cleanTitle.length > 100 || !Number.isFinite(durationMinutes) || durationMinutes < 1 / 60 ||
      durationMinutes > 1440 || !Number.isFinite(activeKcal) || activeKcal <= 0 || activeKcal > 20000) {
      throw new FitnessError(400, 'invalid_expenditure');
    }
    const startedAt = localMealInstant(day, time, zone);
    const now = new Date();
    if (startedAt > now) throw new FitnessError(400, 'invalid_expenditure');
    const payload = buildManualActivityPayload({
      title: cleanTitle, activityType: 'Other', durationMinutes, distanceKm: 0, startedAt,
      visibility: 'private', nowMs: now.getTime(),
    });
    const stored = { ...payload, calories: activeKcal, trainerExpenditureVersion: 1, createdAt: now, updatedAt: now };
    const ref = activities.doc();
    // Native history recognises this as a normal private manual activity. There is no feed write.
    tx.create(ref, { ...stored, ...activityIndexFields('activities', stored) });
    return expenditureView(ref.id, stored, day);
  }

  async function expenditureForDay(day) {
    const tomorrow = new Date(day + 'T00:00:00Z');
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const start = localMealInstant(day, '00:00', zone);
    const end = localMealInstant(tomorrow.toISOString().slice(0, 10), '00:00', zone);
    const entries = await activities.where('startDate', '>=', start).where('startDate', '<', end).orderBy('startDate', 'desc').get();
    return entries.docs.flatMap(entry => {
      const data = entry.data();
      if (data.source !== 'manual' || data.trainerExpenditureVersion !== 1 || !Number.isFinite(data.startDateMs) ||
        !Number.isFinite(data.calories) || !Number.isFinite(data.movingTimeMin) || typeof data.title !== 'string') return [];
      return [expenditureView(entry.id, data, day)];
    });
  }

  return { logExpenditure, expenditureForDay };
}
