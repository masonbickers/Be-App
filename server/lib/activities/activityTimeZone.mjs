import { AsyncLocalStorage } from 'node:async_hooks';
import { TZDate } from '@date-fns/tz';
import { configureModelDate } from '../../../src/lib/profile/modelDate.js';
const context = new AsyncLocalStorage();
configureModelDate((...args) => {
  const zone = context.getStore();
  if (!zone) return new globalThis.Date(...args);
  // ISO wall-clock strings without an offset follow local Date semantics.
  // TZDate's string constructor otherwise parses them in the server's zone.
  const local = args.length === 1 && typeof args[0] === 'string' &&
    args[0].match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
  if (local) return new TZDate(Number(local[1]), Number(local[2]) - 1, Number(local[3]),
    Number(local[4]), Number(local[5]), Number(local[6] || 0), Number((local[7] || '').padEnd(3, '0')), zone);
  return new TZDate(...(args.length ? args : [Date.now()]), zone);
});
export function inActivityTimeZone(zone = 'UTC', fn) {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }).format(); }
  catch { throw Object.assign(Error('Invalid time zone'), { status: 400 }); }
  return context.run(zone, fn);
}
