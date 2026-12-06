import { randomUUID } from 'node:crypto';
import { reminderTime } from './agentReminderTime.mjs';

export const reminderAccounts = db => db.collection('agentReminderAccounts');
export const reminderQueue = db => db.collection('agentReminderQueue');
export const maxPending = 20;
const maxLate = 15 * 60_000;

export function agentReminderStore(db, uid, reject) {
  const account = reminderAccounts(db).doc(uid);
  const queue = reminderQueue(db);
  return {
    async schedule(tx, { title, body, scheduledFor }, now = Date.now()) {
      const dueAt = reminderTime(scheduledFor, now);
      if (dueAt === null) reject(400, 'invalid_reminder_time', 'Choose a valid time with a UTC offset, at least one minute ahead and within 90 days.');
      const state = (await tx.get(account)).data();
      if (!Object.keys(state?.devices ?? {}).length) reject(409, 'reminders_disabled', 'Enable AI reminders in Train-R Settings on your iPhone first.');
      const pending = state.pending ?? [];
      if (pending.length >= maxPending) reject(409, 'reminder_limit', 'Cancel a pending reminder in Train-R before adding another.');
      const id = randomUUID();
      const fields = { uid, title, body, dueAt, scheduledAt: dueAt, createdAt: now, status: 'pending' };
      tx.create(queue.doc(id), fields);
      tx.set(account, { pending: [...pending, id] }, { merge: true });
      return { id, title, scheduledFor: new Date(dueAt).toISOString(), status: 'pending' };
    },
    async list() {
      return db.runTransaction(async tx => {
        const state = (await tx.get(account)).data();
        const ids = state?.pending ?? [];
        const docs = ids.length ? await tx.getAll(...ids.map(id => queue.doc(id))) : [];
        return docs.flatMap(doc => {
          const row = doc.data();
          return row?.uid === uid && row.status === 'pending'
            ? [{ id: doc.id, title: row.title, body: row.body, scheduledAt: row.scheduledAt }] : [];
        }).sort((a, b) => a.scheduledAt - b.scheduledAt);
      }, { readOnly: true });
    },
    async cancel(id) {
      return db.runTransaction(async tx => {
        const ref = queue.doc(id);
        const [target, state] = await Promise.all([tx.get(ref), tx.get(account)]);
        const row = target.data();
        if (row?.uid !== uid) reject(404, 'reminder_not_found', 'This reminder is no longer available.');
        if (row.status === 'cancelled') return { cancelled: true };
        if (row.status !== 'pending') reject(409, 'reminder_processing', 'The reminder has already started sending.');
        tx.update(ref, { status: 'cancelled', dueAt: null, finishedAt: Date.now() });
        tx.set(account, { pending: (state.data()?.pending ?? []).filter(value => value !== id) }, { merge: true });
        return { cancelled: true };
      });
    },
  };
}

export async function claimAgentReminder(db, ref, now) {
  return db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    if (!row || row.status !== 'pending' || row.dueAt > now) return null;
    const account = reminderAccounts(db).doc(row.uid);
    const state = (await tx.get(account)).data();
    const devices = Object.entries(state?.devices ?? {});
    const active = now - row.dueAt < maxLate && devices.length > 0;
    tx.update(ref, { status: active ? 'sending' : 'skipped', dueAt: null, finishedAt: now });
    tx.set(account, { pending: (state?.pending ?? []).filter(id => id !== ref.id) }, { merge: true });
    return active ? { row, devices } : null;
  });
}
