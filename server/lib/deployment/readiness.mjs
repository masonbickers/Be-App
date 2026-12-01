import { FieldValue } from 'firebase-admin/firestore';

export function createReadiness({ validate, probes, ttlMs = 30000, timeoutMs = 5000 }) {
  let cache, expires = 0, pending;
  return async function ready() {
    if (cache && Date.now() < expires) return cache;
    if (pending) return pending;
    pending = (async () => {
      const checks = { configuration: false };
      try { validate(); checks.configuration = true; } catch { /* Never expose configuration or credentials. */ }
      if (checks.configuration) await Promise.all(Object.entries(probes).map(async ([key, probe]) => {
        let timer;
        try {
          await Promise.race([Promise.resolve().then(probe), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Readiness timeout')), timeoutMs); })]);
          checks[key] = true;
        } catch { checks[key] = false; }
        finally { clearTimeout(timer); }
      }));
      cache = { ok: Object.values(checks).every(Boolean), checks };
      expires = Date.now() + (cache.ok ? ttlMs : Math.min(ttlMs, 5000));
      return cache;
    })();
    try { return await pending; } finally { pending = null; }
  };
}

export function firebaseReadinessProbes({ db, bucket, v2Enabled = true, recallEnabled = false, attachmentsEnabled = false }) {
  return {
    firebase: async () => { await db.doc('_deployment/readiness').get(); },
    ...(bucket || attachmentsEnabled ? { bucket: async () => { if (!bucket) throw new Error('Missing bucket'); await bucket.getMetadata(); } } : {}),
    ...(v2Enabled ? { indexes: async () => {
      const jobs = db.collectionGroup('coachJobs').where('status', 'in', ['pending', 'running']).where('availableAt', '<=', new Date()).orderBy('availableAt').limit(1).get();
      const temporary = db.collectionGroup('coachOperations').where('temporary', '==', true).where('status', 'in', ['preview', 'stale', 'failed', 'handoff']).where('expiresAt', '<=', new Date()).orderBy('expiresAt').limit(1).get();
      const queries = [jobs, temporary];
      if (attachmentsEnabled) queries.push(db.collectionGroup('coachAttachments').where('expiresAt', '<=', Date.now()).orderBy('expiresAt').limit(1).get());
      if (recallEnabled) queries.push(db.collection('users').doc('coachReadinessProbe').collection('coachRecall').where('status', '==', 'active').findNearest({ vectorField: 'embedding', queryVector: FieldValue.vector([1, ...Array(1535).fill(0)]), limit: 1, distanceMeasure: 'COSINE' }).get());
      await Promise.all(queries);
    } } : {}),
  };
}
