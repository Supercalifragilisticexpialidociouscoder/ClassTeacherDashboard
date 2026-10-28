-- ClassFlow initial schema.
-- All timestamps are timestamptz (stored as UTC). The academic timezone (default Asia/Kolkata)
-- is applied only when displaying or interpreting wall-clock input.

CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE role_name AS ENUM ('student', 'cr', 'subject_teacher', 'class_teacher', 'admin');
CREATE TYPE task_type AS ENUM ('ppt', 'assignment', 'record');
CREATE TYPE task_status AS ENUM ('draft', 'published', 'closed', 'cancelled');
CREATE TYPE late_policy AS ENUM ('no_penalty', 'flat_percent', 'percent_per_day');
CREATE TYPE missing_policy AS ENUM ('none', 'propose_zero');
CREATE TYPE ppt_mode AS ENUM ('individual', 'group');
CREATE TYPE selection_mode AS ENUM ('auto', 'student_choice', 'hybrid');
CREATE TYPE remainder_policy AS ENUM ('distribute', 'separate_group', 'teacher_manual');
CREATE TYPE balance_policy AS ENUM ('even', 'random');
CREATE TYPE submission_status AS ENUM ('pending', 'submitted', 'submitted_late', 'returned', 'missing');
CREATE TYPE collection_status AS ENUM ('not_collected', 'collected', 'verified', 'correction_required');
CREATE TYPE mark_status AS ENUM ('draft', 'reviewed', 'finalized');
CREATE TYPE file_status AS ENUM ('stored', 'superseded', 'deleted');
CREATE TYPE file_purpose AS ENUM ('question_paper', 'reference', 'submission');
CREATE TYPE task_file_kind AS ENUM ('question_paper', 'instructions', 'reference');

-- ---------------------------------------------------------------------------
-- Organisation, people and roles
-- ---------------------------------------------------------------------------

CREATE TABLE departments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9-]{2,16}$'),
  name        text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                 citext NOT NULL UNIQUE,
  full_name             text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 120),
  password_hash         text NOT NULL,
  is_active             boolean NOT NULL DEFAULT true,
  must_change_password  boolean NOT NULL DEFAULT false,
  failed_login_count    integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  last_login_at         timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- A role grant is required before any scoped assignment of that role takes effect.
CREATE TABLE user_roles (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        role_name NOT NULL,
  granted_by  uuid REFERENCES users(id),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE student_profiles (
  user_id          uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  register_number  text NOT NULL UNIQUE,
  department_id    uuid REFERENCES departments(id),
  admission_year   smallint
);

CREATE TABLE faculty_profiles (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  employee_code  text NOT NULL UNIQUE,
  department_id  uuid REFERENCES departments(id),
  designation    text NOT NULL DEFAULT ''
);

CREATE TABLE sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    char(64) NOT NULL UNIQUE,
  csrf_token    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  ip            inet,
  user_agent    text
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

-- ---------------------------------------------------------------------------
-- Classes, subjects and scoped assignments
-- ---------------------------------------------------------------------------

CREATE TABLE class_sections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id  uuid NOT NULL REFERENCES departments(id),
  academic_year  text NOT NULL CHECK (academic_year ~ '^[0-9]{4}-[0-9]{2}$'),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  year_of_study  smallint NOT NULL CHECK (year_of_study BETWEEN 1 AND 6),
  semester       smallint NOT NULL CHECK (semester BETWEEN 1 AND 12),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (department_id, academic_year, name)
);

-- Roll numbers are unique only within a class section (academic context), never globally.
CREATE TABLE enrollments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id      uuid NOT NULL REFERENCES class_sections(id),
  student_id    uuid NOT NULL REFERENCES users(id),
  roll_number   text NOT NULL CHECK (length(roll_number) BETWEEN 1 AND 30),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  enrolled_at   timestamptz NOT NULL DEFAULT now(),
  withdrawn_at  timestamptz,
  UNIQUE (class_id, student_id),
  UNIQUE (class_id, roll_number),
  UNIQUE (id, class_id)
);
CREATE INDEX enrollments_student_idx ON enrollments(student_id);

CREATE TABLE subjects (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id  uuid NOT NULL REFERENCES departments(id),
  code           text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,16}$'),
  name           text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (department_id, code)
);

CREATE TABLE class_subjects (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id    uuid NOT NULL REFERENCES class_sections(id),
  subject_id  uuid NOT NULL REFERENCES subjects(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (class_id, subject_id),
  UNIQUE (id, class_id)
);

CREATE TABLE class_subject_teachers (
  class_subject_id  uuid NOT NULL REFERENCES class_subjects(id) ON DELETE CASCADE,
  teacher_id        uuid NOT NULL REFERENCES users(id),
  can_finalize      boolean NOT NULL DEFAULT true,
  assigned_by       uuid REFERENCES users(id),
  assigned_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_subject_id, teacher_id)
);
CREATE INDEX cst_teacher_idx ON class_subject_teachers(teacher_id);

CREATE TABLE class_teachers (
  class_id      uuid NOT NULL REFERENCES class_sections(id),
  teacher_id    uuid NOT NULL REFERENCES users(id),
  can_finalize  boolean NOT NULL DEFAULT false,
  assigned_by   uuid REFERENCES users(id),
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, teacher_id)
);

-- class_subject_id NULL means the CR covers every subject of the class.
CREATE TABLE cr_assignments (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id              uuid NOT NULL REFERENCES class_sections(id),
  user_id               uuid NOT NULL REFERENCES users(id),
  class_subject_id      uuid,
  can_upload_on_behalf  boolean NOT NULL DEFAULT false,
  can_finalize_marks    boolean NOT NULL DEFAULT false,
  assigned_by           uuid REFERENCES users(id),
  assigned_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (class_id, user_id, class_subject_id),
  FOREIGN KEY (class_subject_id, class_id) REFERENCES class_subjects(id, class_id) ON DELETE CASCADE
);
CREATE INDEX cr_user_idx ON cr_assignments(user_id);

-- ---------------------------------------------------------------------------
-- Tasks
-- ---------------------------------------------------------------------------

CREATE TABLE tasks (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_subject_id          uuid NOT NULL REFERENCES class_subjects(id),
  type                      task_type NOT NULL,
  title                     text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description               text NOT NULL DEFAULT '',
  instructions              text NOT NULL DEFAULT '',
  grading_criteria          text NOT NULL DEFAULT '',
  max_marks                 numeric(6,2) NOT NULL CHECK (max_marks > 0),
  status                    task_status NOT NULL DEFAULT 'draft',
  publish_at                timestamptz,
  published_at              timestamptz,
  published_by              uuid REFERENCES users(id),
  original_deadline         timestamptz NOT NULL,
  effective_deadline        timestamptz NOT NULL,
  final_cutoff              timestamptz NOT NULL,
  late_policy               late_policy NOT NULL DEFAULT 'no_penalty',
  late_penalty_percent      numeric(5,2) NOT NULL DEFAULT 0 CHECK (late_penalty_percent BETWEEN 0 AND 100),
  late_penalty_cap_percent  numeric(5,2) NOT NULL DEFAULT 100 CHECK (late_penalty_cap_percent BETWEEN 0 AND 100),
  missing_policy            missing_policy NOT NULL DEFAULT 'none',
  allowed_file_types        text[] NOT NULL DEFAULT '{}',
  max_file_size_mb          integer NOT NULL DEFAULT 25 CHECK (max_file_size_mb BETWEEN 1 AND 500),
  max_resubmissions         integer NOT NULL DEFAULT 0 CHECK (max_resubmissions BETWEEN 0 AND 20),
  cutoff_processed_at       timestamptz,
  cancelled_at              timestamptz,
  cancelled_by              uuid REFERENCES users(id),
  cancel_reason             text,
  created_by                uuid NOT NULL REFERENCES users(id),
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  version                   integer NOT NULL DEFAULT 1,
  CHECK (effective_deadline >= original_deadline),
  CHECK (final_cutoff >= effective_deadline),
  CHECK (publish_at IS NULL OR publish_at <= original_deadline),
  UNIQUE (id, class_subject_id)
);
CREATE INDEX tasks_class_subject_idx ON tasks(class_subject_id);
CREATE INDEX tasks_status_idx ON tasks(status, effective_deadline);

CREATE TABLE ppt_configs (
  task_id              uuid PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  mode                 ppt_mode NOT NULL,
  selection_mode       selection_mode NOT NULL DEFAULT 'auto',
  group_min_size       smallint,
  group_max_size       smallint,
  group_target_size    smallint,
  remainder_policy     remainder_policy NOT NULL DEFAULT 'distribute',
  balance_policy       balance_policy NOT NULL DEFAULT 'even',
  selection_closes_at  timestamptz,
  CHECK (
    mode = 'individual'
    OR (group_min_size >= 1 AND group_max_size >= group_min_size
        AND group_target_size BETWEEN group_min_size AND group_max_size
        AND group_max_size <= 50)
  )
);

CREATE TABLE ppt_topics (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id      uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description  text NOT NULL DEFAULT '',
  capacity     integer CHECK (capacity IS NULL OR capacity > 0),
  selectable   boolean NOT NULL DEFAULT true,
  sort_order   integer NOT NULL DEFAULT 0,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, title),
  UNIQUE (id, task_id)
);

CREATE TABLE deadline_changes (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id                 uuid NOT NULL REFERENCES tasks(id),
  prev_effective_deadline timestamptz NOT NULL,
  new_effective_deadline  timestamptz NOT NULL,
  prev_final_cutoff       timestamptz NOT NULL,
  new_final_cutoff        timestamptz NOT NULL,
  reason                  text NOT NULL CHECK (length(btrim(reason)) >= 3),
  changed_by              uuid NOT NULL REFERENCES users(id),
  changed_by_role         role_name NOT NULL,
  changed_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deadline_changes_task_idx ON deadline_changes(task_id, changed_at);

-- ---------------------------------------------------------------------------
-- Files
-- ---------------------------------------------------------------------------

CREATE TABLE files (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_key     text NOT NULL UNIQUE,
  storage_driver  text NOT NULL,
  original_name   text NOT NULL,
  safe_name       text NOT NULL,
  mime_type       text NOT NULL,
  detected_type   text NOT NULL,
  size_bytes      bigint NOT NULL CHECK (size_bytes > 0),
  sha256          char(64) NOT NULL,
  purpose         file_purpose NOT NULL,
  task_id         uuid REFERENCES tasks(id),
  class_id        uuid REFERENCES class_sections(id),
  status          file_status NOT NULL DEFAULT 'stored',
  uploaded_by     uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  retain_until    timestamptz,
  deleted_at      timestamptz,
  deleted_by      uuid REFERENCES users(id)
);
CREATE INDEX files_task_idx ON files(task_id);

CREATE TABLE task_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id      uuid NOT NULL REFERENCES tasks(id),
  file_id      uuid NOT NULL UNIQUE REFERENCES files(id),
  kind         task_file_kind NOT NULL,
  title        text NOT NULL DEFAULT '',
  is_current   boolean NOT NULL DEFAULT true,
  added_by     uuid NOT NULL REFERENCES users(id),
  added_at     timestamptz NOT NULL DEFAULT now(),
  replaced_at  timestamptz,
  replaced_by  uuid REFERENCES users(id)
);
CREATE UNIQUE INDEX task_files_one_current_qp ON task_files(task_id) WHERE kind = 'question_paper' AND is_current;
CREATE INDEX task_files_task_idx ON task_files(task_id);

CREATE TABLE file_downloads (
  id             bigserial PRIMARY KEY,
  file_id        uuid NOT NULL REFERENCES files(id),
  user_id        uuid NOT NULL REFERENCES users(id),
  downloaded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX file_downloads_file_idx ON file_downloads(file_id, user_id);

CREATE TABLE upload_failures (
  id             bigserial PRIMARY KEY,
  user_id        uuid REFERENCES users(id),
  task_id        uuid REFERENCES tasks(id),
  purpose        file_purpose NOT NULL,
  original_name  text NOT NULL DEFAULT '',
  size_bytes     bigint,
  reason         text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- PPT allocation, groups and digital submissions
-- ---------------------------------------------------------------------------

-- Pre-publication working copy. Freely editable; never visible to students.
CREATE TABLE allocation_drafts (
  task_id             uuid PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  seed                text NOT NULL,
  payload             jsonb NOT NULL,
  roster_fingerprint  text NOT NULL,
  generated_by        uuid NOT NULL REFERENCES users(id),
  generated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid NOT NULL REFERENCES users(id),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Immutable snapshot taken at every publication or post-publication change.
CREATE TABLE allocation_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id     uuid NOT NULL REFERENCES tasks(id),
  version_no  integer NOT NULL CHECK (version_no > 0),
  kind        text NOT NULL CHECK (kind IN ('initial', 'change', 'topic_selection', 'auto_fill')),
  reason      text,
  snapshot    jsonb NOT NULL,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, version_no)
);

-- Individual mode is modelled as one group per student so every submission belongs to a group.
CREATE TABLE ppt_groups (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id             uuid NOT NULL REFERENCES tasks(id),
  label               text NOT NULL,
  topic_id            uuid,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'dissolved')),
  created_in_version  integer NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, label),
  UNIQUE (id, task_id),
  FOREIGN KEY (topic_id, task_id) REFERENCES ppt_topics(id, task_id)
);
CREATE INDEX ppt_groups_topic_idx ON ppt_groups(topic_id) WHERE status = 'active';

CREATE TABLE group_members (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id       uuid NOT NULL,
  task_id        uuid NOT NULL,
  enrollment_id  uuid NOT NULL REFERENCES enrollments(id),
  joined_at      timestamptz NOT NULL DEFAULT now(),
  left_at        timestamptz,
  added_by       uuid REFERENCES users(id),
  removed_by     uuid REFERENCES users(id),
  change_reason  text,
  FOREIGN KEY (group_id, task_id) REFERENCES ppt_groups(id, task_id),
  CHECK (left_at IS NULL OR left_at >= joined_at)
);
-- A student can belong to at most one active group per PPT task.
CREATE UNIQUE INDEX group_members_one_active ON group_members(task_id, enrollment_id) WHERE left_at IS NULL;
CREATE INDEX group_members_group_idx ON group_members(group_id) WHERE left_at IS NULL;

CREATE TABLE submissions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id              uuid NOT NULL,
  group_id             uuid NOT NULL UNIQUE,
  status               submission_status NOT NULL DEFAULT 'pending',
  current_version_no   integer NOT NULL DEFAULT 0,
  extra_attempts       integer NOT NULL DEFAULT 0 CHECK (extra_attempts >= 0),
  first_submitted_at   timestamptz,
  last_submitted_at    timestamptz,
  is_late              boolean NOT NULL DEFAULT false,
  late_seconds         integer NOT NULL DEFAULT 0,
  returned_reason      text,
  returned_by          uuid REFERENCES users(id),
  returned_at          timestamptz,
  correction_due_at    timestamptz,
  accepted_at          timestamptz,
  accepted_by          uuid REFERENCES users(id),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (group_id, task_id) REFERENCES ppt_groups(id, task_id)
);
CREATE INDEX submissions_task_idx ON submissions(task_id, status);

CREATE TABLE submission_versions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id     uuid NOT NULL REFERENCES submissions(id),
  version_no        integer NOT NULL CHECK (version_no > 0),
  file_id           uuid NOT NULL UNIQUE REFERENCES files(id),
  uploaded_by       uuid NOT NULL REFERENCES users(id),
  uploaded_by_role  role_name NOT NULL,
  on_behalf         boolean NOT NULL DEFAULT false,
  is_correction     boolean NOT NULL DEFAULT false,
  submitted_at      timestamptz NOT NULL,
  is_late           boolean NOT NULL,
  late_seconds      integer NOT NULL DEFAULT 0,
  note              text NOT NULL DEFAULT '',
  UNIQUE (submission_id, version_no)
);

-- ---------------------------------------------------------------------------
-- Physical collection (assignments and observation records)
-- ---------------------------------------------------------------------------

CREATE TABLE collection_entries (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id            uuid NOT NULL REFERENCES tasks(id),
  enrollment_id      uuid NOT NULL REFERENCES enrollments(id),
  status             collection_status NOT NULL DEFAULT 'not_collected',
  collected_at       timestamptz,
  collected_by       uuid REFERENCES users(id),
  is_late            boolean NOT NULL DEFAULT false,
  late_seconds       integer NOT NULL DEFAULT 0,
  checked_at         timestamptz,
  checked_by         uuid REFERENCES users(id),
  check_note         text NOT NULL DEFAULT '',
  correction_reason  text,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            integer NOT NULL DEFAULT 1,
  UNIQUE (task_id, enrollment_id),
  CHECK (status = 'not_collected' OR (collected_at IS NOT NULL AND collected_by IS NOT NULL))
);

CREATE TABLE collection_events (
  id           bigserial PRIMARY KEY,
  entry_id     uuid NOT NULL REFERENCES collection_entries(id),
  from_status  collection_status NOT NULL,
  to_status    collection_status NOT NULL,
  actor_id     uuid NOT NULL REFERENCES users(id),
  actor_role   role_name NOT NULL,
  reason       text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX collection_events_entry_idx ON collection_events(entry_id, created_at);

-- ---------------------------------------------------------------------------
-- Marks
-- ---------------------------------------------------------------------------

CREATE TABLE marks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id           uuid NOT NULL REFERENCES tasks(id),
  enrollment_id     uuid NOT NULL REFERENCES enrollments(id),
  status            mark_status NOT NULL DEFAULT 'draft',
  raw_score         numeric(6,2) CHECK (raw_score >= 0),
  penalty_percent   numeric(5,2) NOT NULL DEFAULT 0 CHECK (penalty_percent BETWEEN 0 AND 100),
  final_score       numeric(6,2) CHECK (final_score >= 0),
  feedback          text NOT NULL DEFAULT '',
  is_proposed_zero  boolean NOT NULL DEFAULT false,
  entered_by        uuid REFERENCES users(id),
  entered_at        timestamptz,
  reviewed_by       uuid REFERENCES users(id),
  reviewed_at       timestamptz,
  finalized_by      uuid REFERENCES users(id),
  finalized_at      timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  version           integer NOT NULL DEFAULT 1,
  UNIQUE (task_id, enrollment_id),
  CHECK (status = 'draft' OR raw_score IS NOT NULL),
  CHECK (status <> 'finalized' OR (finalized_by IS NOT NULL AND finalized_at IS NOT NULL))
);

-- Finalized marks can only change inside a transaction that explicitly opts in to the audited
-- correction workflow (SET LOCAL classflow.mark_correction = 'on'); anything else is rejected.
CREATE FUNCTION guard_finalized_marks() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'finalized' AND (
       NEW.status IS DISTINCT FROM OLD.status OR NEW.raw_score IS DISTINCT FROM OLD.raw_score
       OR NEW.final_score IS DISTINCT FROM OLD.final_score OR NEW.feedback IS DISTINCT FROM OLD.feedback
       OR NEW.penalty_percent IS DISTINCT FROM OLD.penalty_percent)
     AND coalesce(current_setting('classflow.mark_correction', true), '') <> 'on' THEN
    RAISE EXCEPTION 'finalized marks can only be changed through the correction workflow'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'finalized' AND NEW.status <> 'finalized' THEN
    RAISE EXCEPTION 'finalized marks cannot be un-finalized' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER marks_guard_finalized BEFORE UPDATE ON marks
  FOR EACH ROW EXECUTE FUNCTION guard_finalized_marks();

CREATE FUNCTION forbid_mark_delete() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'finalized' THEN
    RAISE EXCEPTION 'finalized marks cannot be deleted' USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER marks_no_delete_finalized BEFORE DELETE ON marks
  FOR EACH ROW EXECUTE FUNCTION forbid_mark_delete();

CREATE TABLE mark_revisions (
  id                bigserial PRIMARY KEY,
  mark_id           uuid NOT NULL REFERENCES marks(id),
  action            text NOT NULL CHECK (action IN ('enter', 'update', 'review', 'finalize', 'correct', 'propose_zero')),
  prev_status       mark_status,
  new_status        mark_status NOT NULL,
  prev_raw_score    numeric(6,2),
  new_raw_score     numeric(6,2),
  prev_final_score  numeric(6,2),
  new_final_score   numeric(6,2),
  prev_feedback     text,
  new_feedback      text,
  actor_id          uuid REFERENCES users(id),
  actor_role        text NOT NULL,
  reason            text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mark_revisions_mark_idx ON mark_revisions(mark_id, created_at);

-- ---------------------------------------------------------------------------
-- Notifications, audit and settings
-- ---------------------------------------------------------------------------

CREATE TABLE notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        text NOT NULL,
  title       text NOT NULL,
  body        text NOT NULL DEFAULT '',
  link        text,
  task_id     uuid REFERENCES tasks(id),
  dedupe_key  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz,
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX notifications_user_idx ON notifications(user_id, created_at DESC);

CREATE TABLE audit_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  actor_id     uuid REFERENCES users(id),
  actor_role   text NOT NULL,
  action       text NOT NULL,
  entity_type  text NOT NULL,
  entity_id    text,
  class_id     uuid,
  task_id      uuid,
  summary      text NOT NULL,
  before       jsonb,
  after        jsonb,
  reason       text,
  request_id   text,
  ip           inet
);
CREATE INDEX audit_events_time_idx ON audit_events(occurred_at DESC);
CREATE INDEX audit_events_entity_idx ON audit_events(entity_type, entity_id);
CREATE INDEX audit_events_task_idx ON audit_events(task_id, occurred_at DESC);
CREATE INDEX audit_events_actor_idx ON audit_events(actor_id, occurred_at DESC);

CREATE FUNCTION forbid_audit_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION forbid_audit_mutation();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_audit_mutation();

CREATE TABLE system_settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO system_settings (key, value) VALUES
  ('allowed_file_types', '["pdf", "pptx", "ppt", "docx", "doc", "png", "jpg"]'),
  ('max_upload_mb', '50'),
  ('max_extension_days', '30'),
  ('max_late_penalty_percent', '100'),
  ('file_retention_days', '730');
