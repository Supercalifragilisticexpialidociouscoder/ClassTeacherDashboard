/**
 * Removes stored file contents that are no longer required.
 *
 *   npm run storage:purge              dry run: list what would be removed
 *   npm run storage:purge -- --apply   remove the blobs
 *
 * Only superseded versions (replaced question papers, earlier submission versions, removed
 * reference files) whose retention date has passed are eligible. Current files are never touched.
 * The metadata row is kept and marked deleted, so version history, checksums and the audit trail
 * still show that the file existed.
 */
import { loadConfig } from '../src/config.js';
import { createPool, many } from '../src/db/pool.js';
import { SYSTEM_ACTOR, audit } from '../src/services/audit.js';
import { createStorage } from '../src/storage/index.js';

const apply = process.argv.includes('--apply');
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const storage = createStorage(config);

try {
  const candidates = await many(pool, `
    SELECT id, storage_key, safe_name, size_bytes, purpose, retain_until
      FROM files
     WHERE status = 'superseded' AND retain_until IS NOT NULL AND retain_until < now()
     ORDER BY retain_until`);
  const bytes = candidates.reduce((n, f) => n + Number(f.size_bytes), 0);
  console.log(`${candidates.length} file(s), ${(bytes / 1024 / 1024).toFixed(1)} MB eligible for purge.`);
  for (const f of candidates) console.log(`  ${f.retain_until.toISOString().slice(0, 10)}  ${f.purpose.padEnd(15)} ${f.safe_name}`);
  if (!apply) {
    console.log('Dry run. Re-run with --apply to delete these blobs.');
  } else {
    let removed = 0;
    for (const f of candidates) {
      try {
        await storage.remove(f.storage_key);
      } catch (err) {
        console.error(`  failed to remove ${f.id}: ${(err as Error).message}`);
        continue;
      }
      await pool.query(`UPDATE files SET status = 'deleted', deleted_at = now() WHERE id = $1 AND status = 'superseded'`, [f.id]);
      removed++;
    }
    await audit(pool, SYSTEM_ACTOR, { action: 'storage.purged', entityType: 'system', summary: `Purged ${removed} superseded file(s) past retention` });
    console.log(`Removed ${removed} file(s).`);
  }
} finally {
  await pool.end();
}
