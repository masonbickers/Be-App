import { createHash } from 'node:crypto';
import { FitnessError } from './access.js';

export const safeRecordId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export const canonicalKey = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
}

export function fitnessMutation(db, uid, authorize, afterCommit) {
  if (!safeRecordId(uid)) throw new FitnessError(401, 'unauthorized');
  return async (operation, payload, requestId, handler, authorizeGrant) => {
    if (!/^[A-Za-z0-9._:-]{1,120}$/.test(requestId ?? '')) throw new FitnessError(400, 'request_id_required');
    const ref = db.doc('trainerFitnessReceipts/' + canonicalKey([uid, operation, requestId]));
    const fingerprint = canonicalKey(ordered(payload));
    const { result, created } = await db.runTransaction(async tx => {
      await authorize(tx);
      if (authorizeGrant) await authorizeGrant(tx);
      const receipt = (await tx.get(ref)).data();
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) throw new FitnessError(409, 'idempotency_conflict');
        return { result: receipt.result, created: false };
      }
      const result = await handler(tx);
      tx.create(ref, { uid, operation, fingerprint, result, createdAt: new Date() });
      return { result, created: true };
    });
    if (created && afterCommit) {
      try {
        await afterCommit(uid, operation);
      } catch {
        console.error(JSON.stringify({ event: 'fitness_after_commit_failed', operation }));
      }
    }
    return result;
  };
}
