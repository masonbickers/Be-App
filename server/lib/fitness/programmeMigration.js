import { FieldValue } from 'firebase-admin/firestore';
import { canonicalKey, safeRecordId } from './receipts.js';
import { FitnessError } from './access.js';

const days = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
// Run from a trusted maintenance job with an explicit uid and plan ID. No collection scans.
export async function migrateProgrammeIdentity(db, uid, planId, { rollback = false } = {}) {
  if (![uid, planId].every(safeRecordId)) throw new FitnessError(400, 'invalid_identity');
  const ref = db.doc('users/' + uid + '/plans/' + planId);
  const backup = db.doc('trainerProgrammeMigrationBackups/' + canonicalKey([uid, planId]));
  return db.runTransaction(async tx => {
    const [snap, saved] = await Promise.all([tx.get(ref), tx.get(backup)]);
    if (!snap.exists) throw new FitnessError(404, 'unknown_programme');
    const plan = snap.data();
    if (rollback) {
      if (!saved.exists) return { changed: false };
      const original = saved.data();
      if (plan.programmeSchema !== 1 || (plan.programmeRevision ?? null) !== (original.revision ?? null) ||
          canonicalKey(plan.weeks) !== original.migratedHash)
        throw new FitnessError(409, 'programme_changed_after_migration');
      tx.update(ref, { weeks: original.weeks, programmeSchema: FieldValue.delete(),
        revertedWeeksHash: canonicalKey(original.weeks), revertedPlanVersion: original.version });
      tx.delete(backup);
      return { changed: true };
    }
    if (plan.programmeSchema === 1) return { changed: false };
    // Legacy aliases and irregular date layouts require explicit reconciliation.
    if (!Array.isArray(plan.weeks) || !plan.weeks.length || plan.session || plan.plan?.weeks ||
        !/^\d{4}-\d{2}-\d{2}$/.test(plan.startDateKey) || new Date(plan.startDateKey).getUTCDay() !== 1 ||
        new Date(plan.startDateKey).toISOString().slice(0,10) !== plan.startDateKey ||
        saved.exists || plan.weeks.some(w => !Array.isArray(w?.days) || w.days.length !== 7 ||
          w.days.some((d,i) => d?.day !== days[i] || !Array.isArray(d.sessions) || d.sessions.some(s => !s || typeof s !== 'object' || Array.isArray(s)))))
      throw new FitnessError(409, 'legacy_layout_requires_review');
    const version = plan.revertedWeeksHash === canonicalKey(plan.weeks) ? plan.revertedPlanVersion :
      parseInt(canonicalKey([snap.updateTime.seconds,snap.updateTime.nanoseconds]).slice(0,12),16)+1;
    const weeks = plan.weeks.map((w,wi) => ({ ...w, days: w.days.map((d,di) => {
      const date = new Date(Date.parse(plan.startDateKey) + (wi*7+di)*86400000).toISOString().slice(0,10);
      if (d.dateKey && d.dateKey !== date) throw new FitnessError(409,'legacy_date_requires_review');
      return { ...d, sessions: d.sessions.map((s,si) => {
        if (s.permanentSessionKey || s.prescriptionVersion || (s.dateKey && s.dateKey !== date))
          throw new FitnessError(409,'legacy_identity_requires_review');
        const key = planId + '_' + wi + '_' + di + '_' + si;
        if (s.sessionKey != null && s.sessionKey !== key) throw new FitnessError(409,'legacy_identity_requires_review');
        const pinned = { ...s, permanentSessionKey: key, prescriptionVersion: version, dateKey: date };
        if (s.blocks != null && (!Array.isArray(s.blocks) || s.blocks.some(b =>
          !b || typeof b !== 'object' || Array.isArray(b) || (b.items != null &&
          (!Array.isArray(b.items) || b.items.some(e => !e || typeof e !== 'object' || Array.isArray(e)))))))
          throw new FitnessError(409, 'legacy_layout_requires_review');
        if (Array.isArray(s.blocks)) pinned.blocks = s.blocks.map((b,bi) => !Array.isArray(b.items) ? b :
          { ...b, items: b.items.map((e,ei) => ({ ...e, permanentExerciseKey:
            e.permanentExerciseKey ?? canonicalKey([key,bi,ei,e.id ?? (e.name ?? e.exercise ?? e.title)]).slice(0,24) })) });
        const keys = (pinned.blocks ?? []).flatMap(block => (block.items ?? []).map(item => item.permanentExerciseKey));
        if (keys.some(key => !safeRecordId(key)) || new Set(keys).size !== keys.length)
          throw new FitnessError(409, 'legacy_identity_requires_review');
        return pinned;
      }) };
    }) }));
    const enrollment = (await tx.get(db.doc('trainerPilotUsers/' + uid))).data();
    if (enrollment?.enabled !== true || enrollment.programmeManagement !== true || enrollment.writesViaService !== true || !enrollment.planIds?.includes(planId)) throw new FitnessError(409, 'legacy_writes_enabled');
    tx.set(db.doc('trainerProgrammeOwners/' + uid), { managedWorkoutWrites: true }, { merge: true });
    tx.create(backup,{ weeks: plan.weeks, version, revision: plan.programmeRevision ?? null, migratedHash: canonicalKey(weeks) });
    tx.update(ref,{ programmeSchema: 1, weeks });
    return { changed: true };
  });
}
