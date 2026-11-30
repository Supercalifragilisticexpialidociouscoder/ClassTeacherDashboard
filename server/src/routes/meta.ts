import type { FastifyInstance } from 'fastify';

export async function metaRoutes(app: FastifyInstance) {
  const { config, pool, storage } = app.deps;

  app.get('/config', async () => ({
    product: 'ClassFlow',
    academicTimezone: config.ACADEMIC_TIMEZONE,
    notificationDelivery: 'in-app (polled every 60 seconds)',
    demoLogin: config.DEMO_LOGIN,
  }));

  app.get('/health', async (_req, reply) => {
    const checks: Record<string, string> = {};
    try {
      await pool.query('SELECT 1');
      checks.database = 'ok';
    } catch {
      checks.database = 'unavailable';
    }
    try {
      await storage.check();
      checks.storage = 'ok';
    } catch {
      checks.storage = 'unavailable';
    }
    const healthy = Object.values(checks).every((v) => v === 'ok');
    return reply.status(healthy ? 200 : 503).send({ status: healthy ? 'ok' : 'degraded', checks });
  });
}
