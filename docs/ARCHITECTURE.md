# ClassFlow architecture

## Overview

ClassFlow is a single deployable Node.js service backed by PostgreSQL and private file storage.

```
Browser (React SPA) ──HTTPS──> Fastify API (/api/*) ──> PostgreSQL 16
                                   │                 └─> Private storage (local directory or S3-compatible bucket)
                                   └─ serves web/dist in production; background jobs run in-process
```

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript end to end | One type system for API, jobs, tests and UI |
| API | Fastify 5 | Fast, small, first-class hooks for auth/CSRF/rate limits, multipart streaming |
| Database | PostgreSQL 16, raw SQL migrations, `pg` | Constraints, partial unique indexes, row locks and triggers are central to correctness, so SQL stays explicit |
| Validation | zod | Every request body/query is parsed before use |
| Passwords | argon2id (`@node-rs/argon2`) | OWASP-recommended parameters |
| Frontend | React 19, React Router 7, TanStack Query, Vite | Route-level code splitting; no UI kit, a small hand-written design system (`web/src/styles.css`) |
| Storage | `StorageDriver` interface: `LocalStorage` (default) or `S3Storage` | Blobs never live in the database or a public web root |

## Repository layout

```
server/
  migrations/001_init.sql     full schema, constraints, triggers
  src/app.ts                  Fastify setup: security headers, cookies, CSRF, rate limits, error mapping, SPA serving
  src/auth/                   password hashing, server-side sessions
  src/authz/                  grants (roles + scoped assignments) and the per-task permission matrix
  src/services/               allocation engine, tasks, uploads, notifications, audit, reports, jobs
  src/routes/                 HTTP endpoints, one file per area
  scripts/                    seed (demo data), create-admin, purge-storage
  test/                       unit + integration tests against a real PostgreSQL database
web/
  src/pages/                  one file per screen; task/ holds the task-detail tabs
  src/components/             layout shell and shared UI primitives
docs/                         this file, PERMISSIONS.md, OPERATIONS.md
```

## Request pipeline

1. **onRequest** – resolves the `cf_session` cookie to a server-side session (token stored as SHA-256), then loads the user's *grants* (roles and scoped assignments). Sessions slide (default 12 h).
2. **preHandler** – for state-changing methods: rejects foreign `Origin` headers and requires the per-session `x-csrf-token` header. Users holding a temporary password can only reach the change-password endpoints. Rate limits run here, keyed by user (or IP + email for login), so a campus NAT does not share one limit.
3. **Handler** – validates input with zod, loads the target task via `taskForRequest`, which computes the permission flags for that task and returns **404 for both missing and unauthorised resources** (no existence leaks / IDOR). The handler checks the specific flag it needs.
4. **Transaction** – changes, their audit event and their notifications are written in one transaction. Races are handled with row locks (`SELECT … FOR UPDATE`) and database constraints.
5. **Errors** – mapped to `{ error: { code, message, details } }`. Unique violations → 409, constraint/trigger violations → 400, unknown errors → 500 with a request id (details only in the log).

## Data model

All timestamps are `timestamptz` (UTC). The academic timezone (default `Asia/Kolkata`) is used only for display and for interpreting dates typed by teachers.

| Area | Tables | Key integrity rules |
|---|---|---|
| People | `users`, `user_roles`, `student_profiles`, `faculty_profiles`, `sessions` | Email unique (case-insensitive); register number and employee code unique |
| Organisation | `departments`, `class_sections`, `subjects`, `class_subjects` | Class unique per department + academic year + name |
| Scopes | `enrollments`, `class_subject_teachers`, `class_teachers`, `cr_assignments` | **Roll number unique within a class only**, never a key; one enrolment per student per class; CR scope = whole class or one subject (composite FK ensures the subject belongs to the class) |
| Tasks | `tasks`, `ppt_configs`, `ppt_topics`, `deadline_changes`, `task_files` | `original ≤ effective deadline ≤ final cutoff`; one current question paper per task (partial unique index) |
| Allocation | `allocation_drafts`, `allocation_versions`, `ppt_groups`, `group_members` | **One active group per student per task** (partial unique index on `(task_id, enrollment_id) WHERE left_at IS NULL`); membership history kept via `joined_at`/`left_at`; every publication/change snapshotted |
| Digital work | `submissions`, `submission_versions`, `files`, `upload_failures`, `file_downloads` | One submission record per group; versions numbered per submission; every file row carries SHA-256, size, detected type |
| Physical work | `collection_entries`, `collection_events` | One entry per student per task; a collected/checked entry must record who collected it and when |
| Grading | `marks`, `mark_revisions` | One mark per student per task; **trigger blocks any change to a finalized mark** unless the transaction opts into the correction workflow, and blocks deleting finalized marks |
| Cross-cutting | `notifications`, `audit_events`, `system_settings` | Notifications unique per `(user, dedupe_key)`; **audit table is append-only** (update/delete/truncate triggers raise) |

Individual PPTs are modelled as groups of one, so every PPT submission belongs to a group and there is a single submission path.

## Task lifecycle

```
draft ──publish──> published ──final cutoff passes (job)──> closed
  │                    │  ▲                                   │
  │                    │  └──── extension past "now" reopens ─┘
  └──cancel──> cancelled <──cancel──┘
```

* **Draft** – invisible to students and CRs. Everything is editable.
* **Publish** – requires a final cutoff in the future, at least one topic (PPT) or a question-paper/instruction PDF (assignment/record). Creates collection entries for the roster and notifies students and CRs. Can be scheduled with `publish_at`.
* **Published** – deadlines and the late policy are locked; changes go through the extension workflow (later only, within `max_extension_days`, reason required).
* **Closed** – set by the cutoff job: pending PPT submissions become `missing`; if `missing_policy = propose_zero`, draft zero marks are proposed (never finalized automatically).

### Work states

| Digital (per group) | Physical (per student) | Marks (per student) |
|---|---|---|
| `pending` → `submitted` / `submitted_late` → (`returned` → resubmitted) ; `missing` after cutoff | `not_collected` → `collected` → `verified` (CR check) ; `correction_required` (returned by CR or teacher) | `draft` → `reviewed` → `finalized` ; corrections keep `finalized` and add a revision |

Reports and dashboards derive a display status that keeps these distinct: **pending** (before deadline), **overdue** (deadline passed, late window open), **missing** (cutoff passed), **late**, **collected/checked**, **awaiting grading**.

Non-zero marks require received work: a PPT upload, a collected assignment, or a record the CR has checked. A missing record therefore cannot reach the teacher's review queue.

## Deadline semantics

Implemented once in `server/src/lib/deadlines.ts` and used by every endpoint:

* At or before the effective deadline → on time (the deadline instant is **inclusive**).
* After the deadline, at or before the final cutoff → accepted and late; penalty from the task policy (`no_penalty`, `flat_percent`, `percent_per_day` with cap), applied to the awarded score.
* After the final cutoff → rejected (`422 deadline_passed`). Returned work may still be resubmitted until its correction due date.
* Time always comes from **the database clock** (`now()`); client clocks and headers are ignored. A submission's timestamp is when the server began receiving it.
* An extension applies to work already received: lateness is reduced by the extension, unfinalized penalties are recalculated, and finalized marks are left unchanged but counted in the audit entry so a teacher can correct them.

## PPT allocation engine

`server/src/services/allocation/engine.ts` is pure (no I/O) and seeded, so an allocation is reproducible from its seed.

* **Group sizing** (group mode, min ≤ target ≤ max):
  * `distribute` – choose the group count whose balanced sizes all fit in [min, max], closest to the target.
  * `separate_group` – full groups of the target size plus one remainder group, *only* if the remainder ≥ min.
  * `teacher_manual` – full groups only; the remainder is left unassigned and publication is blocked until the teacher places them.
  * An infeasible policy fails with an explanation; the UI shows the outcome of every policy for the current roster. Invalid groups are never created.
* **Topic distribution** – `even`: each group gets one of the least-used topics with remaining capacity (ties random), so counts differ by at most one unless capacity forces otherwise. `random`: uniform among topics with capacity. Unused topics are reported.
* **Student choice / hybrid** – groups are formed without topics; members choose. Capacity is enforced inside a transaction that locks the topic row, so concurrent picks of the last place cannot oversubscribe. Hybrid restricts choices to `selectable` topics and the teacher auto-assigns the rest.
* **Draft → publish** – drafts are editable and invisible to students. Publication re-validates against the *current* roster (a student enrolled after the draft blocks publication), requires explicit acceptance of size exceptions, creates groups, memberships and submission records, snapshots version 1, and notifies students.
* **After publication** – only discrete changes (move a student, change a topic, allocate a late joiner) with a mandatory reason. Each creates a new snapshot version, an audit event and notifications to affected students. Existing submissions stay with their group.

## Files

Upload pipeline (`services/uploads.ts`): stream to a private temp file while hashing and enforcing the size limit → detect type by **file signature** (PDF, OOXML via ZIP central directory, legacy Office via compound-file stream names, PNG, JPEG) and require it to match the extension and the allow-list → write to storage under a random 128-bit key → persist metadata in a transaction. If persistence fails the blob is deleted; every failure is logged in `upload_failures`. A storage outage returns 503 and never creates a submission.

Downloads are authorised per request (task visibility; submission files only to current group members and the subject/class teachers), logged in `file_downloads`, and staff downloads of student work are audited. Local storage streams through the API with `Content-Disposition: attachment` and `nosniff`; S3 redirects to a presigned URL valid for `SIGNED_URL_TTL_SECONDS`.

## Notifications

Persistent in-app notifications. Each logical event has a `dedupe_key`; `(user_id, dedupe_key)` is unique and inserts use `ON CONFLICT DO NOTHING`, so retries and repeated job runs never duplicate. The UI **polls** the unread count every 60 seconds — notifications are not real-time push. Email/push delivery is not implemented; see OPERATIONS.md for the integration point.

## Background jobs

`services/jobs.ts` runs every `JOB_INTERVAL_SECONDS` (default 300) inside the API process, guarded by a PostgreSQL advisory lock so only one instance runs them: scheduled publication, deadline-within-24h reminders, overdue notices, cutoff-approaching notices, and cutoff processing. All jobs are idempotent. Administrators can trigger a run from the overview page.

## Known limitations

* Deadline extensions are task-wide; per-student extensions are not modelled.
* Rate limits are held in memory per instance (use a shared store or proxy limits when running several instances).
* The S3 driver is implemented against the AWS SDK but has not been verified against a real bucket in this repository's tests.
* No SSO; accounts are password-based with administrator-issued temporary passwords.
