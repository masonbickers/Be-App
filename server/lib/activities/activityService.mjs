import { prepareProgressActivities } from '../../../src/lib/profile/youProgressModel.js';
import { buildYouProgressView } from '../../../src/lib/profile/youProgressView.mjs';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { inActivityTimeZone } from './activityTimeZone.mjs';
import { ModelDate } from '../../../src/lib/profile/modelDate.js';
import { normalizeYouHistory } from '../../../src/lib/profile/normalizeYouHistory.js';
import { deriveRecentActivities } from '../../../src/lib/profile/youProfileModel.js';
import { buildActivityFeed, pickActivityRouteCoordinates } from '../../../src/lib/profile/youDashboardModel.js';
import { filterYouActivities } from '../../../src/lib/profile/youPageModel.js';

const fail = (status, message) => Object.assign(Error(message), { status });
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const compact = value => {
  if (Array.isArray(value)) return value.map(compact);
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (!value || typeof value !== 'object' || value instanceof globalThis.Date) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !['samples', 'streams', 'laps', 'trackPoints', 'splits', 'detailedPolyline'].includes(key))
    .map(([key, item]) => [key, compact(item)]));
};
export function createActivityService({ readHistory, readRevision, now = Date.now }) {
  const cache = new Map();
  async function snapshot(uid, force = false, attempt = 0) {
    if (attempt > 3) throw fail(503, 'Activity history is changing. Please retry.');
    const revision = await readRevision(uid);
    let entry = cache.get(uid);
    if (entry?.pending) {
      const forceAgain = force && !entry.forced;
      await entry.pending;
      return forceAgain || entry.sourceRevision !== revision ? snapshot(uid, forceAgain, attempt + 1) : entry.value;
    }
    if (!force && entry?.value && entry.sourceRevision === revision && (revision != null || now() - entry.at < 60000)) return entry.value;
    entry ||= {};
    cache.set(uid, entry);
    entry.forced = force;
    entry.pending = readHistory(uid).then(async history => {
      if (await readRevision(uid) !== revision) {
        entry.pending = null;
        return snapshot(uid, true, attempt + 1);
      }
      entry.value = { sources: history.sources, normalized: new Map(), revision: history.revision, views: new Map() };
      entry.sourceRevision = revision;
      entry.at = now();
      if (cache.size > 20) for (const [key, other] of cache) {
        if (key !== uid && !other.pending) cache.delete(key);
        if (cache.size <= 20) break;
      }
      return entry.value;
    }).finally(() => { entry.pending = null; });
    return entry.pending;
  }
  function normalized(state, zone) {
    if (!state.normalized.has(zone)) state.normalized.set(zone, normalizeYouHistory(state.sources));
    return state.normalized.get(zone);
  }
  async function feed(uid, { cursor, search = '', sport = 'all', photos = false, timeZone = 'UTC', force = false } = {}) {
    const state = await snapshot(uid, force);
    return inActivityTimeZone(timeZone, () => {
      const key = hash([uid, search, sport, Boolean(photos), timeZone]);
      let after = 0;
      if (cursor) {
        let decoded;
        try { decoded = JSON.parse(Buffer.from(String(cursor), 'base64url').toString()); } catch { throw fail(400, 'Invalid activity cursor'); }
        if (decoded.key !== key || !Number.isSafeInteger(decoded.offset) || decoded.offset < 0) throw fail(400, 'Invalid activity cursor');
        if (decoded.revision !== state.revision) throw fail(409, 'Activity history changed. Refresh the list.');
        after = decoded.offset;
      }
      const recent = deriveRecentActivities(normalized(state, timeZone));
      const display = buildActivityFeed(recent, []);
      const matching = new Set(filterYouActivities(display, sport, search).filter(row => !photos || row.photoUrls?.length)
        .map(row => `${row.detailSource}:${row.detailId}`));
      const selected = recent.filter(row => matching.has(`${row.detailSource || row.source}:${row.id}`));
      const items = selected.slice(after, after + 50).map(row => {
        const points = pickActivityRouteCoordinates(row);
        const routeCoordinates = points.length <= 128 ? points : Array.from({ length: 128 }, (_, i) => points[Math.round(i * (points.length - 1) / 127)]);
        return compact({ ...row, routeCoordinates });
      });
      const nextCursor = after + items.length < selected.length ? Buffer.from(JSON.stringify({ key, revision: state.revision, offset: after + items.length })).toString('base64url') : null;
      return { items, total: selected.length, nextCursor, revision: state.revision };
    });
  }
  async function progress(uid, options = {}) {
    const state = await snapshot(uid, options.force);
    const zone = options.timeZone || 'UTC';
    const weekOffset = Math.max(-1200, Math.min(0, Math.trunc(Number(options.weekOffset) || 0)));
    const monthOffset = Math.max(-1200, Math.min(0, Math.trunc(options.monthOffset == null ? -1 : Number(options.monthOffset) || 0)));
    const key = hash([zone, weekOffset, monthOffset, options.homeData || {}, Math.floor((options.now || now()) / 60000)]);
    if (state.views.has(key)) return state.views.get(key);
    return inActivityTimeZone(zone, () => {
      const date = new ModelDate(options.now || now());
      const history = normalized(state, zone);
      const calculationActivities = prepareProgressActivities(history).map(row => Object.fromEntries(Object.entries(row)
        .filter(([field, value]) => typeof value !== 'object' || ['best_efforts','bestEfforts'].includes(field))));
      const result = compact({ ...buildYouProgressView(calculationActivities, { ...options, now:date.getTime(), weekOffset, monthOffset, revision:state.revision }),
        calculationVersion:1, calculationActivities });
      state.views.set(key, result);
      while (state.views.size > 12) state.views.delete(state.views.keys().next().value);
      return result;
    });
  }
  async function garminDay(uid, day, timeZone) {
    const state = await snapshot(uid);
    const date = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return inActivityTimeZone(timeZone, () => {
      const { garminActivities, garmin_activities } = state.sources;
      return prepareProgressActivities(normalizeYouHistory({ garminActivities, garmin_activities }))
        .filter(row => date.format(row.ms) === day)
        .map(row => ({ id: 'garmin:' + row.activityId, source: 'garmin', title: row.title, day,
          time: time.format(row.ms), durationMinutes: row.hasRecordedDuration ? row.seconds / 60 : null,
          distanceKm: row.hasRecordedDistance ? row.km : null, activeKcal: row.calories > 0 ? row.calories : null }));
    });
  }
  return { feed, progress, garminDay };
}
