// Maintenance only. No route, automatic execution or lookup by email.
// The reviewer must independently adjudicate the provider ID and requested UID.
// Fresh consent authorises a new connection only. No credential is moved.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { garminProfiles, garminStatus } from './connectionStore.js';

export async function permitFreshActivity(db, decision, verifyDecision) {
  const {uid, providerId, expectedEpoch, reference} = decision;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid ?? '') ||
      typeof providerId !== 'string' || !providerId || providerId.trim() !== providerId ||
      !Number.isSafeInteger(expectedEpoch) || expectedEpoch < 1 ||
      !Number.isSafeInteger(expectedEpoch + 1) || typeof reference !== 'string' || !reference.trim() ||
      typeof verifyDecision !== 'function' ||
      await verifyDecision({uid,providerId,expectedEpoch,reference,key:'garminActivity'}) !== true)
    throw Error('Independent recovery decision required');
  const owner = db.doc('garminConnectionOwners/' + createHash('sha256').update(providerId).digest('hex'));
  const epoch = db.doc('garminLinkEpochs/' + uid);
  const until = Date.now() + 15 * 60_000;
  return db.runTransaction(async tx => {
    const [route, generation, user] = await tx.getAll(owner, epoch, db.doc('users/'+uid));
    const prior = route.data();
    const held = {disputed:true,profiles:[]};
    if (prior?.recovery?.until <= Date.now()) delete prior.recovery;
    const status = garminStatus({reconnectRequired:true, connectionError:'GARMIN_RECONNECT_REQUIRED'});
    const activity = user.data()?.integrations?.garminActivity;
    if (!isDeepStrictEqual(prior,held) || generation.data()?.value !== expectedEpoch ||
        (!isDeepStrictEqual(activity,status) && !isDeepStrictEqual(activity,garminStatus(null)))) throw Error('Hold changed');
    for (const key of garminProfiles) {
      const [privateLink,lease] = await tx.getAll(db.doc('garminConnections/'+uid+'/profiles/'+key),
        db.doc('garminRefreshLeases/'+uid+'/profiles/'+key));
      if (privateLink.exists || lease.exists) throw Error('Connection not fenced');
    }
    tx.update(epoch, {value:expectedEpoch + 1});
    tx.set(owner,{...held,recovery:{uid,key:'garminActivity',epoch:expectedEpoch + 1,until}});
    return {until};
  });
}
