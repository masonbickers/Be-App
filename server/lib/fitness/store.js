import { FitnessError } from './access.js';
import { canonicalMeals } from './meals.js';
import { canonicalWorkouts } from './workouts.js';
import { fitnessMutation } from './receipts.js';

export function sharedFitnessStore(db, access) {
  return async uid => {
    const enrollment = await access.enrolled(uid);
    const zone = enrollment.timezone;
    if (typeof zone !== 'string' || !zone) throw new FitnessError(503, 'logging_timezone_required');
    // Validate the server-managed timezone before accepting any commands.
    new Intl.DateTimeFormat('en', { timeZone: zone });
    const meal = canonicalMeals(db, uid, zone);
    const workout = canonicalWorkouts(db, uid, enrollment.planIds);
    async function daySummary(day, profile) {
      const tomorrow = new Date(day + 'T00:00:00Z');
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      const [meals, scheduled] = await Promise.all([
        meal.listMeals(day, tomorrow.toISOString().slice(0, 10)), workout.workout(day),
      ]);
      const fields = { kcal: 'dailyCalories', protein: 'proteinTarget', carbs: 'carbTarget', fat: 'fatTarget' };
      const entries = Object.entries(fields);
      const targets = Object.fromEntries(entries.map(([key, field]) => [key, profile?.[field] ?? null]));
      const target = Number.isFinite(targets.kcal) && targets.kcal > 0 ? targets : null;
      const round = value => Math.round(value * 100) / 100;
      const consumed = Object.fromEntries(entries.map(([key]) => [
        key, meals.some(item => item[key] == null) ? null : round(meals.reduce((total, item) => total + item[key], 0)),
      ]));
      return { day, dayType: scheduled.session || scheduled.choices?.length ? 'training' : 'rest', meals, ...scheduled, totals: {
        consumed, target, remaining: target && Object.fromEntries(entries.map(([key]) => [
          key, Number.isFinite(target[key]) && consumed[key] !== null ? round(target[key] - consumed[key]) : null,
        ])), percent: target && consumed.kcal !== null ? round(consumed.kcal / target.kcal * 100) : null,
        estimated: meals.some(item => item.estimated),
      } };
    }
    return {
      ...meal,
      ...workout,
      mutation: fitnessMutation(db, uid, async tx => {
        const updated = await access.enrolled(uid, tx);
        if (updated.writesViaService !== true) throw new FitnessError(409, 'legacy_writes_enabled');
        if (updated.timezone !== zone || JSON.stringify(updated.planIds ?? []) !== JSON.stringify(enrollment.planIds ?? [])) {
          throw new FitnessError(409, 'enrollment_changed');
        }
      }),
      async daily(day) {
        const profile = (await db.doc('users/' + uid + '/nutrition/profile').get()).data();
        return daySummary(day, profile);
      },
      async dashboard(day) {
        const profile = (await db.doc('users/' + uid + '/nutrition/profile').get()).data();
        const days = Array.from({ length: 7 }, (_, index) => {
          const date = new Date(day + 'T00:00:00Z');
          date.setUTCDate(date.getUTCDate() - 6 + index);
          return date.toISOString().slice(0, 10);
        });
        const [history, profileDoc] = await Promise.all([
          Promise.all(days.map(date => daySummary(date, profile))),
          db.doc('users/' + uid).get(),
        ]);
        return { ...history.at(-1), override: null, targets: [], activities: [], measurements: [],
          garmin: { status: 'unavailable', syncedAt: null,
            linked: ['garmin', 'garminActivity', 'garminTraining'].some(key => profileDoc.data()?.integrations?.[key]?.connected === true) },
          trend: history.map(({ day: date, totals, meals, session, log }) => ({
            day: date, totals, logged: meals.length > 0, scheduled: Boolean(session), completed: Boolean(log?.completed),
          })),
        };
      },
    };
  };
}
