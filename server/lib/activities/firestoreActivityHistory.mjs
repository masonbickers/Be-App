import { createHash } from 'node:crypto';
import { ACTIVITY_COLLECTIONS } from '../../../src/lib/activities/activityIndex.mjs';
export function firestoreActivityHistory(db, { sources = ACTIVITY_COLLECTIONS } = {}) {
  return {
    readRevision: async uid => {
      const state = await db.doc(`users/${uid}/activityReadModels/state`).get();
      return state.exists ? state.data().revision ?? null : null;
    },
    readHistory: async uid => {
      const digest = createHash('sha256');
      const entries = await Promise.all(sources.map(async source => {
        const records = [];
        let cursor = null;
        do {
          let query = db.collection(`users/${uid}/${source}`).orderBy('__name__', 'asc').limit(200);
          if (cursor) query = query.startAfter(cursor);
          const page = await query.get();
          records.push(...page.docs.map(document => ({ id: document.id, data: document.data(), version: document.updateTime?.toMillis?.() || 0 })));
          if (page.size < 200) break;
          cursor = page.docs.at(-1);
        } while (true);
        return [source, records];
      }));
      // Hash after concurrent reads finish: revision must not depend on arrival order.
      for (const [source, records] of entries) for (const row of records) digest.update(`${source}:${row.id}:${row.version};`);
      return { sources: Object.fromEntries(entries), revision: digest.digest('hex') };
    },
  };
}
