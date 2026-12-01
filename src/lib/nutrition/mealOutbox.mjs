export const nativeMealFields = ['title', 'mealType', 'calories', 'protein', 'carbs', 'fat', 'fibre', 'sugar', 'sodium',
  'servingText', 'notes', 'source', 'dateKey', 'brand', 'barcode', 'spokenText'];

export function mealBaseline(row) {
  return JSON.stringify([
    ...nativeMealFields.map(key => row[key] ?? null),
    row.trainerVersion ?? null,
    row.date?.seconds ?? (row.date instanceof Date ? Math.floor(+row.date / 1000) : null),
    row.date?.nanoseconds ?? (row.date instanceof Date ? (+row.date % 1000) * 1e6 : null),
    row.updatedAt?.seconds ?? (row.updatedAt instanceof Date ? Math.floor(+row.updatedAt / 1000) : null),
    row.updatedAt?.nanoseconds ?? (row.updatedAt instanceof Date ? (+row.updatedAt % 1000) * 1e6 : null),
  ]);
}

export function createMealOutbox({ storage, currentUid, send, onResult = () => {} }) {
  const flights = new Map();
  const retryAt = new Map();
  let tail = Promise.resolve();
  const key = uid => 'be:meal-outbox:v1:' + encodeURIComponent(uid);
  const read = async uid => JSON.parse(await storage.getItem(key(uid)) || '[]');
  function edit(uid, transform) {
    const next = tail.catch(() => {}).then(async () => {
      const before = await read(uid);
      const after = transform(before);
      await storage.setItem(key(uid), JSON.stringify(after));
    });
    tail = next;
    return next;
  }

  async function enqueue(uid, command) {
    if (currentUid() !== uid || !uid) throw Error('Sign in again to save your meal.');
    await edit(uid, rows => {
      if (currentUid() !== uid) throw Error('Sign in again to save your meal.');
      const existing = rows.find(row => row.command.requestId === command.requestId);
      if (existing) {
        if (JSON.stringify(existing.command) !== JSON.stringify(command)) throw Error('This meal already has a pending change.');
        return rows;
      }
      if (rows.length >= 100) throw Error('The meal queue is full. Reconnect to sync your meals.');
      return [...rows, { command }];
    });
  }

  async function flush(uid) {
    if (!uid || currentUid() !== uid || (retryAt.get(uid) ?? 0) > Date.now()) return [];
    if (flights.has(uid)) return flights.get(uid);
    const flight = (async () => {
      const terminals = [];
      const rows = await read(uid);
      for (const { command, terminal } of rows) {
        if (currentUid() !== uid) break;
        if (terminal) continue;
        let failure;
        try { await send(command, uid); }
        catch (error) {
          if (![400, 404, 409, 422].includes(error.status) || ['enrollment_changed', 'legacy_writes_enabled'].includes(error.code)) {
            retryAt.set(uid, Date.now() + 5000);
            break;
          }
          failure = error.code || 'meal_change_failed';
        }
        await edit(uid, pending => pending.flatMap(row => {
          if (row.command.requestId !== command.requestId) return [row];
          return failure ? [{ ...row, terminal: failure }] : [];
        }));
        if (failure) terminals.push({ ...command, failure });
        if (currentUid() === uid) onResult({ uid, failure });
      }
      return terminals;
    })();
    flights.set(uid, flight);
    try { return await flight; }
    finally { flights.delete(uid); }
  }

  async function dismissConflicts(uid, requestIds) {
    if (currentUid() !== uid) return;
    await edit(uid, rows => rows.filter(row => !row.terminal || !requestIds.includes(row.command.requestId)));
  }

  return { enqueue, flush, dismissConflicts, conflicts: async uid => currentUid() === uid ? (await read(uid)).filter(row => row.terminal) : [] };
}
