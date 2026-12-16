import { canonicalSessionKey, normalizeTrainingPlan, resolveTrainingSession } from '../../../src/lib/train/trainingSessionModel.mjs';
import { FitnessError } from './access.js';
import { canonicalKey, safeRecordId } from './receipts.js';

function dayAtOffset(value, shift) {
  const instant = new Date(value + 'T00:00:00.000Z');
  instant.setUTCDate(instant.getUTCDate() + shift);
  return Number.isNaN(+instant) ? null : instant.toISOString().slice(0, 10);
}

function choices(snapshot, day, includeManagedHistory = false) {
  if (!snapshot?.exists) return [];
  const raw = snapshot.data();
  if (!(includeManagedHistory && raw.programmeSchema === 1 &&
      ['archived', 'completed'].includes(raw.status)) && (raw.isActive === false || raw.supersededBy || ['archived', 'superseded', 'deleted', 'completed', 'retired', 'inactive', 'cancelled', 'canceled'].includes(String(raw.status).toLowerCase()))) return [];
  const plan = normalizeTrainingPlan({ ...raw, id: snapshot.id });
  const start = plan.startDateKey ?? plan.startDate;
  const startDay = typeof start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(start) ? start : null;
  const update = snapshot.updateTime;
  const version = raw.revertedWeeksHash && raw.revertedWeeksHash === canonicalKey(raw.weeks) ? raw.revertedPlanVersion : Number.parseInt(canonicalKey([update.seconds, update.nanoseconds]).slice(0, 12), 16) + 1;
  return plan.weeks.flatMap((week, wi) => week.days.flatMap((item, di) => item.sessions.flatMap((session, si) => {
    const date = session.dateKey ?? item.dateKey ?? (startDay ? dayAtOffset(startDay, wi * 7 + di) : null);
    if (date !== day) return [];
    const sessionKey = canonicalSessionKey(plan.id, session, wi, di, si);
    const blocks = Array.isArray(session.blocks) ? session.blocks : [];
    const exercises = blocks.flatMap((block, bi) => (Array.isArray(block.items) ? block.items : []).flatMap((exercise, ei) => {
      const name = exercise.name ?? exercise.exercise ?? exercise.title;
      const sets = Number(exercise.sets);
      if (typeof name !== 'string' || !Number.isInteger(sets) || sets < 1 || sets > 20) return [];
      const id = exercise.permanentExerciseKey ?? canonicalKey([sessionKey, bi, ei, exercise.id ?? name]).slice(0, 24);
      const repNumbers = String(exercise.reps ?? '').match(/\d+/g)?.map(Number) ?? [];
      const minReps = repNumbers[0] ?? null;
      const maxReps = repNumbers[1] ?? minReps;
      const weightKg = typeof exercise.weightKg === 'number' ? exercise.weightKg : null;
      return [{ id, name, sets, minReps, maxReps, weightKg, nativeId: `blk_${bi}_${ei}_${name}`.replace(/\s+/g, "_") }];
    }));
    return [{ planId: plan.id, sessionKey, version: session.prescriptionVersion ?? version, day, title: session.title, ...(session.workout?.sport === "running" && { run: session.title, steps: session.workout.steps }), exercises }];
  })));
}

export function canonicalWorkouts(db, uid, planIds, { selfService = false } = {}) {
  const user = db.doc('users/' + uid);
  const drafts = user.collection('trainerWorkoutDrafts');
  const logs = user.collection('sessionLogs');
  const plans = (Array.isArray(planIds) ? [...new Set(planIds)].slice(0, 10) : [])
    .filter(safeRecordId).map(id => user.collection('plans').doc(id));
  const read = (ref, tx) => tx ? tx.get(ref) : ref.get();
  async function sessions(day, tx) {
    const snapshots = await Promise.all(plans.map(ref => read(ref, tx)));
    if (selfService) {
      const owned = user.collection('plans');
      const [active, recent] = await Promise.all([
        read(owned.where('isActive', '==', true).limit(12), tx),
        read(owned.orderBy('updatedAt', 'desc').limit(12), tx),
      ]);
      const unique = new Map([...recent.docs, ...snapshots, ...active.docs].map(snapshot => [snapshot.id, snapshot]));
      return [...unique.values()].flatMap(snapshot => choices(snapshot, day));
    }
    return snapshots.flatMap(snapshot => choices(snapshot, day));
  }

  async function workout(day, sessionKey) {
    const all = await sessions(day);
    let session = sessionKey ? all.find(item => item.sessionKey === sessionKey) : all.length === 1 ? all[0] : null;
    if (!session && safeRecordId(sessionKey)) {
      const planId = sessionKey.includes('_ses_')
        ? sessionKey.slice(0, sessionKey.lastIndexOf('_ses_'))
        : sessionKey.replace(/_\d+_\d+_\d+$/, '');
      const plan = plans.find(ref => ref.id === planId) ??
        (selfService && safeRecordId(planId) ? user.collection('plans').doc(planId) : null);
      if (plan) session = choices(await plan.get(), day, true).find(item => item.sessionKey === sessionKey);
    }
    if (!session) return { session: null, log: null, ...(all.length > 1 && { choices: all }) };
    const [draft, log] = await Promise.all([drafts.doc(session.sessionKey).get(), logs.doc(session.sessionKey).get()]);
    const state = draft.data();
    const completed = log.data();
    const recordId = completed?.lastTrainSessionId;
    if (!safeRecordId(recordId)) return { session, log: state?.planVersion === session.version ? state : null };
    const record = (await user.collection('trainSessions').doc(recordId).get()).data();
    // Old records may omit links. Never treat an explicit mismatch as this session's performance.
    if ([state, completed, record].some(row =>
      (row?.linkedSessionId && row.linkedSessionId !== session.sessionKey) ||
      (row?.sessionKey && row.sessionKey !== session.sessionKey) ||
      (row?.linkedPlanId && row.linkedPlanId !== session.planId) ||
      (row?.planId && row.planId !== session.planId))) throw new FitnessError(409, 'workout-conflict');
    const entries = record?.strengthLog?.entries ?? completed?.strengthLog?.entries;
    const rows = Array.isArray(entries) ? entries : [];
    const sets = session.exercises.flatMap(exercise => {
      const named = rows.filter(entry => entry.title === exercise.name);
      const entry = rows.find(item => item.id === exercise.nativeId) ??
        (named.length === 1 && session.exercises.filter(item => item.name === exercise.name).length === 1 ? named[0] : null);
      const sets = entry?.performed?.setLogs;
      return (Array.isArray(sets) ? sets : []).filter(set => Number.isSafeInteger(set.set) && Number.isFinite(set.reps)).map(set => ({
        exerciseId: exercise.id, setNumber: set.set, reps: set.reps, weightKg: set.loadKg ?? null,
        completed: set.completed === true, notes: set.notes ?? '', rpe: set.rpe ?? null, rir: set.rir ?? null,
      }));
    });
    return { session, log: { id: session.sessionKey, completed: !['skipped', 'planned'].includes(completed.status), recordId, sets } };
  }

  async function saveWorkout(tx, day, command) {
    const all = await sessions(day, tx);
    if (!command.sessionKey && all.length > 1) throw new FitnessError(409, 'ambiguous_session');
    const session = command.sessionKey ? all.find(item => item.sessionKey === command.sessionKey) : all[0];
    if (!session || session.version !== command.planVersion) throw new FitnessError(409, 'plan_conflict');
    const ref = drafts.doc(session.sessionKey);
    const [draftSnapshot, completedSnapshot] = await Promise.all([tx.get(ref), tx.get(logs.doc(session.sessionKey))]);
    if (completedSnapshot.data()?.lastTrainSessionId || completedSnapshot.data()?.status === 'completed') throw new FitnessError(409, 'workout_completed');
    const draft = draftSnapshot.data();
    if ((draft?.version ?? 0) !== command.expectedVersion || (draft && draft.planVersion !== session.version)) {
      throw new FitnessError(409, 'version_conflict');
    }
    const allowedSlots = new Map(session.exercises.map(exercise => [exercise.id, exercise.sets]));
    const slots = new Map((draft?.sets ?? []).map(set => [set.exerciseId + '/' + set.setNumber, set]));
    for (const set of command.sets) {
      if (!allowedSlots.has(set.exerciseId) || set.setNumber < 1 || set.setNumber > allowedSlots.get(set.exerciseId)) {
        throw new FitnessError(409, 'invalid_set_slot');
      }
      const key = set.exerciseId + '/' + set.setNumber;
      slots.set(key, { ...slots.get(key), ...set });
    }
    const result = { ...draft, id: session.sessionKey, planId: session.planId, planVersion: session.version, day,
      version: command.expectedVersion + 1, completed: false, sets: [...slots.values()] };
    tx.set(ref, result);
    return result;
  }

  async function assertNativeSession(tx, { planId, sessionKey, identity }) {
    const plan = selfService && safeRecordId(planId)
      ? user.collection('plans').doc(planId)
      : plans.find(ref => ref.id === planId);
    if (!plan) throw new FitnessError(409, 'workout-conflict');
    const snapshot = await tx.get(plan);
    if (!snapshot.exists) throw new FitnessError(409, 'workout-conflict');
    const data = snapshot.data();
    if (data.isActive === false || data.supersededBy) throw new FitnessError(409, 'workout-conflict');
    try {
      const resolved = resolveTrainingSession(normalizeTrainingPlan({ ...data, id: planId }), sessionKey, identity);
      if (resolved.sessionKey !== sessionKey || (data.programmeSchema === 1 && resolved.session.permanentSessionKey !== sessionKey)) throw new Error('Target changed');
      if (data.programmeSchema === 1 && (identity?.permanentSessionKey !== sessionKey ||
          identity?.prescriptionVersion !== resolved.session.prescriptionVersion)) {
        throw new Error('Reopen the workout in a compatible app.');
      }
    } catch {
      throw new FitnessError(409, 'workout-conflict');
    }
    return snapshot;
  }

  async function completionDraft(tx, command) {
    const { sessionKey } = command;
    if (!sessionKey) return null;
    const draftRef = drafts.doc(sessionKey);
    const [snapshot, privateDraft] = await Promise.all([assertNativeSession(tx, command), tx.get(draftRef)]);
    if (!privateDraft.exists) return null;
    const draft = privateDraft.data();
    const session = choices(snapshot, draft.day).find(item => item.sessionKey === sessionKey);
    if (!session || draft.planVersion !== session.version || draft.completed) throw new FitnessError(409, 'workout-conflict');
    const exercises = new Map(session.exercises.map(exercise => [exercise.id, exercise]));
    const additions = draft.sets.map(set => {
      const exercise = exercises.get(set.exerciseId);
      if (!exercise) throw new FitnessError(409, 'workout-conflict');
      const { exerciseId, setNumber, weightKg, ...remaining } = set;
      const key = exercise.name.trim().toLowerCase().replace(/\s+/g, ' ');
      const allowNameFallback = session.exercises.filter(item => item.name.trim().toLowerCase().replace(/\s+/g, ' ') === key).length === 1;
      return { title: exercise.name, nativeId: exercise.nativeId, allowNameFallback,
        slot: setNumber, row: { ...remaining, set: setNumber, loadKg: weightKg } };
    });
    return { draftRef, additions };
  }

  return { workout, saveWorkout, completionDraft, assertNativeSession };
}
