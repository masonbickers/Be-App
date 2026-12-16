import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { isDeepStrictEqual } from 'node:util';
import { garminConnections } from './connectionStore.js';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
}

const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

// Never put an unresolved provider's records under either claimant. Use
// the existing protected owner index. No client or automatic replay path.
function quarantine(db, provider, kind, item) {
  const route = db.doc('garminConnectionOwners/' + createHash('sha256').update(provider).digest('hex'));
  const contents = JSON.stringify(canonical({...item,userId:provider}));
  const receipt = route.collection('heldDeliveries').doc(digest([kind,contents]));
  const keys = kind === 'activities' ? [item.activityId,item.activitySummaryId,item.summaryId,item.id]
    : ['sleeps','dailies'].includes(kind) ? [item.calendarDate,item.summaryId] : [item.summaryId];
  const ids = keys.filter(id => typeof id === 'string' || Number.isSafeInteger(id))
    .map(id=>String(id).trim()).filter(Boolean);
  const markers = [...new Set(ids)].map(id=>route.collection('heldRecords').doc(digest([kind,id])));
  return {route,receipt,contents,markers,kind};
}

// The stable marker outlives reauthorisation. Changed versions are durable
// separate receipts, but none can silently become the new account's history.
async function retain(tx, {receipt,contents,markers,kind}, disputed) {
  const [prior,...holds] = await tx.getAll(receipt,...markers);
  if (prior.exists) return true;
  if (!disputed && !holds.some(snapshot=>snapshot.exists)) return false;
  const bytes = Buffer.from(contents);
  const size = 512 * 1024;
  const parts = Math.ceil(bytes.length / size);
  for (const [i,marker] of markers.entries()) {
    if (!holds[i].exists) tx.create(marker,{held:true});
  }
  tx.create(receipt,{kind,parts,receivedAt:FieldValue.serverTimestamp()});
  for (let n=0;n<parts;n++) {
    tx.create(receipt.collection('parts').doc(String(n)),{bytes:bytes.subarray(n*size,(n+1)*size)});
  }
  return true;
}

// Called only by authenticated webhook handlers after credential scrubbing.
// An unrecognised ID remains retryable and is never auto-enrolled.
export async function holdDisputed(db, id, kind, item) {
  const provider = String(id ?? '').trim();
  if (!provider || !item || !['activities','dailies','hrv','stressDetails','sleeps'].includes(kind)) return false;
  const hold = quarantine(db,provider,kind,item);
  return db.runTransaction(async tx => {
    const owner = await tx.get(hold.route);
    return retain(tx,hold,owner.data()?.disputed === true);
  });
}

// No ordering claims from incoming JSON, measurement time or HTTP arrival.
// A reviewed replacement is bound to the exact incumbent and incoming content.
// No HTTP handler can supply approval. Never trust a revision from the request.
export async function saveDelivery(db, uid, ref, row, sideEffect) {
  const activity = row.rawGarminActivity !== undefined;
  const item = activity ? row.rawGarminActivity : row.data;
  const provider = String(row.garminUserId ?? '').trim();
  const collection = activity ? 'garmin_activities' : 'garmin_health';
  if (!provider || !item || ref.path !== 'users/' + uid + '/' + collection + '/' + ref.id ||
      (item.userId != null && String(item.userId).trim() !== provider)) throw Error('Invalid Garmin delivery');
  const keys = activity || row.kind === 'dailies' ? ['garminActivity','garmin'] : ['garmin'];
  const fingerprint = digest([ref.path, provider, item]);
  const receipt = db.doc('users/' + uid + '/garminPrivate/ordering/conflicts/' + fingerprint);
  return db.runTransaction(async tx => {
    const owner = await garminConnections(db).findOwner(provider, keys, tx);
    if (owner !== uid) throw Error('Garmin route changed');
    // A duplicate sent after account recovery must not assign old history.
    const held = quarantine(db,provider,activity ? 'activities' : row.kind,item);
    if (await retain(tx,held,false)) return 'held';
    const current = await tx.get(ref);
    const prior = current.data();
    if (prior) {
      if (String(prior.garminUserId ?? '').trim() !== provider ||
          (activity ? prior.activityId !== row.activityId : prior.kind !== row.kind || prior.date !== row.date)) {
        throw Error('Garmin record identity mismatch');
      }
      const previous = activity ? prior.rawGarminActivity : prior.data;
      if (isDeepStrictEqual(previous, item)) return 'duplicate';
      const pending = (await tx.get(receipt)).data();
      if (!pending || !current.updateTime.isEqual(pending.incumbent)) {
        // Private per-account queue. Retain only the scrubbed proposed fields.
        const {updatedAt, rawWebhookDocId, hiddenDuplicate, duplicateOf, createdAtMs, ...proposed} = row;
        tx.set(receipt, {target:ref.path, received:FieldValue.serverTimestamp(),
          incumbent:current.updateTime, proposed, fingerprint});
      }
      return 'held';
    }
    tx.set(ref, row);
    if (sideEffect) sideEffect(tx);
    return 'saved';
  });
}

// Maintenance only. The verifier must independently authenticate the current
// provider snapshot. Neither receipt order nor an old approval can promote it.
export async function reconcileDelivery(db, uid, fingerprint, verifyCurrent) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid) || !/^[a-f0-9]{64}$/.test(fingerprint) ||
      typeof verifyCurrent !== 'function') throw Error('Invalid review');
  const receipt = db.doc('users/'+uid+'/garminPrivate/ordering/conflicts/'+fingerprint);
  const pending = await receipt.get();
  if (!pending.exists) return 'absent';
  const {target, proposed, incumbent} = pending.data();
  const activity = proposed.rawGarminActivity !== undefined;
  const item = activity ? proposed.rawGarminActivity : proposed.data;
  const provider = String(proposed.garminUserId).trim();
  const ref = db.doc(target);
  if (ref.parent.parent?.path !== 'users/'+uid ||
      ref.parent.id !== (activity ? 'garmin_activities' : 'garmin_health') ||
      digest([target,provider,item]) !== fingerprint) throw Error('Invalid review target');
  const keys = activity || proposed.kind === 'dailies' ? ['garminActivity','garmin'] : ['garmin'];
  const store = garminConnections(db);
  if (await store.findOwner(provider,keys) !== uid) throw Error('Garmin route changed');
  // A different pending correction may already have won the race. Rebase
  // the receipt only, then require a new review against the new version.
  const targetNow = await ref.get();
  if (!targetNow.exists || String(targetNow.data().garminUserId ?? '').trim() !== provider)
    throw Error('Garmin record identity mismatch');
  if (!incumbent.isEqual(targetNow.updateTime)) {
    await receipt.update({incumbent:targetNow.updateTime}, {lastUpdateTime:pending.updateTime});
    return 'review_again';
  }
  const snapshot = await verifyCurrent({uid,provider,target,fingerprint,incumbent});
  if (!snapshot || snapshot.userId == null || String(snapshot.userId).trim() !== provider)
    throw Error('Verified provider snapshot required');
  return db.runTransaction(async tx => {
    if (await store.findOwner(provider,keys,tx) !== uid) throw Error('Garmin route changed');
    const hold = quarantine(db,provider,activity ? 'activities' : proposed.kind,item);
    if (await retain(tx,hold,false)) return 'held';
    const [latest,current] = await tx.getAll(receipt,ref);
    if (!latest.exists || !current.exists || !pending.updateTime.isEqual(latest.updateTime) ||
        !incumbent.isEqual(current.updateTime)) throw Error('Stale correction approval');
    const previous = activity ? current.data().rawGarminActivity : current.data().data;
    const replace = isDeepStrictEqual(item,snapshot);
    if (!replace && !isDeepStrictEqual(previous,snapshot)) return 'held';
    if (replace) tx.update(ref,{...proposed,updatedAt:FieldValue.serverTimestamp()});
    tx.delete(receipt);
    return replace ? 'corrected' : 'obsolete';
  });
}
