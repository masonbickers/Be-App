import { Buffer } from 'node:buffer';
import { createHash, timingSafeEqual } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest();

export function createGarminWebhookGuard(env) {
  const user = env.GARMIN_WEBHOOK_BASIC_USER;
  const password = env.GARMIN_WEBHOOK_BASIC_PASSWORD;
  const expected = typeof user === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(user) &&
    typeof password === 'string' && /^[\x21-\x7e]{24,200}$/.test(password)
    ? digest(Buffer.from(user + ':' + password).toString('base64')) : null;
  return (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!expected) return res.status(503).json({ error: 'webhook_unavailable' });
    const header = req.get('authorization') || '';
    const credential = /^Basic ([A-Za-z0-9+/]{1,420}={0,2})$/i.exec(header)?.[1];
    if (!credential || !timingSafeEqual(expected, digest(credential))) {
      return res.set('WWW-Authenticate', 'Basic realm="Garmin webhook"').status(401).json({ error: 'unauthorized' });
    }
    delete req.headers?.authorization;
    return next();
  };
}
