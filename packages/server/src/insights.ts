import type { FastifyInstance } from 'fastify';
import { Store, validBatch, VIEW_NAMES } from '@ga/core';

export function registerInsights(app: FastifyInstance, dbPath: string) {
  function using<T>(fn: (store: Store) => T) {
    const store = new Store(dbPath);
    try { return fn(store); } finally { store.close(); }
  }

  app.post<{ Body: { events?: unknown; view?: string } }>('/api/v1/track', { bodyLimit: 8192 }, async (req, reply) => {
    const body = req.body;
    if (typeof body?.view === 'string' && VIEW_NAMES.includes(body.view) && Object.keys(body).length === 1) {
      using(s => s.trackView(body.view!)); // 兼容未刷新的旧页面
    } else if (validBatch(body?.events) && Object.keys(body).length === 1) {
      const events = body.events;
      using(s => s.trackMetrics(events));
    } else return reply.code(400).send({ ok: false });
    return { ok: true };
  });
  app.get('/api/v1/views', async () => using(s => ({ items: s.viewStats() })));
  app.get<{ Querystring: { days?: string } }>('/api/v1/insights', async req =>
    using(s => s.insights(req.query.days === '30' ? 30 : 7)));
  app.put<{ Body: { enabled?: boolean } }>('/api/v1/insights', async (req, reply) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') return reply.code(400).send({ ok: false });
    using(s => s.setSetting('metrics_disabled', enabled ? null : '1'));
    return { enabled };
  });
  app.delete('/api/v1/insights', async () => {
    using(s => s.clearMetrics());
    return { ok: true };
  });
}
