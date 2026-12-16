const indexes = new WeakMap();
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const list = v => Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : [];
const text = v => String(Array.isArray(v) ? v[0] : v || '').trim();
const normalized = v => text(v).toLowerCase().replace(/\s+/g, ' ');
const dayName = (v, i) => DAYS.find(d => normalized(v).startsWith(d.toLowerCase())) || DAYS[i % 7];
export function normalizeTrainingPlan(data) {
  const nested = data.plan || {};
  const candidates = [data.weeks, nested.weeks, nested.plan?.weeks, Array.isArray(data.plan) ? data.plan : null, ...['planData', 'generatedPlan', 'activePlan', 'output', 'result', 'template', 'program', 'schedule', 'payload'].map(k => data[k]?.weeks)];
  if (data.session) candidates.unshift([{
    days: [{
      day: 'Mon',
      sessions: [data.session]
    }]
  }]);
  const source = candidates.find(v => list(v).length) || [];
  const weeks = list(source).map((w, wi) => {
    const rawDays = list(w.days);
    const days = DAYS.map((day, di) => {
      const sourceDay = rawDays.find((d, i) => dayName(d.day || d.label || d.name, i) === day);
      const sessions = sourceDay ? list(sourceDay.sessions) : list(w.sessions || w.workouts).filter((s, i) => dayName(s.day || s.dow || s.weekday, i) === day);
      return {
        ...sourceDay,
        day,
        sessions: sessions.map(raw => {
          const s = { ...raw };
          // A client-editable legacy plan cannot choose another plan's log path.
          if (data.programmeSchema !== 1) {
            delete s.permanentSessionKey;
            delete s.prescriptionVersion;
          }
          return {
            ...s,
            day,
            title: s.title || s.name || s.workoutName || s.sessionName || s.keyTargets || s.type || 'Workout'
          };
        })
      };
    });
    return {
      ...w,
      weekNumber: w.weekNumber ?? w.week ?? wi + 1,
      days
    };
  });
  // Normalize once; all days (including the next seven) have ready selections.
  return {
    ...data,
    weeks,
    primaryActivity: data.primaryActivity || nested.primaryActivity || data.meta?.primaryActivity
  };
}
// Keys are assigned by the programme service. Legacy records keep their original log path.
export function canonicalSessionKey(planId, session, wi, di, si) {
  return session?.permanentSessionKey ?? `${planId}_${wi}_${di}_${si}`;
}
export function resolveTrainingSession(plan, rawKey, hints = {}) {
  const key = text(rawKey);
  const match = key.match(/^(.*)_(\d+)_(\d+)_(\d+)$/);
  const indexed = match && match[1] === plan.id;
  let all = indexes.get(plan);
  if (!all) {
    all = plan.weeks.flatMap((w, wi) => w.days.flatMap((d, di) => d.sessions.map((s, si) => ({
      session: s,
      sessionKey: canonicalSessionKey(plan.id, s, wi, di, si),
      weekIndex: wi,
      dayIndex: di,
      sessionIndex: si,
      dayLabel: d.day,
      weekFocus: w.focus || w.phase?.label || w.targets?.phase || w.phase || '',
      weekNum: w.weekNumber
    }))));
    indexes.set(plan, all);
  }
  const id = text(hints.expectedSessionId),
    title = normalized(hints.expectedSessionTitle),
    type = normalized(hints.expectedSessionType);
  const byKey = all.filter(x => x.sessionKey === key);
  if (byKey.length > 1) throw new Error('Ambiguous training session identity.');
  const exact = byKey[0];
  if (!exact && (indexed || key.startsWith(plan.id + '_ses_')) && all.some(x => x.session.permanentSessionKey)) {
    throw new Error('This session is no longer in the programme.');
  }
  const matches = x => (!id || text(x.session.id || x.session.key || x.session.sessionKey) === id) && (!title || normalized(x.session.title || x.session.name) === title) && (!type || normalized(x.session.sessionType || x.session.type) === type);
  if (exact && matches(exact)) return {
    ...exact,
    planId: plan.id
  };
  if (exact?.session.permanentSessionKey) throw new Error('Workout identity changed. Reopen it from Train.');
  let candidates;
  if (id) candidates = all.filter(x => text(x.session.id || x.session.key || x.session.sessionKey) === id);else if (title) candidates = all.filter(x => normalized(x.session.title || x.session.name) === title && (!type || normalized(x.session.sessionType || x.session.type) === type) && (!indexed || x.weekIndex === Number(match[2])));else if (indexed) candidates = all.filter(x => x.weekIndex === Number(match[2]) && x.dayIndex === Number(match[3]) && x.sessionIndex === Number(match[4]));else candidates = all.filter(x => text(x.session.id || x.session.sessionId) === key || `w${x.weekNum}-${x.dayLabel.toLowerCase()}-${x.sessionIndex}-${normalized(x.session.name || x.session.title || 'session').replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')}`.slice(0, 80) === key);
  if (candidates.length !== 1) throw new Error('Could not safely identify this workout. Reopen it from Train.');
  return {
    ...candidates[0],
    planId: plan.id
  };
}
