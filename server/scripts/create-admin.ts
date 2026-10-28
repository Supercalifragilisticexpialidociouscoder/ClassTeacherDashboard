/**
 * Creates (or re-enables) an administrator account. Use it once after the first deployment.
 *
 *   npm run create-admin -- --email registrar@college.edu --name "Registrar Office"
 *
 * A random temporary password is printed once; the administrator must change it at first sign-in.
 */
import { randomBytes } from 'node:crypto';
import { hashPassword } from '../src/auth/password.js';
import { loadConfig } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { createPool, one, tx } from '../src/db/pool.js';
import { SYSTEM_ACTOR, audit } from '../src/services/audit.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const email = arg('email')?.trim().toLowerCase();
const name = arg('name')?.trim();
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name || name.length < 2) {
  console.error('Usage: npm run create-admin -- --email <email> --name "<full name>"');
  process.exit(1);
}

const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
try {
  await migrate(pool);
  const password = `${randomBytes(12).toString('base64url')}-${Math.floor(10 + Math.random() * 89)}`;
  const hash = await hashPassword(password);
  const existed = await tx(pool, async (c) => {
    const found = await one(c, 'SELECT id FROM users WHERE email = $1', [email]);
    const id = found
      ? (await one(c, `UPDATE users SET password_hash = $2, must_change_password = true, is_active = true, locked_until = NULL, failed_login_count = 0 WHERE id = $1 RETURNING id`, [found.id, hash])).id
      : (await one(c, `INSERT INTO users (email, full_name, password_hash, must_change_password) VALUES ($1, $2, $3, true) RETURNING id`, [email, name, hash])).id;
    await c.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, [id]);
    await c.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
    await audit(c, SYSTEM_ACTOR, { action: 'user.admin_bootstrapped', entityType: 'user', entityId: id, summary: `Administrator access ${found ? 're-issued' : 'created'} for ${email} from the command line` });
    return !!found;
  });
  console.log(`${existed ? 'Updated' : 'Created'} administrator ${email}.`);
  console.log(`Temporary password (shown once): ${password}`);
} finally {
  await pool.end();
}
