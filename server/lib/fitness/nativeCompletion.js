import { recordingTimeFields } from '../../../src/lib/activities/garminSessionLink.js';
import { FitnessError } from './access.js';

const titleKey = title => String(title || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function mergeNativeStrength(strengthLog, additions) {
  if (!additions.length) return strengthLog;
  const entries = [...(strengthLog?.entries || [])];
  for (const { title, nativeId, row, slot, allowNameFallback = true } of additions) {
    const exact = nativeId ? entries.findIndex(entry => entry.id === nativeId) : -1;
    const matches = exact >= 0 ? [exact] : allowNameFallback ? entries.map((entry, index) =>
      titleKey(entry.title) === titleKey(title) ? index : -1).filter(index => index >= 0) : [];
    if (matches.length > 1) throw new FitnessError(409, 'workout-conflict');
    const index = matches[0] ?? entries.length;
    const entry = entries[index] ?? { ...(nativeId && { id: nativeId }), title, isLoggable: true };
    const performed = entry.performed ?? {};
    const setLogs = [...(performed.setLogs || [])];
    const setIndex = setLogs.findIndex(set => Number(set.set) === slot);
    const existing = setLogs[setIndex];
    const recorded = existing && (existing.completed || existing.reps > 0 || existing.loadKg > 0);
    if (setIndex < 0) setLogs.push(row);
    else setLogs[setIndex] = recorded ? { ...row, ...existing } : { ...existing, ...row };
    setLogs.sort((left, right) => left.set - right.set);
    const completed = setLogs.filter(set => set.completed);
    const tracked = setLogs.filter(set => set.completed || set.reps != null || set.loadKg != null);
    entries[index] = { ...entry, performed: {
      ...performed, setLogs, sets: tracked.length || null, completedSets: completed.length,
      metrics: { ...performed.metrics, hasData: tracked.length > 0, trackedSetCount: tracked.length,
        completedSetCount: completed.length, totalReps: tracked.reduce((sum, set) => sum + (set.reps || 0), 0),
        totalVolumeKg: tracked.reduce((sum, set) => sum + (set.reps || 0) * (set.loadKg || 0), 0) },
    } };
  }
  return { ...strengthLog, entries, loggedExercises: entries.filter(entry => entry.performed?.metrics?.hasData || entry.performed?.completed).length };
}

const protectedFields = new Set(['uid', 'userId', 'ownerId', 'garminSync', 'linkedActivity', 'rawGarminActivity',
  'provider', 'upstreamId', 'sourceDocId', 'lastTrainSessionId', 'clientDraftId', 'createdAt', 'updatedAt',
  'completedAt', 'uploadedAt', 'statusAt', 'skippedAt', 'draft', 'public', 'visibility']);
const nativeSources = new Set(['manual_log', 'quick_log', 'live', 'live_session', 'strength_log', 'plan', 'be_app']);
const source = value => nativeSources.has(value) ? value : 'be_app';
const nativeFields = payload => Object.fromEntries(Object.entries(payload).filter(([key]) => !protectedFields.has(key)));

export async function completeNativeWorkout({ db, tx, uid, fitness, command, fieldValue }) {
  const { saveCompletedActivity } = await import('../../../src/lib/train/saveCompletedActivity.js');
  const target = await fitness.completionDraft(tx, command);
  const strengthLog = mergeNativeStrength(command.activity.strengthLog ?? command.completion.strengthLog, target?.additions ?? []);
  const sharedFields = strengthLog ? { strengthLog } : {};
  const activity = { ...nativeFields(command.activity), ...sharedFields, linkedPlanId: command.planId ?? null,
    source: source(command.activity.source), activitySource: 'be_app', linkedSessionId: command.sessionKey };
  const completion = { ...nativeFields(command.completion), ...sharedFields, planId: command.planId ?? null,
    linkedPlanId: command.planId ?? null, sessionKey: command.sessionKey, linkedSessionId: command.sessionKey,
    status: 'completed', source: source(command.completion.source), skippedAt: fieldValue.delete(), draft: fieldValue.delete() };
  let ref;
  try {
    ref = await saveCompletedActivity({ db, uid, sessionKey: command.sessionKey, draftId: command.draftId,
      activity, completion, completedAtMs: command.completedAtMs, strictDraft: true,
      timeFields: row => ({ ...recordingTimeFields(row, { now: command.completedAtMs, timezone: row.recordingTimezone }),
        ...(Number.isInteger(row.recordingUtcOffsetMinutes) && Math.abs(row.recordingUtcOffsetMinutes) <= 840 &&
          { recordingUtcOffsetMinutes: row.recordingUtcOffsetMinutes }) }),
      api: {
        doc: (_db, ...segments) => db.doc(segments.join('/')),
        serverTimestamp: () => fieldValue.serverTimestamp(),
        runTransaction: (_db, write) => write({
          async get(path) {
            const snapshot = await tx.get(path);
            return { exists: () => snapshot.exists, data: () => snapshot.data() };
          },
          set: (...args) => tx.set(...args),
        }),
      },
    });
  } catch (error) {
    if (error.code === 'workout-conflict') throw new FitnessError(409, 'workout-conflict');
    throw error;
  }
  if (target) tx.update(target.draftRef, { completed: true });
  return { id: ref.id };
}
