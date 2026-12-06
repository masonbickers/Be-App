import { randomUUID } from 'node:crypto';
import { safeRecordId } from './receipts.js';
import { FitnessError } from './access.js';
import { normalizeTrainingPlan, canonicalSessionKey } from '../../../src/lib/train/trainingSessionModel.mjs';

const DAY = 86400000;
const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const stamp = snap => snap.updateTime.seconds + ':' + snap.updateTime.nanoseconds;
const shift = (day, n) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
const offset = (first, day) => (Date.parse(day) - Date.parse(first)) / DAY;
const fail = (status, code) => { throw new FitnessError(status, code); };
const active = plan => plan.isActive !== false && !plan.supersededBy && !['archived','superseded','completed','deleted','inactive','retired','cancelled','canceled'].includes(String(plan.status).toLowerCase());

function daySlot(plan, day) {
  const index = offset(plan.startDateKey, day);
  if (!Number.isInteger(index) || index < 0 || index >= 366) fail(400, 'date_outside_programme');
  while (plan.weeks.length <= Math.floor(index / 7)) {
    const w = plan.weeks.length;
    plan.weeks.push({ weekNumber: w + 1, days: labels.map((label, d) => ({
      day: label, dateKey: shift(plan.startDateKey, w * 7 + d), sessions: [],
    })) });
  }
  return plan.weeks[Math.floor(index / 7)].days[index % 7];
}

function prescription(input, key, day) {
  const session = { title: input.title, name: input.title, type: input.type, dateKey: day,
    permanentSessionKey: key, sessionKey: key, prescriptionVersion: 1 };
  if (input.type === 'strength') {
    session.blocks = [{ type: 'strength', items: input.exercises.map(exercise => ({
      ...exercise, permanentExerciseKey: randomUUID(), restSec: exercise.restSeconds ?? 0,
    })) }];
  } else {
    session.workout = { sport: 'running', steps: input.steps.map(({ repeats, ...step }) => {
      const item = { ...step, stepType: step.stepType === 'work' ? 'interval' : step.stepType,
        durationType: step.distanceMeters === undefined ? 'time' : 'distance' };
      if (step.paceSecondsPerKm) item.target = { type: 'pace', paceSecPerKm: step.paceSecondsPerKm };
      if (step.targetHeartRateBpm) item.target = { ...item.target, type: item.target?.type ?? 'heartRate', heartRateBpm: step.targetHeartRateBpm };
      return repeats > 1 ? { stepType: 'intervalBlock', repeats, steps: [item] } : item;
    }) };
  }
  return session;
}

export function programmeStore(db, uid, planIds, zone) {
  const user = db.doc('users/' + uid);
  const plans = user.collection('plans');
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const future = date => { if (date < today()) fail(409, 'historical_session'); };
  const ids = [...new Set(planIds ?? [])].filter(safeRecordId);
  async function trainingSchedule({ start, end }) {
    if (offset(start, end) < 0 || offset(start, end) > 30) fail(400, 'invalid_schedule_range');
    const snapshots = await Promise.all(ids.map(id => plans.doc(id).get()));
    const sessions = [];
    for (const snap of snapshots) {
      if (!snap.exists || !active(snap.data())) continue;
      const plan = normalizeTrainingPlan({ ...snap.data(), id: snap.id });
      const first = plan.startDateKey ?? plan.startDate;
      plan.weeks.forEach((week, wi) => week.days.forEach((day, di) => day.sessions.forEach((session, si) => {
        const date = session.dateKey ?? day.dateKey ?? (typeof first === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(first) ? shift(first, wi * 7 + di) : null);
        if (date >= start && date <= end) sessions.push({ day: date, planId: snap.id, expectedUpdateTime: stamp(snap),
          sessionKey: canonicalSessionKey(snap.id, session, wi, di, si), position: si, title: session.title,
          type: session.type ?? null, blocks: session.blocks ?? [], workout: session.workout ?? null });
      })));
    }
    return { sessions: sessions.sort((a,b) => a.day.localeCompare(b.day) || a.position - b.position) };
  }
  async function requireProgrammeWrites(tx) {
    const enrollment = (await tx.get(db.doc('trainerPilotUsers/' + uid))).data();
    if (enrollment?.programmeManagement !== true || enrollment.writesViaService !== true) {
      fail(403, 'programme_write_not_enabled');
    }
  }
  async function createProgramme(tx, args) {
    await requireProgrammeWrites(tx);
    future(args.start);
    if (ids.length >= 10) fail(409, 'active_plan_limit');
    const ref = plans.doc();
    const weekday = (new Date(args.start).getUTCDay() + 6) % 7;
    const first = shift(args.start, -weekday);
    const types = new Set(args.sessions.map(item => item.session.type));
    const kind = types.size > 1 ? 'hybrid' : args.sessions[0].session.type;
    const now = new Date();
    const plan = { kind, primaryActivity: kind, createdAt: now, updatedAt: now, title: args.title, name: args.title, isActive: true, status: 'active', programmeSchema: 1,
      startDate: first, startDateKey: first, weeks: [] };
    const sessions = args.sessions.map(({ day, session }) => {
      if (day < args.start) fail(400, 'session_before_start');
      const key = ref.id + '_ses_' + randomUUID();
      daySlot(plan, day).sessions.push(prescription(session, key, day));
      return { day, sessionKey: key };
    });
    if (Buffer.byteLength(JSON.stringify(plan)) > 750000) fail(400, 'programme_too_large');
    tx.set(db.doc('trainerProgrammeOwners/' + uid), { managedWorkoutWrites: true }, { merge: true });
    tx.create(ref, plan);
    tx.update(db.doc('trainerPilotUsers/' + uid), { planIds: [...ids, ref.id] });
    return { planId: ref.id, sessions };
  }
  async function editProgramme(tx, args) {
    await requireProgrammeWrites(tx);
    if (!ids.includes(args.planId)) fail(404, 'unknown_programme');
    const ref = plans.doc(args.planId);
    const snap = await tx.get(ref);
    if (!snap.exists) fail(404, 'unknown_programme');
    const revisionMatches = typeof args.expectedUpdateTime === 'string'
      ? stamp(snap) === args.expectedUpdateTime
      : Number.isSafeInteger(args.expectedRevision) && (snap.data().programmeRevision ?? 1) === args.expectedRevision;
    if (!revisionMatches) fail(409, 'programme_changed');
    const plan = snap.data();
    if (!active(plan) || plan.programmeSchema !== 1) fail(409, 'programme_requires_migration');
    let key = args.sessionKey;
    let replacement;
    let old;
    if (key) {
      const matches = plan.weeks.flatMap(w => w.days.flatMap(d => d.sessions.filter(s => s.permanentSessionKey === key).map(s => ({ d,s }))));
      if (matches.length !== 1) fail(409, 'session_identity_conflict');
      const { d,s } = matches[0];
      future(s.dateKey);
      const [log, draft] = await Promise.all(['sessionLogs','trainerWorkoutDrafts'].map(c => tx.get(user.collection(c).doc(key))));
      if (log.exists || draft.exists) fail(409, 'session_has_history');
      old = s;
      if (args.session) {
        replacement = prescription(args.session, key, s.dateKey);
        replacement.prescriptionVersion = s.prescriptionVersion + 1;
        d.sessions.splice(d.sessions.indexOf(s), 1, replacement);
      } else {
        d.sessions.splice(d.sessions.indexOf(s), 1);
      }
    }
    if (args.day) {
      future(args.day);
      key ??= ref.id + '_ses_' + randomUUID();
      const session = old ?? prescription(args.session, key, args.day);
      session.dateKey = args.day;
      const list = daySlot(plan, args.day).sessions;
      const position = args.position ?? list.length;
      if (position > list.length) fail(400, 'invalid_session_position');
      list.splice(position, 0, session);
    }
    if (Buffer.byteLength(JSON.stringify(plan)) > 750000) fail(400, 'programme_too_large');
    tx.update(ref, { weeks: plan.weeks, updatedAt: new Date(), programmeRevision: (plan.programmeRevision ?? 1) + 1 });
    return { planId: args.planId, sessionKey: key };
  }
  return { trainingSchedule, createProgramme, editProgramme };
}
