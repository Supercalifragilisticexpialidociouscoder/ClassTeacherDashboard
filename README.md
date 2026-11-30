# ClassFlow

College academic workflow system for students, class representatives, subject teachers, class teachers and administrators:

* **PPT studio** — individual or group presentations; automatic, student-choice or hybrid topic allocation from the real class roster, with preview, editing, versioned publication and shared group submissions.
* **Assignments and observation records** — question-paper PDFs downloaded by students, physical hand-in recorded by CRs (who and when), CR verification of records, teacher review.
* **Lab practicals** (merged from LabTrack) — the teacher publishes a practical as steps with expected output; each student attaches screenshots to every step (compressed in the browser, up to 3 per step), ticks it and submits; the teacher verifies step by step and approves with marks or sends it back with notes.
* **Deadlines** — original/effective deadline, audited extensions, late penalties, final cutoff, all enforced on the server clock.
* **Grading** — draft → reviewed → finalized, finalize permissions per teacher, audited corrections; finalized marks are protected by a database trigger. **Marks are visible to teachers only**: no student, class representatives included, can see or finalize them through any page or API.
* **Notifications, reports (CSV), private file storage and an append-only audit log.**

**Stack:** TypeScript · Fastify 5 · PostgreSQL 15+ (raw SQL migrations) · React 19 + Vite · private storage (local directory or S3-compatible).

## Documentation

* [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — design, data model, lifecycles, allocation and deadline rules
* [docs/PERMISSIONS.md](docs/PERMISSIONS.md) — roles, scopes and the permission matrix
* [docs/OPERATIONS.md](docs/OPERATIONS.md) — configuration, deployment, migrations, backups and recovery, retention, monitoring

## Run locally

Requires Node.js 22+ and PostgreSQL 15+.

```bash
cp .env.example .env
createdb classflow
createdb classflow_test
npm install
npm run seed -- --reset
npm run dev
```

Open http://localhost:5173. The API runs on port 4000; Vite proxies `/api` to it.

**Demo sign-in.** Set `DEMO_LOGIN=true` in `.env` (it is off in `.env.example`) and the sign-in page shows every account, grouped as staff, class representatives and students: one tap signs you in, no password. It is for local demos only — the server refuses to start with `DEMO_LOGIN=true` and `NODE_ENV=production`, the endpoints don't exist when it's off, and every demo sign-in is written to the audit log.

`npm run seed -- --reset` wipes the development database and loads demo data through the real API: 2 classes, 154 students, 5 teachers, 3 CRs and 8 tasks in different states. Every demo account uses the password `ClassFlow@2026`. The seed refuses to run with `NODE_ENV=production`.

| Account | Role |
|---|---|
| `admin@classflow.local` | Administrator |
| `anitha.rao@classflow.local` | Subject teacher (CS502) and class teacher of CSE-A |
| `rakesh.kumar@classflow.local` | Subject teacher (CS503) |
| `suresh.reddy@classflow.local` | Subject teacher (CS504 lab; cannot finalize marks) |
| `23cse001@student.classflow.local` | Student and CR of CSE-A (all subjects, may upload on behalf) |
| `23cse045@student.classflow.local` | Student and CR for CS504 lab records |
| `23cse006@student.classflow.local` | Student in CSE-A (lab practicals: one approved, one sent back, one to start) |

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | API (watch mode) and web dev server |
| `npm test` | Server test suite (unit + integration against `classflow_test`, which it resets) |
| `npm run typecheck` | Type-checks server and web |
| `npm run build` | Builds `web/dist` and `server/dist` |
| `npm start` | Runs the built API (set `WEB_DIST_DIR=../web/dist` to serve the frontend too) |
| `npm run migrate` | Applies pending SQL migrations |
| `npm run create-admin -- --email … --name "…"` | Creates the first administrator (prints a temporary password once) |
| `npm run storage:purge --workspace server` | Dry run of removing superseded files past retention (`-- --apply` to delete) |

## Verification status

* 65 automated tests pass, covering the 20 required scenarios and regressions found during browser testing: access control and IDOR, allocation coverage and balancing, concurrent topic selection, draft/published isolation, group submissions, file-signature validation, storage outages, deadline boundaries and extensions, physical collection rights, lab practical evidence, review and lateness, marks never reaching students, grading stages, finalized-mark protection, audit immutability, notification deduplication, and report accuracy.
* Every role's screens were exercised in a browser against the seeded API, in light and dark themes, at laptop width and at 375px phone width (an automated sweep loads every page for every demo role and flags errors, pages stuck loading, and sideways scrolling). The production build was checked under the API's Content-Security-Policy.
* Not verified: the S3 storage driver against a real bucket, and email/push notifications (not implemented; in-app notifications are polled every minute).
