import { FitnessError } from './access.js';
import { safeRecordId } from './receipts.js';

const editable = new Set(['title','notes','effortRatingNumeric','perceivedEffort','avgRPE','strengthLog','customExercises',
  'strengthEntryById','actualDurationMin','actualDistanceKm','durationSeconds','distanceKm','paceSecondsPerKm','speedKmh','avgHr',
  'photoUrls','completionAnalysis','runReview','analysis']);
const tick = value => value ? value.seconds + ':' + value.nanoseconds : null;

function mergeRows(prior = [], next = []) {
  if (!Array.isArray(prior) || !Array.isArray(next)) throw new FitnessError(400, 'invalid_workout');
  const rows = new Map(prior.map((row, index) => [row.id || index, row]));
  for (const row of next) {
    if (!row?.id || typeof row.id !== 'string') throw new FitnessError(400, 'invalid_workout');
    const old = rows.get(row.id);
    const performed = { ...old?.performed, ...row.performed };
    if (Array.isArray(row.performed?.setLogs)) {
      const sets = new Map((old?.performed?.setLogs ?? []).map(set => [set.set, set]));
      for (const set of row.performed.setLogs) {
        if (!Number.isSafeInteger(set.set) || set.set < 1 || set.set > 100) throw new FitnessError(400, 'invalid_workout');
        const priorSet = sets.get(set.set);
        const meaningful = set.completed || set.reps > 0 || set.loadKg > 0;
        if (!priorSet || meaningful) sets.set(set.set, { ...priorSet, ...set });
      }
      performed.setLogs = [...sets.values()].sort((a,b) => a.set - b.set);
    }
    rows.set(row.id, { ...old, ...row, performed });
  }
  return [...rows.values()];
}

export async function changeWorkout({ db, tx, uid, fitness, command, fieldValue }) {
  const { sessionKey, planId, action, id, expectedLog, expectedRecord, changes } = command;
  if (sessionKey) await fitness.assertNativeSession(tx, command);
  const logRef = sessionKey ? db.doc(`users/${uid}/sessionLogs/${sessionKey}`) : null;
  const logSnap = logRef ? await tx.get(logRef) : null;
  const log = logSnap?.data();
  if (tick(log?.updatedAt) !== expectedLog || (log?.lastTrainSessionId ?? null) !== id && logRef) {
    throw new FitnessError(409, 'workout-conflict');
  }
  const activityRef = id ? db.doc(`users/${uid}/trainSessions/${id}`) : null;
  const activity = activityRef ? (await tx.get(activityRef)).data() : null;
  if ((id && (!activity || tick(activity.updatedAt) !== expectedRecord ||
    (sessionKey && ((activity.linkedSessionId && activity.linkedSessionId !== sessionKey) ||
      (activity.linkedPlanId && activity.linkedPlanId !== planId))))) ||
    (!id && action === 'edit')) throw new FitnessError(409, 'workout-conflict');
  if (activity?.linkedSessionId && safeRecordId(activity.linkedPlanId) && !sessionKey) {
    const linked = await tx.get(db.doc('users/' + uid + '/plans/' + activity.linkedPlanId));
    if (linked.data()?.programmeSchema === 1) throw new FitnessError(409, 'workout-conflict');
  }
  if (action === 'reopen' && (log?.status ?? activity?.status) !== 'skipped') throw new FitnessError(409, 'workout-conflict');
  if (action === 'discard_draft') {
    if (!logRef || log?.lastTrainSessionId || log?.completedAt || log?.skippedAt || log?.linkedActivity) throw new FitnessError(409, 'workout-conflict');
    if (log) tx.set(logRef, { draft: fieldValue.delete(), updatedAt: fieldValue.serverTimestamp() }, { merge: true });
    return { id: null };
  }
  const patch = Object.fromEntries(Object.entries(changes).filter(([key]) => editable.has(key)));
  if (patch.strengthLog) {
    const prior = activity?.strengthLog ?? log?.strengthLog;
    patch.strengthLog = { ...prior, ...patch.strengthLog, entries: mergeRows(prior?.entries, patch.strengthLog.entries) };
  }
  if (patch.photoUrls && !Array.isArray(patch.photoUrls)) throw new FitnessError(400, 'invalid_workout');
  if (patch.photoUrls) patch.photoUrls = [...new Set([...(activity?.photoUrls ?? log?.photoUrls ?? []), ...patch.photoUrls])];
  const now = fieldValue.serverTimestamp();
  const status = action === 'skip' ? 'skipped' : action === 'reopen' ? 'planned' : 'completed';
  const statusFields = action === 'edit' ? { completedAt: activity?.completedAt ?? activity?.previousCompletedAt ?? now, skippedAt: fieldValue.delete() } :
    { completedAt: fieldValue.delete(), skippedAt: action === 'skip' ? now : fieldValue.delete(),
      ...((activity?.completedAt ?? log?.completedAt) && { previousCompletedAt: activity?.completedAt ?? log.completedAt }) };
  const update = { ...patch, ...statusFields, status, trainerManualStatus: action !== 'edit', updatedAt: now };
  if (activityRef) tx.set(activityRef, update, { merge: true });
  if (logRef) tx.set(logRef, { ...update, sessionKey, planId, statusAt: now, draft: fieldValue.delete(),
    ...(!log && { createdAt: now }) }, { merge: true });
  return { id: safeRecordId(id) ? id : null, status };
}
