import {
  garminWorkoutReferences, GARMIN_COLLECTIONS, GARMIN_MATCH_VERSION, buildGarminLink, garminIdentity,
  isCompletedSession, isGarminLink, completedSessionMatchMethod, recordedStartMs,
  resolveGarminSessionMetrics, sessionSport, recordedSessionStartMs, recordedMetrics,
} from '../../../src/lib/activities/garminSessionLink.js';
import { analyseRunSessionCompletion } from '../train/sessionCompletion/sessionCompletionAnalysis.js';

const PAGE_SIZE = 200;
const MAX_LINKS = 50;
const stableValue = value => Array.isArray(value) ? value.map(stableValue)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])])) : value;
const sameValue = (a, b) => JSON.stringify(stableValue(a)) === JSON.stringify(stableValue(b));
export function autoLinkEnabled(uid, env = process.env) {
  if (env.GARMIN_AUTO_LINK_ENABLED !== 'true') return false;
  const allowlist = String(env.GARMIN_AUTO_LINK_USER_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
  return !allowlist.length || allowlist.includes(uid);
}

// Legacy records do not share an indexed timestamp. Page by document ID, then
// filter by actual workout time; never fall back to import/completion timestamps.
async function readCollection(tx, ref) {
  const rows = [];
  let cursor;
  do {
    let query = ref.orderBy('__name__').limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const snap = await tx.get(query);
    rows.push(...snap.docs.map(doc => ({ ...doc.data(), id: doc.id, ref: doc.ref, source: ref.id })));
    cursor = snap.docs.length === PAGE_SIZE ? snap.docs.at(-1) : null;
  } while (cursor);
  return rows;
}
function groupActivities(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = garminIdentity(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(aliases => {
    const primary = aliases.find(a => a.source === 'garminActivities') || aliases[0];
    const owners = new Set(aliases.map(a => a.linkedTrainSessionId).filter(Boolean));
    const references = new Set(aliases.flatMap(garminWorkoutReferences));
    return { ...primary, aliases, owner: owners.size === 1 ? [...owners][0] : null,
      referenceConflict: references.size > 1, ownershipConflict: owners.size > 1, blocked: aliases.some(a => a.linkStatus === 'ignored' || a.linkedSessionKey || a.linkedTrainSessionId) };
  });
}
const list = value => Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : [];
async function completionAnalysis(tx, db, uid, session, linkedActivity) {
  if (sessionSport(session) !== 'run') return null;
  const key = session.sessionKey || session.linkedSessionId;
  if (!key) return null;
  const parts = key.split('_');
  const si = Number(parts.pop()), di = Number(parts.pop()), wi = Number(parts.pop()), planId = parts.join('_');
  if (!planId || ![si, di, wi].every(Number.isInteger)) return null;
  let plan;
  for (const path of [`users/${uid}/plans`, `users/${uid}/runPlans`, `users/${uid}/trainingPlans`, 'plans', 'runPlans', 'trainingPlans']) {
    const snap = await tx.get(db.collection(path).doc(planId));
    if (snap.exists) { plan = snap.data(); break; }
  }
  if (!plan) return null;
  const roots = [plan, plan.plan, plan.planData, plan.generatedPlan, plan.activePlan, plan.output, plan.result, plan.template, plan.program, plan.schedule, plan.payload];
  const weeks = roots.map(r => list(r?.weeks)).find(w => w.length) || [];
  const week = weeks[wi];
  const planned = list(list(week?.days)[di]?.sessions)[si] || list(week?.sessions)[si] || list(week?.workouts)[si];
  if (!planned) return null;
  return analyseRunSessionCompletion({ plannedSession: planned,
    completedActivity: resolveGarminSessionMetrics({ ...session, linkedActivity }),
    paceModel: plan.paceModel || plan.plan?.paceModel || plan.athleteProfile?.paceModel });
}

async function prepareLink(tx, db, uid, session, activity, fieldValue, method) {
  const linkedActivity = buildGarminLink(activity);
  const key = session.sessionKey || session.linkedSessionId || null;
  const logRef = key ? db.collection(`users/${uid}/sessionLogs`).doc(key) : null;
  const log = logRef ? await tx.get(logRef) : null;
  // An existing planned-session link is also authoritative.
  if (log?.exists && ((log.data().lastTrainSessionId && log.data().lastTrainSessionId !== session.id)
    || (log.data().linkedActivity && (!isGarminLink(log.data().linkedActivity) || garminIdentity(log.data().linkedActivity) !== garminIdentity(activity))))) return null;
  const analysis = await completionAnalysis(tx, db, uid, session, linkedActivity);
  const metadata = { method, version: GARMIN_MATCH_VERSION, linkedAt: session.garminLink?.linkedAt || fieldValue.serverTimestamp() };
  const patch = { linkedActivity, garminLink: metadata, garminRecordingState: 'linked',
    ...(session.garminSync ? { garminSync: session.garminSync } : {}), updatedAt: fieldValue.serverTimestamp(),
    ...(analysis ? { completionAnalysis: analysis } : {}) };
  // Save the prior analysis once so detach can restore it, including absence.
  if (!session.garminLink) patch.beCompletionAnalysis = session.completionAnalysis || null;
  const writes = [[session.ref, patch]];
  if (log?.exists) writes.push([logRef, { ...patch, ...(session.garminLink ? {} : { beCompletionAnalysis: log.data().completionAnalysis || null }) }]);
  for (const alias of activity.aliases) writes.push([alias.ref, {
    linkedTrainSessionId: session.id, linkedSessionKey: key, linkStatus: 'linked',
    linkMethod: method, matchVersion: GARMIN_MATCH_VERSION, sessionLinkPending: false,
    candidateTrainSessionIds: fieldValue.delete(),
    linkedAt: alias.linkedAt || metadata.linkedAt, updatedAt: fieldValue.serverTimestamp(),
  }]);
  return writes;
}

export async function reconcileCompletedGarminSessions({ db, uid, fieldValue, dryRun = false, incomingIds = [], now = Date.now(), env = process.env }) {
  const enabled = autoLinkEnabled(uid, env);
  const empty = { linked: 0, wouldLink: 0, refreshed: 0, ambiguous: 0, unmatched: 0, hasMore: false, enabled, dryRun };
  return db.runTransaction(async tx => {
    const user = db.collection('users').doc(uid);
    const storedSessions = await readCollection(tx, user.collection('trainSessions'));
    const logs = await readCollection(tx, user.collection('sessionLogs'));
    const sessions = storedSessions.map(s => {
      const log = logs.find(l => l.id === (s.sessionKey || s.linkedSessionId));
      return { ...s, ...(!s.garminSync && log?.garminSync ? { garminSync: log.garminSync } : {}) };
    });
    const activities = groupActivities((await readCollection(tx, user.collection(GARMIN_COLLECTIONS[0])))
      .concat(await readCollection(tx, user.collection(GARMIN_COLLECTIONS[1]))));
    for (const activity of activities) {
      const existingOwners = new Set([
        ...activity.aliases.map(a => a.linkedTrainSessionId).filter(Boolean),
        ...sessions.filter(s => isGarminLink(s.linkedActivity) && garminIdentity(s.linkedActivity) === garminIdentity(activity)).map(s => s.id),
      ]);
      activity.owner = existingOwners.size === 1 ? [...existingOwners][0] : null;
      activity.ownershipConflict = existingOwners.size > 1;
    }
    const cutoff = now - 30 * 86400000;
    const eligible = activities.filter(a => a.owner || incomingIds.some(id => a.aliases.some(r => r.id === id))
      || a.aliases.some(row => row.sessionLinkPending === true)
      || (recordedStartMs(a) >= cutoff && recordedStartMs(a) <= now));
    const result = { ...empty };
    const writes = [];
    // Build the whole graph before linking: uniqueness must hold both ways.
    const allCandidates = activities.map(a => {
      const matches = a.blocked || a.ownershipConflict || a.referenceConflict ? [] : sessions.map(s => ({ session: s, method: completedSessionMatchMethod(s, a) })).filter(m => m.method);
      const exact = matches.filter(m => m.method === 'garmin_workout_reference');
      return { activity: a, sessions: (exact.length ? exact : matches).map(m => m.session), method: exact.length ? 'garmin_workout_reference' : 'time_match' };
    });
    const eligibleIds = new Set(eligible.map(garminIdentity));
    // A unique exact reference takes priority over time-only edges to its session.
    const exactSessionIds = new Set(allCandidates.filter(c => c.method === 'garmin_workout_reference').flatMap(c => c.sessions.map(s => s.id)));
    for (const c of allCandidates) if (c.method === 'time_match') c.sessions = c.sessions.filter(s => !exactSessionIds.has(s.id));
    const candidates = allCandidates.filter(c => eligibleIds.has(garminIdentity(c.activity)));
    const degree = new Map();
    for (const c of allCandidates) for (const s of c.sessions) degree.set(s.id, (degree.get(s.id) || 0) + 1);
    for (const c of candidates) {
      const a = c.activity;
      if (writes.length + a.aliases.length + Math.min(c.sessions.length, 50) + 2 > 400) { result.hasMore = true; continue; }
      if (a.owner && !a.ownershipConflict) {
        const owner = sessions.find(s => s.id === a.owner);
        if (owner && isCompletedSession(owner) && (!owner.linkedActivity || (isGarminLink(owner.linkedActivity)
          && garminIdentity(owner.linkedActivity) === garminIdentity(a)))) {
          const link = buildGarminLink(a);
          if (!sameValue(link, owner.linkedActivity) || a.aliases.some(row => row.linkedTrainSessionId !== owner.id || row.sessionLinkPending)) {
            if (result.linked + result.refreshed >= MAX_LINKS) { result.hasMore = true; continue; }
            const prepared = await prepareLink(tx, db, uid, owner, a, fieldValue, owner.garminLink?.method || a.linkMethod || 'manual');
            if (prepared) { writes.push(...prepared); result.refreshed++; }
          }
        } else if (!owner || !isCompletedSession(owner) || !isGarminLink(owner.linkedActivity)) {
          // Deleted/reopened sessions must not leave the watch recording owned forever.
          const clear = { linkedActivity: fieldValue.delete(), garminLink: fieldValue.delete(), garminRecordingState: fieldValue.delete(),
            completionAnalysis: owner?.beCompletionAnalysis || fieldValue.delete(), beCompletionAnalysis: fieldValue.delete() };
          if (owner && isGarminLink(owner.linkedActivity) && garminIdentity(owner.linkedActivity) === garminIdentity(a)) writes.push([owner.ref, clear]);
          const log = logs.find(l => l.lastTrainSessionId === a.owner && isGarminLink(l.linkedActivity) && garminIdentity(l.linkedActivity) === garminIdentity(a));
          if (log) writes.push([log.ref, { ...clear, completionAnalysis: log.beCompletionAnalysis || fieldValue.delete(),
            ...(!owner ? { lastTrainSessionId: fieldValue.delete(), status: fieldValue.delete(), completedAt: fieldValue.delete() } : {}) }]);
          for (const alias of a.aliases) writes.push([alias.ref, { linkedTrainSessionId: fieldValue.delete(),
            linkedSessionKey: fieldValue.delete(), linkedAt: fieldValue.delete(), linkMethod: fieldValue.delete(),
            linkStatus: 'unmatched', sessionLinkPending: true }]);
        }
        continue;
      }
      if (!enabled && !dryRun) continue;
      if (a.blocked || a.ownershipConflict || sessions.some(s => isGarminLink(s.linkedActivity) && garminIdentity(s.linkedActivity) === garminIdentity(a))) continue;
      if (!c.sessions.length || c.sessions.length !== 1 || degree.get(c.sessions[0].id) !== 1) {
        const ambiguous = c.sessions.length > 0 || a.referenceConflict;
        result[ambiguous ? 'ambiguous' : 'unmatched']++;
        const ids = c.sessions.map(s => s.id).sort().slice(0, 50);
        for (const alias of a.aliases) if (alias.linkStatus !== (ambiguous ? 'needs_linking' : 'unmatched') || !sameValue(alias.candidateTrainSessionIds || [], ids)) {
          writes.push([alias.ref, { linkStatus: ambiguous ? 'needs_linking' : 'unmatched', candidateTrainSessionIds: ids, sessionLinkPending: true }]);
        }
        for (const session of c.sessions.slice(0, 50)) if (ambiguous && session.garminRecordingState !== 'needs_linking') {
          writes.push([session.ref, { garminRecordingState: 'needs_linking' }]);
        }
        continue;
      }
      result.wouldLink++;
      if (result.linked + result.refreshed >= MAX_LINKS) { result.hasMore = true; continue; }
      const prepared = await prepareLink(tx, db, uid, c.sessions[0], a, fieldValue, c.method);
      if (prepared) { writes.push(...prepared); result.linked++; }
    }
    if (!dryRun) for (const [ref, patch] of writes) tx.set(ref, patch, { merge: true });
    else { result.linked = 0; result.refreshed = 0; }
    return result;
  }).then(result => {
    console.info('[garmin-link]', { event: 'reconciliation', ...result });
    return result;
  });
}

// Completed Garmin links use this same transaction boundary for manual changes.
export async function changeCompletedGarminLink({ db, uid, fieldValue, trainSessionId, source, activityId, unlink = false }) {
  if (!GARMIN_COLLECTIONS.includes(source) || !trainSessionId || !activityId || [trainSessionId, activityId].some(id => typeof id !== 'string' || id.includes('/'))) {
    throw Object.assign(new Error('Invalid activity link reference.'), { status: 400 });
  }
  return db.runTransaction(async tx => {
    const user = db.collection('users').doc(uid);
    const sessions = await readCollection(tx, user.collection('trainSessions'));
    const rows = (await readCollection(tx, user.collection(GARMIN_COLLECTIONS[0]))).concat(await readCollection(tx, user.collection(GARMIN_COLLECTIONS[1])));
    const session = sessions.find(s => s.id === trainSessionId);
    const activity = groupActivities(rows).find(a => a.aliases.some(r => r.id === activityId && r.source === source));
    if (!session || !activity || !isCompletedSession(session)) throw Object.assign(new Error('Completed session or Garmin activity not found.'), { status: 404 });
    if (!unlink && (!sessionSport(session) || sessionSport(session) !== sessionSport(activity))) {
      throw Object.assign(new Error('The activity type does not match this session sport.'), { status: 400 });
    }
    const identity = garminIdentity(activity);
    if (activity.ownershipConflict || (activity.owner && activity.owner !== session.id)
      || (session.linkedActivity && (!isGarminLink(session.linkedActivity) || garminIdentity(session.linkedActivity) !== identity))
      || sessions.some(s => s.id !== session.id && isGarminLink(s.linkedActivity) && garminIdentity(s.linkedActivity) === identity)) {
      throw Object.assign(new Error('This recording is already linked to another session. Unlink it first.'), { status: 409 });
    }
    let writes;
    if (unlink) {
      if (!isGarminLink(session.linkedActivity) || garminIdentity(session.linkedActivity) !== identity) return { changed: false };
      const clear = { garminRecordingState: fieldValue.delete(), linkedActivity: fieldValue.delete(), garminLink: fieldValue.delete(),
        completionAnalysis: session.beCompletionAnalysis || fieldValue.delete(), beCompletionAnalysis: fieldValue.delete(),
        rejectedGarminActivityIds: fieldValue.arrayUnion(identity), updatedAt: fieldValue.serverTimestamp() };
      writes = [[session.ref, clear]];
      const key = session.sessionKey || session.linkedSessionId;
      if (key) {
        const ref = user.collection('sessionLogs').doc(key), snap = await tx.get(ref);
        if (snap.exists && garminIdentity(snap.data().linkedActivity) === identity) writes.push([ref, { ...clear, completionAnalysis: snap.data().beCompletionAnalysis || fieldValue.delete() }]);
      }
      for (const alias of activity.aliases) writes.push([alias.ref, {
        linkedTrainSessionId: fieldValue.delete(), linkedSessionKey: fieldValue.delete(), linkStatus: 'unlinked',
        linkMethod: fieldValue.delete(), linkedAt: fieldValue.delete(), updatedAt: fieldValue.serverTimestamp(),
      }]);
    } else {
      writes = await prepareLink(tx, db, uid, session, activity, fieldValue, 'manual');
      if (!writes) throw Object.assign(new Error('The planned session already has a different link.'), { status: 409 });
      // Resolving one ambiguous recording must clear its warning on other
      // candidates, while preserving warnings from different pending recordings.
      for (const candidate of sessions.filter(s => s.id !== session.id && s.garminRecordingState === 'needs_linking')) {
        const stillPending = rows.some(row => garminIdentity(row) !== identity && row.linkStatus === 'needs_linking'
          && !row.linkedTrainSessionId && row.candidateTrainSessionIds?.includes(candidate.id));
        if (!stillPending && writes.length < 400) writes.push([candidate.ref, { garminRecordingState: fieldValue.delete() }]);
      }
    }
    for (const [ref, patch] of writes) tx.set(ref, patch, { merge: true });
    console.info('[garmin-link]', { event: unlink ? 'manual_unlink' : 'manual_link' });
    return { changed: true, trainSessionId: session.id, sessionKey: session.sessionKey || session.linkedSessionId || null };
  });
}

export async function completedGarminLinkCandidates({ db, uid, source, activityId }) {
  if (!GARMIN_COLLECTIONS.includes(source) || typeof activityId !== 'string' || !activityId || activityId.includes('/')) {
    throw Object.assign(new Error('Invalid Garmin activity reference.'), { status: 400 });
  }
  return db.runTransaction(async tx => {
    const user = db.collection('users').doc(uid);
    const snap = await tx.get(user.collection(source).doc(activityId));
    if (!snap.exists) throw Object.assign(new Error('Garmin activity not found.'), { status: 404 });
    const activity = { ...snap.data(), id: snap.id, source };
    const sport = sessionSport(activity);
    const sessions = (await readCollection(tx, user.collection('trainSessions')))
      .filter(s => isCompletedSession(s) && !s.linkedActivity && sport && sessionSport(s) === sport)
      .map(s => ({ id: s.id, title: s.title || s.name || 'Strength session',
        startTimeMs: recordedSessionStartMs(s), durationSeconds: recordedMetrics(s).durationSeconds,
        likely: !!completedSessionMatchMethod(s, activity) }));
    sessions.sort((a, b) => Number(b.likely) - Number(a.likely) || Math.abs(a.startTimeMs - recordedStartMs(activity)) - Math.abs(b.startTimeMs - recordedStartMs(activity)));
    return { activity: buildGarminLink(activity), linkedTrainSessionId: activity.linkedTrainSessionId || null, sessions: sessions.slice(0, 50) };
  });
}
