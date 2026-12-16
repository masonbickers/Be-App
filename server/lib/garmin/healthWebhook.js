// Each stress interval has its own summary ID; retries overwrite only that interval.
export function createHealthWebhookHandler(kind, { findUser, hold, save, timestamp, logError = console.error }) {
  if (!['hrv', 'stressDetails'].includes(kind)) throw new Error('Unsupported health summary');
  return async (req, res) => {
    const payload = req.body?.payload || req.body?.body || req.body || {};
    if (payload.test === true || payload.type === 'test') return res.status(200).json({ ok: true, test: true });
    const items = payload[kind];
    if (!Array.isArray(items)) return res.status(400).json({ error: 'invalid_health_payload' });
    for (const item of items) {
      const date = item?.calendarDate;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') ||
          !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
          new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date ||
          typeof item.userId !== 'string' || !item.userId ||
          typeof item.summaryId !== 'string' || !/^[a-zA-Z0-9_-]{1,300}$/.test(item.summaryId)) {
        return res.status(400).json({ error: 'invalid_health_summary' });
      }
    }
    try {
      const users = new Map();
      let saved = 0, held = 0, unresolved = false;
      for (const item of items) {
        if (!users.has(item.userId)) users.set(item.userId, await findUser(item.userId));
      }
      for (const item of items) {
        if (!users.get(item.userId)) {
          if (await hold?.(kind, item)) held++;
          else unresolved = true;
          continue;
        }
        const outcome = await save(users.get(item.userId), `garmin_${kind}_${item.summaryId}`, {
          kind, date: item.calendarDate, garminUserId: item.userId,
          updatedAt: timestamp(), data: item,
        });
        if (outcome === "held") held++;
        else if (outcome !== "duplicate") saved++;
      }
      if (unresolved) return res.status(503).json({ error: 'health_user_not_linked' });
      return res.status(200).json({ ok: true, saved, held });
    } catch (error) {
      logError('[garmin-webhook] health delivery failed');
      return res.status(503).json({ error: 'health_delivery_failed' });
    }
  };
}
