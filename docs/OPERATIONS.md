# Operations guide

## Requirements

* Node.js 22+
* PostgreSQL 15 or newer (the schema uses `UNIQUE NULLS NOT DISTINCT`; developed and tested on 16)
* Private file storage: a local directory on a persistent volume, or an S3-compatible bucket
* An HTTPS reverse proxy (nginx, Caddy, a cloud load balancer) in production

## Configuration

All settings are environment variables (see `.env.example`). Secrets are never committed.

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | Use `production` in production (enables secure cookies, HSTS and HTTPS upgrade headers) |
| `HOST`, `PORT` | `127.0.0.1`, `4000` | Bind address of the API |
| `DATABASE_URL` | — | Required. Use a dedicated database role that owns the schema |
| `DATABASE_POOL_MAX` | `10` | Per instance |
| `SESSION_TTL_HOURS` | `12` | Sliding session lifetime |
| `COOKIE_SECURE` | `true` in production | Only set `false` if you really serve plain HTTP |
| `TRUST_PROXY` | `false` | Set `true` behind a reverse proxy so client IPs and hosts are correct |
| `LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCK_MINUTES` | `5`, `15` | Account lockout |
| `ACADEMIC_TIMEZONE` | `Asia/Kolkata` | IANA name; display and date-input interpretation only |
| `STORAGE_DRIVER` | `local` | `local` or `s3` |
| `STORAGE_LOCAL_DIR` | `./storage-data` | Relative to the server working directory. Must **not** be web-served |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | — | For `s3`. Omit keys to use the SDK's default credential chain (instance roles) |
| `SIGNED_URL_TTL_SECONDS` | `60` | Lifetime of S3 presigned download URLs |
| `JOBS_ENABLED`, `JOB_INTERVAL_SECONDS` | `true`, `300` | Background jobs |
| `WEB_DIST_DIR` | — | e.g. `../web/dist`: the API also serves the built frontend |

Institution-wide policies (permitted file types, maximum upload size, maximum extension, maximum late penalty, file retention) are edited by administrators under **System settings** and stored in the database.

## First deployment

```bash
npm ci
npm run build                                  # builds web/dist and server/dist
cd server
NODE_ENV=production node --env-file=../.env dist/src/db/migrate-cli.js
NODE_ENV=production node --env-file=../.env dist/scripts/create-admin.js --email registrar@college.edu --name "Registrar Office"
NODE_ENV=production WEB_DIST_DIR=../web/dist node --env-file=../.env dist/src/index.js
```

`create-admin` prints a temporary password once; the administrator must change it at first sign-in. Then, in the UI: create departments and subjects, create classes, import each class roster (CSV), grant teacher/class-teacher/CR roles, and map teachers and CRs to subjects. Roster import returns temporary passwords for new accounts once, as a downloadable CSV, for secure distribution.

The API applies pending migrations on start (serialised with an advisory lock, so several instances can start together). Running `migrate-cli` first is still recommended so failures surface before traffic.

### Reverse proxy

Terminate TLS at the proxy, forward `Host` and `X-Forwarded-*`, and set `TRUST_PROXY=true`. Allow request bodies up to the configured maximum upload size (e.g. nginx `client_max_body_size 60m;`) and a generous body timeout for slow campus connections. The API sends its own security headers (CSP, frame denial, nosniff, HSTS when secure).

### Running more than one instance

* Background jobs and migrations are already guarded by PostgreSQL advisory locks.
* Sessions are in the database, so any instance can serve any request.
* Rate limits are in memory per instance; add per-IP limits at the proxy or move to a shared store.
* Use S3 storage (or a shared volume) so every instance sees the same files.

## Migrations

Migrations are plain SQL files in `server/migrations`, applied in filename order, each in its own transaction, and recorded in `schema_migrations`. Add new changes as a new file (`002_….sql`); never edit an applied migration.

## Backups and recovery

Back up **both** the database and the file storage; neither is useful alone.

**Database** — nightly logical backups plus WAL archiving if you need point-in-time recovery:

```bash
pg_dump --format=custom --file=classflow-$(date +%F).dump "$DATABASE_URL"
```

**Files** — local driver: snapshot or `rsync` the storage directory to another host after the database dump. S3: enable bucket versioning and a lifecycle rule, or replicate to a second bucket. Take the database backup first: a file without metadata is harmless, metadata without its file is not.

**Restore**

1. Stop the API.
2. Restore the database: `pg_restore --clean --if-exists --dbname="$DATABASE_URL" classflow-YYYY-MM-DD.dump`
3. Restore the storage directory or bucket from the same or a later point in time.
4. Start the API (pending migrations apply automatically) and check `GET /api/health`.
5. Spot-check integrity: every `files` row with status `stored`/`superseded` has a blob, and its SHA-256 matches the stored checksum.

Audit events are append-only in normal operation; restoring a backup is the only way they change, and a restore should itself be recorded in your change log.

## Retention and purging

Replaced question papers, earlier submission versions and removed reference files are kept with status `superseded` until their retention date (`file_retention_days`, default 730). To reclaim space:

```bash
cd server && node --env-file=../.env dist/scripts/purge-storage.js           # dry run
cd server && node --env-file=../.env dist/scripts/purge-storage.js --apply   # deletes eligible blobs
```

Only superseded files past retention are removed; current files never are. Metadata rows stay (marked `deleted`) so history, checksums and audit entries remain intact. Schedule the purge (e.g. monthly cron) once you are comfortable with the dry-run output.

## Monitoring

* `GET /api/health` returns 200 when the database and storage are reachable, 503 otherwise.
* Logs are JSON (pino) on stdout, with a request id per request; cookies and CSRF tokens are redacted. 500 responses include the request id for correlation.
* Administrator pages: **Storage** (usage, failed uploads — `storage_unavailable` entries indicate infrastructure problems) and **Audit log**.

## Email or push notifications (optional, not implemented)

Notifications are in-app only. To add email, deliver from the `notifications` table rather than from request handlers: a job selects new rows (e.g. add a `delivered_at` column), sends them through your SMTP/API provider and marks them delivered. Because each row is already deduplicated per user and event, retries cannot spam recipients. Keep in-app delivery as the source of truth.

## Security checklist

* [ ] `NODE_ENV=production`, HTTPS at the proxy, `TRUST_PROXY=true`
* [ ] Database role is not a superuser; backups are encrypted at rest
* [ ] Storage directory is outside any web root, or the S3 bucket blocks public access and has default encryption
* [ ] First administrator created with `create-admin`; temporary password changed
* [ ] Demo seed **not** run (it refuses `NODE_ENV=production`)
* [ ] Per-IP limits at the proxy for `/api/auth/login`
* [ ] Backups of database and storage scheduled and a restore rehearsed
