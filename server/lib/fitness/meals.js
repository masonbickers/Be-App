import { BALI_FOOD_PLAN_ID, BALI_MEALS, baliMealRevision, isBaliMealDate, validateBaliMealTotals } from '../../../src/train/data/baliMeals.js';
import { TZDate } from '@date-fns/tz';
import { FitnessError } from './access.js';
import { mealBaseline, nativeMealFields } from '../../../src/lib/nutrition/mealOutbox.mjs';
import { safeRecordId } from './receipts.js';

const dateFields = (date, zone) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).formatToParts(date).map(({ type, value }) => [type, value]));
const dayValue = fields => fields.year + '-' + fields.month + '-' + fields.day;
const clockValue = fields => fields.hour + ':' + fields.minute;

export function localMealInstant(day, time, zone) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !/^\d\d:\d\d$/.test(time)) throw new FitnessError(400, 'invalid_local_time');
  const [year, month, date] = day.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const instant = new Date(+new TZDate(year, month - 1, date, hour, minute, 0, 0, zone));
  const parts = dateFields(instant, zone);
  if (dayValue(parts) !== day || clockValue(parts) !== time) throw new FitnessError(400, 'invalid_local_time');
  return instant;
}

function parseServingText(value) {
  const parts = /^\s*(\d+(?:\.\d+)?)\s+([\p{L}]{1,20})\s*$/u.exec(value ?? '');
  return parts && Number(parts[1]) > 0 ? { quantity: Number(parts[1]), unit: parts[2] } : null;
}

function toView(data, id, zone, updateTime) {
  const fields = dateFields(data.date.toDate(), data.trainerTimezone || zone);
  const source = ['manual', 'ai', 'import', 'integration'].includes(data.source) ? data.source : 'import';
  const type = data.trainerCategory ?? String(data.mealType).toLowerCase();
  return {
    id, version: data.trainerVersion ?? 1,
    ...(updateTime && { updateTime: updateTime.seconds + ':' + updateTime.nanoseconds }),
    day: data.dateKey || dayValue(fields), time: clockValue(fields), category: ['breakfast', 'lunch', 'dinner', 'snack', 'drink'].includes(type) ? type : 'snack',
    description: data.title, kcal: data.calories ?? null, protein: data.protein ?? null,
    carbs: data.carbs ?? null, fat: data.fat ?? null, serving: data.trainerServing ?? parseServingText(data.servingText),
    source, estimated: data.trainerEstimated === true, uncertainty: data.trainerUncertainty ?? null,
    ingredients: data.trainerIngredients ?? [], notes: data.notes ?? '',
  };
}

function nativeFields(meal, zone) {
  return {
    title: meal.description, mealType: meal.category === 'drink' ? 'Snack' : meal.category[0].toUpperCase() + meal.category.slice(1),
    calories: meal.kcal, protein: meal.protein, carbs: meal.carbs, fat: meal.fat, source: meal.source, notes: meal.notes,
    date: localMealInstant(meal.day, meal.time, zone), dateKey: meal.day,
    ...(meal.serving && { servingText: meal.serving.quantity + ' ' + meal.serving.unit }),
    trainerCategory: meal.category, trainerTimezone: zone, trainerServing: meal.serving,
    trainerEstimated: meal.estimated, trainerUncertainty: meal.uncertainty, trainerIngredients: meal.ingredients,
  };
}

export function canonicalMeals(db, uid, zone) {
  const user = db.doc('users/' + uid);
  const meals = user.collection('meals');
  const revisions = id => meals.doc(id).collection('trainerRevisions');
  const view = doc => toView(doc.data(), doc.id, zone, doc.updateTime);

  async function newRecord(collection, meal, tx) {
    if (collection !== 'meals') throw new FitnessError(400, 'invalid_collection');
    const ref = meals.doc();
    const now = new Date();
    tx.create(ref, { ...nativeFields(meal, zone), trainerVersion: 1, createdAt: now, updatedAt: now });
    return { ...meal, id: ref.id, version: 1 };
  }

  async function activeMeal(id, includeHistory = false) {
    if (!safeRecordId(id)) throw new FitnessError(400, 'invalid_record_id');
    const snapshot = await meals.doc(id).get();
    if (!snapshot.exists) throw new FitnessError(404, 'not_found');
    const entries = includeHistory ? await revisions(id).orderBy('version', 'desc').limit(100).get() : null;
    return { meal: view(snapshot), ...(entries && { revisions: entries.docs.map(row => { const { stored, ...revision } = row.data(); return revision; }) }) };
  }

  async function remedyMeal(tx, id, expectedVersion, action, changes, validate, expectedUpdateTime) {
    if (!safeRecordId(id) || !['correct', 'void', 'undo', 'restore'].includes(action)) throw new FitnessError(400, 'invalid_correction');
    const ref = meals.doc(id);
    const archive = ref.collection('trainerDeleted').doc('current');
    const history = revisions(id);
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) {
      if (action !== 'undo' && action !== 'restore') throw new FitnessError(404, 'not_found');
      const deleted = (await tx.get(archive)).data();
      if (!deleted) throw new FitnessError(404, 'not_found');
      if (deleted.version !== expectedVersion) throw new FitnessError(409, 'version_conflict');
      const version = deleted.version + 1;
      tx.create(ref, { ...deleted.stored, trainerVersion: version, updatedAt: new Date() });
      tx.delete(archive);
      return { ...toView(deleted.stored, id, zone), version };
    }
    if (action === 'restore') throw new FitnessError(409, 'meal_is_active');
    const { id: _, version, updateTime, ...before } = view(snapshot);
    const stored = snapshot.data();
    if (version !== expectedVersion || (expectedUpdateTime != null && expectedUpdateTime !== updateTime) ||
      (!stored.trainerVersion && expectedUpdateTime == null)) throw new FitnessError(409, 'version_conflict');
    const now = new Date();
    const prior = { version, action, changedAt: now.toISOString(), entry: { ...before, id, version, updateTime } };
    if (action === 'void') {
      tx.create(archive, { stored, version: version + 1 });
      tx.create(history.doc(String(version)), prior);
      tx.delete(ref, { lastUpdateTime: snapshot.updateTime });
      return { ...before, id, version: version + 1 };
    }
    if (action === 'undo') {
      const previous = (await tx.get(history.doc(String(version - 1)))).data();
      if (!previous?.stored) throw new FitnessError(409, 'no_revision');
      tx.create(history.doc(String(version)), { ...prior, stored });
      tx.set(ref, { ...previous.stored, trainerVersion: version + 1, updatedAt: now });
      return { ...toView(previous.stored, id, zone), version: version + 1 };
    }
    const candidate = { ...before, ...changes };
    // Legacy omissions remain missing in the stored record. Feed only a numeric
    // placeholder to the existing DTO validator when that field is unchanged.
    const missing = ['kcal', 'protein', 'carbs', 'fat'].filter(key => candidate[key] == null && !Object.hasOwn(changes, key));
    const next = validate({ ...candidate, ...Object.fromEntries(missing.map(key => [key, 0])) });
    for (const key of missing) next[key] = null;
    const fields = nativeFields(next, stored.trainerTimezone || zone);
    const fieldMap = {
      description: 'title', category: 'mealType', kcal: 'calories', protein: 'protein', carbs: 'carbs',
      fat: 'fat', source: 'source', notes: 'notes', serving: 'trainerServing', estimated: 'trainerEstimated',
      uncertainty: 'trainerUncertainty', ingredients: 'trainerIngredients',
    };
    const patch = Object.fromEntries(Object.entries(fieldMap).filter(([key]) => Object.hasOwn(changes, key))
      .map(([, key]) => [key, fields[key]]));
    if ('category' in changes) patch.trainerCategory = fields.trainerCategory;
    if ('serving' in changes) patch.servingText = fields.servingText ?? '';
    if ('day' in changes || 'time' in changes) Object.assign(patch, { date: fields.date, dateKey: fields.dateKey, trainerTimezone: fields.trainerTimezone });
    if ('uncertainty' in changes) patch.trainerEstimated = fields.trainerEstimated;
    // Keep the original native payload private for exact restoration, while
    // clients receive a separate revision view with no raw native fields.
    tx.create(history.doc(String(version)), { ...prior, stored });
    tx.update(ref, { ...patch, trainerVersion: version + 1, updatedAt: now }, { lastUpdateTime: snapshot.updateTime });
    return { ...next, id, version: version + 1 };
  }

  async function nativeMeal(tx, command) {
    const { action, id, baseline, payload } = command;
    if (action === 'bali') return baliMeal(tx, id, command.requestId, payload);
    if (!safeRecordId(id) || !['create', 'correct', 'void'].includes(action)) throw new FitnessError(400, 'invalid_meal_command');
    const ref = meals.doc(id);
    const archive = ref.collection('trainerDeleted').doc('current');
    const [snapshot, deleted] = await Promise.all([tx.get(ref), tx.get(archive)]);
    const now = new Date();
    if (action === 'create') {
      if (snapshot.exists || deleted.exists) throw new FitnessError(409, 'version_conflict');
      const data = validateNativeMeal(payload);
      if (!data.title || !data.dateKey) throw new FitnessError(400, 'invalid_meal');
      const time = payload.time ?? '12:00';
      const date = localMealInstant(data.dateKey, time, zone);
      tx.create(ref, { ...data, date, trainerTimezone: zone, trainerVersion: 1, createdAt: now, updatedAt: now });
      return { id, version: 1 };
    }
    if (!snapshot.exists) throw new FitnessError(404, 'not_found');
    const stored = snapshot.data();
    if (typeof baseline !== 'string' || baseline !== mealBaseline(stored)) throw new FitnessError(409, 'version_conflict');
    const entry = view(snapshot);
    const version = entry.version + 1;
    const prior = { version: entry.version, action, changedAt: now.toISOString(), entry };
    if (action === 'void') {
      tx.create(archive, { stored, version });
      tx.create(revisions(id).doc(String(entry.version)), prior);
      tx.delete(ref, { lastUpdateTime: snapshot.updateTime });
    } else {
      const patch = validateNativeMeal(payload);
      if ('dateKey' in patch || 'source' in patch || 'time' in payload || !Object.keys(patch).length) throw new FitnessError(400, 'invalid_meal_correction');
      if ('mealType' in patch) patch.trainerCategory = patch.mealType.toLowerCase();
      if ('servingText' in patch) patch.trainerServing = parseServingText(patch.servingText);
      tx.create(revisions(id).doc(String(entry.version)), { ...prior, stored });
      tx.update(ref, { ...patch, trainerVersion: version, updatedAt: now }, { lastUpdateTime: snapshot.updateTime });
    }
    return { id, version };
  }

  async function baliMeal(tx, id, requestId, input) {
    if (!input || typeof input !== 'object') throw new FitnessError(400, 'invalid_meal');
    const { date, mealId, values, actual, portions, intent = 'create', expectedRevision, saveToMyMeals = false } = input;
    const meal = BALI_MEALS.find(item => item.id === mealId);
    if (!meal || typeof date !== 'string' || !isBaliMealDate(date) || date > dayValue(dateFields(new Date(), zone)) ||
      id !== `bali_${date}_${meal.slot}` || !['create', 'update'].includes(intent) || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId) ||
      (actual && (typeof actual.title !== 'string' || !actual.title.trim())) || typeof saveToMyMeals !== 'boolean') {
      throw new FitnessError(400, 'invalid_meal');
    }
    let totals;
    try { totals = validateBaliMealTotals(values); } catch { throw new FitnessError(400, 'invalid_meal'); }
    const payload = validateNativeMeal({ ...totals, title: actual?.title || meal.title, mealType: meal.mealType,
      servingText: portions || meal.portions, source: actual?.source || 'bali_plan',
      notes: actual?.notes || 'Bali plan meal. Nutrition totals reviewed by you.',
      ...(actual?.brand && { brand: actual.brand }), ...(actual?.barcode && { barcode: actual.barcode }) });
    const ref = meals.doc(id);
    const [snapshot, archived] = await Promise.all([tx.get(ref), tx.get(ref.collection('trainerDeleted').doc('current'))]);
    const prior = snapshot.data();
    if (archived.exists || (intent === 'update' && (!prior || baliMealRevision(prior) !== expectedRevision)) ||
      (intent === 'create' && prior && actual)) throw new FitnessError(409, 'version_conflict');
    if (prior && intent === 'create') return { id, version: prior.trainerVersion ?? 1 };
    const now = new Date();
    const before = prior ? view(snapshot) : null;
    if (before) tx.create(revisions(id).doc(String(before.version)), { version: before.version, action: 'correct',
      changedAt: now.toISOString(), entry: before, stored: prior });
    const version = before ? before.version + 1 : 1;
    tx.set(ref, { ...payload, date: prior?.date ?? localMealInstant(date, '12:00', zone), dateKey: date,
      trainerTimezone: prior?.trainerTimezone ?? zone, trainerVersion: version, trainerServing: parseServingText(payload.servingText),
      planId: BALI_FOOD_PLAN_ID, planDate: date, planSlot: meal.slot, planMealId: prior?.planMealId || meal.id,
      isReplacement: Boolean(actual), revision: (prior?.revision || 0) + 1, operationId: requestId,
      createdAt: prior?.createdAt ?? now, updatedAt: now }, { merge: true });
    if (!actual || saveToMyMeals) {
      const target = user.collection('mealTemplates').doc(actual ? 'bali_replacement_' + requestId : 'bali_' + meal.id);
      const { brand, barcode, notes, ...template } = payload;
      tx.set(target, { ...template, ...(!actual && { planId: BALI_FOOD_PLAN_ID, planMealId: meal.id }), updatedAt: now }, { merge: true });
    }
    return { id, version };
  }

  async function listMeals(day, nextDay) {
    const [tagged, dated] = await Promise.all([
      meals.where('dateKey', '==', day).get(),
      meals.where('date', '>=', localMealInstant(day, '00:00', zone)).where('date', '<', localMealInstant(nextDay, '00:00', zone)).get(),
    ]);
    return [...tagged.docs, ...dated.docs.filter(doc => !doc.data().dateKey)].map(view)
      .sort((left, right) => left.time.localeCompare(right.time));
  }

  return { newRecord, activeMeal, remedyMeal, listMeals, nativeMeal };
}

const numericMealFields = new Set(['calories', 'protein', 'carbs', 'fat', 'fibre', 'sugar', 'sodium']);

function validateNativeMeal(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new FitnessError(400, 'invalid_meal');
  const fields = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'time') continue;
    if (!nativeMealFields.includes(key)) throw new FitnessError(400, 'invalid_meal');
    if (numericMealFields.has(key)) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100000) throw new FitnessError(400, 'invalid_meal');
    } else if (typeof value !== 'string' || value.length > (['notes', 'spokenText', 'servingText'].includes(key) ? 4000 : 240)) {
      throw new FitnessError(400, 'invalid_meal');
    }
    fields[key] = value;
  }
  return fields;
}
