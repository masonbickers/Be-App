import express from 'express';
import { FitnessError } from '../lib/fitness/access.js';

export const widgetBearer = req => /^Bearer ([^\s]+)$/i.exec(req.get('authorization') ?? '')?.[1];

export function widgetHandler(action) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      return res.json(await action(widgetBearer(req), req) ?? { ok: true });
    } catch (error) {
      if (error instanceof FitnessError) return res.status(error.status).json({ code: error.code });
      if (error.code === 'auth/user-not-found') return res.status(401).json({ code: 'widget_session_invalid' });
      console.error(JSON.stringify({ event: 'nutrition_widget_request_failed' }));
      return res.status(503).json({ code: 'service_unavailable' });
    }
  };
}

export function nutritionWidgetRouter(widget, verify) {
  const router = express.Router();
  router.use(express.json({ limit: '2kb' }));
  router.post('/session', widgetHandler(async (token, req) => {
    const claims = await verify(token);
    return widget.issue(claims.uid, req.body?.installation, claims.auth_time);
  }));
  router.get('/snapshot', widgetHandler(token => widget.fetch(token)));
  router.put('/registration', widgetHandler((token, req) => widget.register(token, req.body?.token)));
  router.delete('/session', widgetHandler(token => widget.revoke(token)));
  return router;
}
