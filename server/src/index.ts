import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { migrate } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { startJobRunner } from './services/jobs.js';
import { createStorage } from './storage/index.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL, config.DATABASE_POOL_MAX);
const storage = createStorage(config);

await migrate(pool, (m) => console.log(`[migrate] ${m}`));
try {
  await storage.check();
} catch (err) {
  console.error(`[storage] ${storage.name} storage is not reachable: ${(err as Error).message}. Uploads will fail until it is fixed.`);
}

const app = await buildApp({ config, pool, storage });
const stopJobs = config.JOBS_ENABLED ? startJobRunner({ config, pool, storage }, app.log) : () => {};

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  stopJobs();
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: config.HOST, port: config.PORT });
