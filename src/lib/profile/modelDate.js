// Native dates in the app; the server installs an async-context-aware factory
// once at startup so the same pure models use the requesting user's timezone.
let factory = (...args) => new globalThis.Date(...args);
export function configureModelDate(next) { factory = next; }
export class ModelDate extends globalThis.Date {
  constructor(...args) { super(0); return factory(...args); }
  static [Symbol.hasInstance](value) { return value instanceof globalThis.Date; }
}
