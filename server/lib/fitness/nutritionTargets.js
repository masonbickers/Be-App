import { FitnessError } from './access.js';

const fields = {
  kcal: 'dailyCalories',
  protein: 'proteinTarget',
  carbs: 'carbTarget',
  fat: 'fatTarget',
};
const macroNames = ['protein', 'carbs', 'fat'];
const targetLimits = { kcal: [1, 20000], protein: [0, 2500], carbs: [0, 2500], fat: [0, 2500] };

export function profileTargets(profile) {
  return Object.fromEntries(Object.entries(fields).map(([key, field]) => {
    const value = profile?.[field];
    return [key, Number.isFinite(value) && value >= 0 ? value : null];
  }));
}

function updateTime(snapshot) {
  return snapshot.updateTime ? snapshot.updateTime.seconds + ':' + snapshot.updateTime.nanoseconds : null;
}

export function canonicalNutritionTargets(db, uid) {
  const ref = db.doc('users/' + uid + '/nutrition/profile');

  async function readProfile() {
    const snapshot = await ref.get();
    return { profile: snapshot.data(), targetUpdateTime: updateTime(snapshot) };
  }

  async function nutritionTargets() {
    const { profile, targetUpdateTime } = await readProfile();
    return { target: profile ? profileTargets(profile) : null, updateTime: targetUpdateTime };
  }

  async function updateNutritionTargets(tx, { expectedUpdateTime, changes }) {
    const entries = Object.entries(changes ?? {});
    if (!entries.length || entries.some(([key, value]) => {
      if (!Object.hasOwn(targetLimits, key) || !Number.isFinite(value)) return true;
      const [min, max] = targetLimits[key];
      return value < min || value > max;
    })) throw new FitnessError(400, 'invalid_target');
    const snapshot = await tx.get(ref);
    // Compare the native document version, including updates made by older app versions.
    if (expectedUpdateTime !== updateTime(snapshot)) throw new FitnessError(409, 'version_conflict');
    const previous = snapshot.data();
    const patch = Object.fromEntries(entries.map(([key, value]) => [fields[key], value]));
    const target = profileTargets({ ...previous, ...patch });
    const configured = Number.isFinite(target.kcal) && target.kcal > 0;
    patch.targetStatus = configured ? 'configured'
      : macroNames.some(key => Number.isFinite(target[key]) && target[key] > 0) ? 'partial' : 'not_set';
    patch.manualTargetsSupplied = true;
    patch.updatedAt = new Date();
    if (configured) {
      // Existing native profiles may store the macro split alongside gram targets.
      for (const [key, field, kcalPerGram] of [['protein', 'macroProteinPct', 4], ['carbs', 'macroCarbPct', 4], ['fat', 'macroFatPct', 9]]) {
        if (Number.isFinite(target[key]) && target[key] >= 0) patch[field] = (target[key] * kcalPerGram / target.kcal) * 100;
      }
    }
    if (snapshot.exists) tx.update(ref, patch, { lastUpdateTime: snapshot.updateTime });
    else tx.create(ref, patch);
    return { target };
  }

  return { readProfile, nutritionTargets, updateNutritionTargets };
}
