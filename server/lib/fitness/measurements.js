export function canonicalMeasurements(db, uid, zone) {
  const weights = db.collection('users/' + uid + '/weights');
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return async () => {
    const dated = await weights.orderBy('date', 'desc').limit(30).get();
    const rows = dated.empty ? await weights.orderBy('createdAt', 'desc').limit(30).get() : dated;
    return rows.docs.flatMap(doc => {
      const data = doc.data();
      const value = [data.weight, data.value, data.weightKg]
        .map(value => typeof value === 'string' && value.trim() ? Number(value) : value)
        .find(value => Number.isFinite(value) && value > 0);
      const stamp = data.date ?? data.createdAt;
      const date = stamp?.toDate?.() ?? (typeof stamp === 'string' ? new Date(stamp) : null);
      if (!value || !Number.isFinite(date?.getTime())) return [];
      return [{ id: doc.id, day: calendar.format(date), weightKg: value, waistCm: null, bodyFatPct: null }];
    });
  };
}
