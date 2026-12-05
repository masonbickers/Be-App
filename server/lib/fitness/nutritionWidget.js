import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { FitnessError } from './access.js';

const SESSION_MS = 30 * 86400_000;
const installationPattern = /^[a-f0-9]{32}$/;
const tokenPattern = /^(?:[a-f0-9]{2}){16,256}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const unauthorized = () => new FitnessError(401, 'widget_session_invalid');

export function nutritionWidgetSnapshot(summary, day, now) {
  const { consumed, target } = summary.totals;
  const calories = Number.isFinite(consumed.kcal) ? Math.round(consumed.kcal) : null;
  const goal = Number.isFinite(target?.kcal) && target.kcal > 0 ? Math.round(target.kcal) : null;
  const remaining = goal !== null && calories !== null ? goal - calories : null;
  return {
    date: day,
    updatedAt: new Date(now).toISOString(),
    consumedCalories: calories,
    goalCalories: goal,
    remainingCalories: remaining,
    mealCount: summary.meals.length,
    progress: remaining !== null ? calories / goal : null,
    macroTotals: { protein: consumed.protein, carbs: consumed.carbs, fat: consumed.fat },
    macroTargets: target ? { protein: target.protein, carbs: target.carbs, fat: target.fat } : null,
  };
}

export function createNutritionWidget({ db, now = Date.now, enabled, account, snapshot, push }) {
  const installations = db.collection('trainerNutritionWidgetInstallations');

  async function verifyOwner(uid, authTime) {
    if (!(await enabled(uid))) throw new FitnessError(403, 'widget_not_enrolled');
    const user = await account(uid);
    const validAfter = user.tokensValidAfterTime ? Date.parse(user.tokensValidAfterTime) / 1000 : 0;
    if (user.disabled || !Number.isSafeInteger(authTime) || authTime < validAfter) throw unauthorized();
  }

  function credentialParts(credential) {
    const match = /^([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(credential ?? '');
    if (!match) throw unauthorized();
    return { ref: installations.doc(match[1]), digest: Buffer.from(hash(match[2]), 'hex') };
  }

  async function verify(credential, tx, { revoke = false } = {}) {
    const { ref, digest } = credentialParts(credential);
    const row = (await (tx ? tx.get(ref) : ref.get())).data();
    if (!row || (!revoke && row.expiresAtMs <= now()) ||
      !timingSafeEqual(Buffer.from(row.credentialHash, 'hex'), digest)) throw unauthorized();
    if (!revoke) await verifyOwner(row.uid, row.authTime);
    return { ref, row };
  }

  return {
    async issue(uid, installation, authTime) {
      if (typeof installation !== 'string' || !installationPattern.test(installation)) throw new FitnessError(400, 'invalid_widget_installation');
      await verifyOwner(uid, authTime);
      const secret = randomBytes(32).toString('hex');
      const ref = installations.doc(installation);
      const expiresAt = new Date(now() + SESSION_MS);
      await db.runTransaction(async tx => {
        const previous = (await tx.get(ref)).data();
        if (previous && previous.uid !== uid) throw new FitnessError(403, 'widget_installation_conflict');
        tx.set(ref, { uid, authTime, expiresAtMs: expiresAt.getTime(), credentialHash: hash(secret), token: previous?.token ?? null });
      });
      return { credential: installation + '.' + secret, expiresAt: expiresAt.toISOString() };
    },
    async register(credential, token) {
      if (token !== null && (typeof token !== 'string' || !tokenPattern.test(token))) throw new FitnessError(400, 'invalid_widget_push_token');
      await db.runTransaction(async tx => {
        const { ref, row } = await verify(credential, tx);
        if ((row.token ?? null) !== token) tx.update(ref, { token });
      });
    },
    async fetch(credential) {
      const { row } = await verify(credential);
      return snapshot(row.uid);
    },
    async revoke(credential) {
      await db.runTransaction(async tx => {
        const { ref } = await verify(credential, tx, { revoke: true });
        tx.delete(ref);
      });
    },
    async notify(uid) {
      if (!(await enabled(uid))) return;
      const result = await installations.where('uid', '==', uid).limit(20).get();
      await Promise.all(result.docs.map(async doc => {
        const row = doc.data();
        if (!row.token || row.expiresAtMs <= now()) return;
        await verifyOwner(uid, row.authTime);
        if (await push(row.token) !== 410) return;
        const ref = installations.doc(doc.id);
        await db.runTransaction(async tx => {
          const current = (await tx.get(ref)).data();
          if (current?.credentialHash === row.credentialHash && current.token === row.token) {
            tx.update(ref, { token: null });
          }
        });
      }));
    },
  };
}
