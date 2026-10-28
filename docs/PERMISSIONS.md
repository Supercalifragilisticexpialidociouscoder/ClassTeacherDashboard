# Permission model

Authorization is enforced on the server for every request. The UI hides actions a user cannot take, but hiding is never the control.

## Roles and scopes

A user can hold several roles. A role only takes effect together with a **scoped assignment**, and an assignment only counts while the matching role is granted, so revoking a role immediately disables all of its assignments.

| Role | Granted by | Scope comes from |
|---|---|---|
| Student | Administrator | `enrollments` (active, in an active class) |
| Class representative (CR) | Administrator | `cr_assignments` — a whole class or one subject of a class; optional flags *upload on behalf* and *finalize marks* (the latter only settable by an administrator) |
| Subject teacher | Administrator | `class_subject_teachers` — one subject in one class; flag *can finalize* (only settable by an administrator; defaults on) |
| Class teacher | Administrator | `class_teachers` — one class; flag *can finalize* |
| Administrator | Administrator / `npm run create-admin` | Global, for user, class and policy management — **not** for grading or reading student submissions |

The "Viewing as" selector in the UI only changes navigation. Every request is checked against all of the user's grants, and the audit log records which role authorised each action.

## Task-level matrix

`server/src/authz/access.ts → taskPermissions()` computes these flags for one task. "Released" means published (or closed/cancelled after publication).

| Action | Student (own class) | CR (in scope) | Subject teacher | Class teacher | Admin |
|---|---|---|---|---|---|
| See the task | released only | released only | ✓ (incl. drafts) | ✓ | ✓ (read-only) |
| Download question paper / reference | ✓ | ✓ | ✓ | ✓ | ✓ |
| See roster statuses (submissions, collection) | own only | ✓ | ✓ | ✓ | ✓ |
| Edit, publish, cancel, extend deadlines, manage topics and allocation | – | – | ✓ | – | – |
| Choose a topic (choice/hybrid) | ✓ own group | – | – | – | – |
| Upload a PPT | ✓ own group | only with *upload on behalf* | – | – | – |
| Download submission files | ✓ own group's | – | ✓ (audited) | ✓ (audited) | – |
| Accept / return a submission | – | – | ✓ | – | – |
| Confirm physical collection, CR check | – | ✓ | – | – | – |
| Return physical work for correction | – | ✓ | ✓ | – | – |
| Correct a collection record (reason required) | – | ✓ | ✓ | – | – |
| Enter draft marks | – | – | ✓ | – | – |
| Mark reviewed | – | – | ✓ | ✓ | – |
| Finalize / correct finalized marks | – | only with *finalize marks* | if *can finalize* | if *can finalize* | – |
| See marks | own finalized only | only with *finalize marks* | ✓ | ✓ | – |
| Send reminders | – | ✓ | ✓ | – | – |
| Task activity (audit) | – | – | ✓ | ✓ | via audit log |

Unauthorised task, file, submission and mark ids return **404**, not 403, so ids cannot be probed.

## Class and system level

| Action | Who |
|---|---|
| Class overview, full roster with emails and per-student statistics, student history | Class teacher of the class, administrator |
| Roster (roll number and name only) | Subject teachers and CRs of the class |
| Map teachers to subjects, assign/remove CRs | Class teacher of the class, administrator (finalize flags: administrator only) |
| Users, role grants, temporary passwords, classes, subjects, enrolment import, settings, storage, audit log, manual job run | Administrator |

## Reports

| Report | Students | CRs | Teachers / class teachers | Admin |
|---|---|---|---|---|
| PPT not submitted, uncollected assignments/records, topic allocations, groups without upload | – | own scope | own scope | all |
| Late submissions, marks pending review, marks awaiting finalization, completion rates, student history | – | – | own scope | all |
| Storage | – | – | – | ✓ |

Rows are filtered in SQL by the same scopes; CSV exports go through the same code path and are audited.
