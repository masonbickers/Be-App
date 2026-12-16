import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';

export const garminProfiles = ['garmin', 'garminActivity', 'garminTraining'];

function profileKey(key) {
  if (!garminProfiles.includes(key)) throw new Error('Invalid Garmin profile');
  return key;
}

function identity(value) {
  return value == null ? '' : String(value).trim();
}

function activeRoute(route) {
  return route && (route.disputed === undefined || route.disputed === false) &&
    typeof route.uid === 'string' && route.uid.length > 0 &&
    Array.isArray(route.profiles) && route.profiles.length > 0 &&
    route.profiles.every(key => garminProfiles.includes(key));
}

function owns(route, uid, key) {
  return activeRoute(route) && route.uid === uid && route.profiles.includes(key);
}

export function garminStatus(integration) {
  return {
    connected: integration?.connected === true,
    reconnectRequired: integration?.reconnectRequired === true,
    connectionError: integration?.connectionError === 'GARMIN_RECONNECT_REQUIRED' ? integration.connectionError : null,
  };
}

function isSameGeneration(current, prior) {
  return current && current.generation === prior.generation && current.accessToken === prior.accessToken &&
    current.refreshToken === prior.refreshToken && current.accessSecret === prior.accessSecret &&
    current.connected === prior.connected;
}

export function garminConnections(db) {
  const user = uid => db.doc('users/' + uid);
  const connection = (uid, key) => db.doc(`garminConnections/${uid}/profiles/${profileKey(key)}`);
  const owner = id => db.doc('garminConnectionOwners/' + createHash('sha256').update(id).digest('hex'));
  const epoch = uid => db.doc('garminLinkEpochs/' + uid);
  const legacy = (profile, key) => profile.data()?.integrations?.[key] ?? null;

  function releaseRoute(tx, id, route) {
    if (route.recovered === true) tx.set(owner(id), { disputed:true, profiles:[] });
    else tx.delete(owner(id));
  }

  async function persist(tx, uid, key, current, replacement, freshEpoch) {
    const removedId = identity(current?.garminUserId);
    const linkedId = identity(replacement?.garminUserId);
    const ids = [...new Set([removedId, linkedId].filter(Boolean))];
    const snapshots = await Promise.all(ids.map(id => tx.get(owner(id))));
    const owners = new Map(ids.map((id, index) => [id, snapshots[index].data()]));
    // An ownerless reservation is a block, never a vacant routing slot.
    const route = owners.get(linkedId);
    const permit = route?.recovery;
    const recovering = route?.disputed === true && !route.uid &&
      Array.isArray(route.profiles) && !route.profiles.length &&
      permit?.uid === uid && permit.key === key && Number.isSafeInteger(freshEpoch) &&
      freshEpoch === permit.epoch && Number.isSafeInteger(permit.until) &&
      permit.until > Date.now() && permit.until <= Date.now() + 15 * 60_000 &&
      (current?.reconnectRequired === true && current.connected === false || isDeepStrictEqual(current,garminStatus(null))) &&
      replacement?.connected === true && replacement.accessToken && replacement.refreshToken;
    if (linkedId && route && !recovering && (!activeRoute(route) || route.uid !== uid)) {
      throw new Error('This Garmin account is already linked');
    }

    if (recovering) tx.set(epoch(uid), {value:freshEpoch + 1});
    if (removedId && removedId !== linkedId && owns(owners.get(removedId), uid, key)) {
      const profiles = owners.get(removedId).profiles.filter(profile => profile !== key);
      const old = owners.get(removedId);
      if (profiles.length) tx.set(owner(removedId), { ...old, profiles });
      else releaseRoute(tx, removedId, old);
    }
    if (linkedId) {
      const profiles = [...new Set([...(owners.get(linkedId)?.profiles ?? []), key])];
      tx.set(owner(linkedId), { uid, profiles, ...((recovering || route?.recovered) ? {recovered:true} : {}) });
    }
    if (!replacement) {
      tx.delete(connection(uid, key));
      return;
    }

    const next = { ...replacement, generation: (current?.generation ?? 0) + 1 };
    tx.set(connection(uid, key), next);
    // Replace only this profile map, including any legacy credential fields.
    tx.set(user(uid), { integrations: { [key]: garminStatus(next) } }, { mergeFields: ['integrations.' + key] });
  }

  return {
    async read(uid, keys, { allowLegacy = false } = {}) {
      const snapshots = await Promise.all(keys.map(key => connection(uid, key).get()));
      const old = allowLegacy && snapshots.some(snapshot => !snapshot.exists) ? await user(uid).get() : null;
      for (const [index, key] of keys.entries()) {
        const integration = snapshots[index].data() ?? (old ? legacy(old, key) : null);
        if (!integration) continue;
        const id = identity(integration.garminUserId);
        if (!id) return null;
        const route = (await owner(id).get()).data();
        if (owns(route, uid, key) || (!snapshots[index].exists && allowLegacy && !route)) return { key, integration };
        return null;
      }
      return null;
    },
    write(uid, key, integration, expected, { requireProfile = false, linkEpoch } = {}) {
      return db.runTransaction(async tx => {
        const [stored, profile] = await Promise.all([tx.get(connection(uid, key)), tx.get(user(uid))]);
        const current = stored.data() ?? legacy(profile, key);
        if (requireProfile && !profile.exists) return false;
        if (linkEpoch !== undefined && ((await tx.get(epoch(uid))).data()?.value ?? 0) !== linkEpoch) return false;
        if (expected) {
          const id = identity(current?.garminUserId);
          if (!stored.exists || !id || identity(integration?.garminUserId) !== id ||
              !isSameGeneration(current, expected) || !owns((await tx.get(owner(id))).data(), uid, key)) return false;
        }
        const freshEpoch = !expected && requireProfile && !stored.exists ? linkEpoch : undefined;
        await persist(tx, uid, key, current, integration, freshEpoch);
        return true;
      });
    },
    async withRefreshLease(uid, key, expected, refresh) {
      const lease = db.doc(`garminRefreshLeases/${uid}/profiles/${profileKey(key)}`);
      const nonce = randomUUID();
      const started = await db.runTransaction(async tx => {
        const [lock, stored] = await Promise.all([tx.get(lease), tx.get(connection(uid, key))]);
        const current = stored.data();
        const id = identity(current?.garminUserId);
        if (!id || !owns((await tx.get(owner(id))).data(), uid, key)) return null;
        const now = Date.now();
        if ((lock.data()?.expiresAt ?? 0) > now || !isSameGeneration(current, expected)) return false;
        tx.set(lease, { nonce, expiresAt: now + 60_000 });
        return true;
      });
      if (!started) return null;
      try {
        return await refresh();
      } finally {
        await db.runTransaction(async tx => {
          if ((await tx.get(lease)).data()?.nonce === nonce) tx.delete(lease);
        });
      }
    },
    // Maintenance-only. The verifier must attest the UID, profile, provider ID
    // and exact credential from independent trusted evidence. Never log its input.
    async transition(uid, key, { apply = false, verify } = {}) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) throw Error('Invalid account');
      profileKey(key);
      const ref = user(uid);
      const before = await ref.get();
      const original = legacy(before,key);
      const status = value => value && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).every(k => ['connected','reconnectRequired','connectionError'].includes(k));
      let proven = false;
      if (original && !status(original) && typeof verify === 'function' &&
          ['string','number'].includes(typeof original.garminUserId) && identity(original.garminUserId) &&
          typeof original.accessToken === 'string' && original.accessToken.length > 0) {
        try {
          proven = await verify({uid,key,providerId:identity(original.garminUserId),
            accessToken:original.accessToken,refreshToken:original.refreshToken,
            accessSecret:original.accessSecret}) === true;
        } catch { return 'verification_unavailable'; }
      }
      return db.runTransaction(async tx => {
        const [stored, profile, lock] = await Promise.all([tx.get(connection(uid,key)), tx.get(ref),
          tx.get(db.doc('garminRefreshLeases/'+uid+'/profiles/'+key))]);
        if (!profile.exists) return 'missing_profile';
        const value = legacy(profile,key);
        if (!isDeepStrictEqual(value,original) ||
            (before.updateTime && !before.updateTime.isEqual(profile.updateTime))) return 'retry_changed';
        if ((lock.data()?.expiresAt ?? 0) > Date.now()) return 'retry_refresh';
        // Migration only. A verified token cannot disambiguate two legacy claimants.
        const claimantId = identity((stored.exists ? stored.data() : value)?.garminUserId);
        for (const candidate of claimantId ? garminProfiles : []) {
          const field = 'integrations.' + candidate;
          const claims = await tx.get(db.collection('users').where(field+'.connected','==',true)
            .select(field+'.garminUserId'));
          if (claims.docs.some(doc => doc.id !== uid &&
              identity(legacy(doc,candidate)?.garminUserId) === claimantId)) {
            return 'review_routing';
          }
        }
        if (stored.exists) {
          const privateValue = stored.data();
          if (!isDeepStrictEqual(value,garminStatus(privateValue))) return 'private_conflict';
          const id = identity(privateValue.garminUserId);
          if (!id) return 'review_identity';
          const route = (await tx.get(owner(id))).data();
          return owns(route, uid, key) ? 'reconciled' : 'review_routing';
        }
        if (value == null || status(value)) return value?.connected ? 'missing_private' : 'absent';
        if (!proven || value.connected !== true || 'generation' in value) return 'review_identity';
        const route = (await tx.get(owner(identity(value.garminUserId)))).data();
        if (route && (!activeRoute(route) || route.uid !== uid)) return 'review_routing';
        if (apply !== true) return 'ready';
        await persist(tx,uid,key,null,value);
        return 'migrated';
      });
    },
    async linkEpoch(uid) {
      return (await epoch(uid).get()).data()?.value ?? 0;
    },
    disconnect(uid) {
      return db.runTransaction(async tx => {
        const ref = user(uid);
        const [profile, generation, ...stored] = await Promise.all([
          tx.get(ref), tx.get(epoch(uid)), ...garminProfiles.map(key => tx.get(connection(uid, key))),
        ]);
        if (!profile.exists) return;
        const current = garminProfiles.map((key, index) => stored[index].data() ?? legacy(profile, key));
        const ids = [...new Set(current.map(value => identity(value?.garminUserId)).filter(Boolean))];
        const owners = await Promise.all(ids.map(id => tx.get(owner(id))));
        for (const [index, id] of ids.entries()) {
          if (activeRoute(owners[index].data()) && owners[index].data().uid === uid) releaseRoute(tx, id, owners[index].data());
        }
        for (const key of garminProfiles) tx.delete(connection(uid, key));
        tx.set(epoch(uid), { value: (generation.data()?.value ?? 0) + 1 });
        tx.set(ref, { integrations: Object.fromEntries(garminProfiles.map(key => [key, garminStatus(null)])) },
          { mergeFields: garminProfiles.map(key => 'integrations.' + key) });
      });
    },
    async remove(uid) {
      for (const key of garminProfiles) {
        await db.runTransaction(async tx => {
          const stored = await tx.get(connection(uid, key));
          if (stored.exists) await persist(tx, uid, key, stored.data(), null);
        });
      }
    },
    async findOwner(id, keys, tx) {
      if (!identity(id)) return null;
      const ref = owner(identity(id));
      const link = (await (tx ? tx.get(ref) : ref.get())).data();
      if (!activeRoute(link)) return null;
      return keys ? (link?.profiles?.some(key => keys.includes(key)) ? link.uid : null) : link ?? null;
    },
  };
}
