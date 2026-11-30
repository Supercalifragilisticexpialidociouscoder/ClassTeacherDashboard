import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),

  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  COOKIE_SECURE: bool.optional(),
  TRUST_PROXY: bool.default(false),
  LOGIN_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().positive().default(15),

  ACADEMIC_TIMEZONE: z.string().default('Asia/Kolkata'),

  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('./storage-data'),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool.default(false),
  SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),

  JOBS_ENABLED: bool.default(true),
  JOB_INTERVAL_SECONDS: z.coerce.number().int().min(15).default(300),

  WEB_DIST_DIR: z.string().optional(),
  // One-tap sign-in as any account, for local demos only. Refused in production.
  DEMO_LOGIN: bool.default(false),
});

export type Config = z.infer<typeof schema> & { cookieSecure: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const c = parsed.data;
  if (c.DEMO_LOGIN && c.NODE_ENV === 'production') {
    throw new Error('Invalid configuration: DEMO_LOGIN cannot be enabled when NODE_ENV=production');
  }
  if (c.STORAGE_DRIVER === 's3' && (!c.S3_BUCKET || !c.S3_REGION)) {
    throw new Error('Invalid configuration: STORAGE_DRIVER=s3 requires S3_BUCKET and S3_REGION');
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: c.ACADEMIC_TIMEZONE });
  } catch {
    throw new Error(`Invalid configuration: unknown ACADEMIC_TIMEZONE ${c.ACADEMIC_TIMEZONE}`);
  }
  return { ...c, cookieSecure: c.COOKIE_SECURE ?? c.NODE_ENV === 'production' };
}
