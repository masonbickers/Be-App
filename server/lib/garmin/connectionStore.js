import { createHash, randomUUID } from 'node:crypto';

export const garminProfiles = ['garmin', 'garminActivity', 'garminTraining'];

function profileKey(key) {
  if (!garminProfiles.includes(key)) throw new Error('Invalid Garmin profile');
  return key;
}

function identity(value) {
  return value == null ? '' : String(value).trim();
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

  async function persist(tx, uid, key, current, replacement) {
    const removedId = identity(current?.garminUserId);
    const linkedId = identity(replacement?.garminUserId);
    const ids = [...new Set([removedId, linkedId].filter(Boolean))];
    const snapshots = await Promise.all(ids.map(id => tx.get(owner(id))));
    const owners = new Map(ids.map((id, index) => [id, snapshots[index].data()]));
    if (linkedId && owners.get(linkedId)?.uid && owners.get(linkedId).uid !== uid) {
      throw new Error('This Garmin account is already linked');
    }

    if (removedId && removedId !== linkedId && owners.get(removedId)?.uid === uid) {
      const profiles = owners.get(removedId).profiles.filter(profile => profile !== key);
      if (profiles.length) tx.set(owner(removedId), { uid, profiles });
      else tx.delete(owner(removedId));
    }
    if (linkedId) {
      const profiles = [...new Set([...(owners.get(linkedId)?.profiles ?? []), key])];
      tx.set(owner(linkedId), { uid, profiles });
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
    async read(uid, keys, { allowLegacy = true } = {}) {
      const snapshots = await Promise.all(keys.map(key => connection(uid, key).get()));
      const old = allowLegacy && snapshots.some(snapshot => !snapshot.exists) ? await user(uid).get() : null;
      for (const [index, key] of keys.entries()) {
        const integration = snapshots[index].data() ?? (old ? legacy(old, key) : null);
        if (integration) return { key, integration };
      }
      return null;
    },
    write(uid, key, integration, expected, { requireProfile = false, linkEpoch } = {}) {
      return db.runTransaction(async tx => {
        const [stored, profile] = await Promise.all([tx.get(connection(uid, key)), tx.get(user(uid))]);
        const current = stored.data() ?? legacy(profile, key);
        if (requireProfile && !profile.exists) return false;
        if (linkEpoch !== undefined && ((await tx.get(epoch(uid))).data()?.value ?? 0) !== linkEpoch) return false;
        if (expected && !isSameGeneration(current, expected)) return false;
        await persist(tx, uid, key, current, integration);
        return true;
      });
    },
    async withRefreshLease(uid, key, expected, refresh) {
      const lease = db.doc(`garminRefreshLeases/${uid}/profiles/${profileKey(key)}`);
      const nonce = randomUUID();
      const started = await db.runTransaction(async tx => {
        const [lock, stored, profile] = await Promise.all([tx.get(lease), tx.get(connection(uid, key)), tx.get(user(uid))]);
        const current = stored.data() ?? legacy(profile, key);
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
    migrate(uid, key) {
      return db.runTransaction(async tx => {
        const [stored, profile] = await Promise.all([tx.get(connection(uid, key)), tx.get(user(uid))]);
        const old = legacy(profile, key);
        if (stored.exists || !old) return false;
        await persist(tx, uid, key, old, old);
        return true;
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
          if (owners[index].data()?.uid === uid) tx.delete(owner(id));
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
    async findOwner(id, keys) {
      if (!identity(id)) return null;
      const link = (await owner(identity(id)).get()).data();
      return keys ? (link?.profiles?.some(key => keys.includes(key)) ? link.uid : null) : link ?? null;
    },
  };
}
