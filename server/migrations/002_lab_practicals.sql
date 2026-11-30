-- Lab practicals (merged from LabTrack): the teacher publishes a practical as a list of steps, each
-- student works through the steps and attaches screenshot evidence, then submits. The subject
-- teacher verifies each step and approves the work or returns it for corrections.
--
-- Marks for lab practicals use the shared marks table (draft -> reviewed -> finalized) and, like all
-- marks, are visible to teachers only.

ALTER TYPE task_type ADD VALUE IF NOT EXISTS 'lab';
ALTER TYPE file_purpose ADD VALUE IF NOT EXISTS 'lab_evidence';

CREATE TYPE lab_status AS ENUM ('in_progress', 'submitted', 'approved', 'returned');

CREATE TABLE lab_steps (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id          uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title            text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  instructions     text NOT NULL DEFAULT '',
  expected_output  text NOT NULL DEFAULT '',
  sort_order       integer NOT NULL DEFAULT 0,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, task_id)
);
CREATE INDEX lab_steps_task_idx ON lab_steps(task_id) WHERE is_active;

-- One row per student per practical, created the first time the student works on it.
CREATE TABLE lab_work (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id             uuid NOT NULL REFERENCES tasks(id),
  enrollment_id       uuid NOT NULL REFERENCES enrollments(id),
  status              lab_status NOT NULL DEFAULT 'in_progress',
  attempt             integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  started_at          timestamptz NOT NULL DEFAULT now(),
  first_submitted_at  timestamptz,
  last_submitted_at   timestamptz,
  -- Lateness is fixed by the first submission; a correction after a return keeps it.
  is_late             boolean NOT NULL DEFAULT false,
  late_seconds        integer NOT NULL DEFAULT 0,
  remarks             text NOT NULL DEFAULT '',
  reviewed_by         uuid REFERENCES users(id),
  reviewed_at         timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, enrollment_id),
  UNIQUE (id, task_id),
  CHECK (status = 'in_progress' OR (attempt > 0 AND last_submitted_at IS NOT NULL))
);
CREATE INDEX lab_work_task_idx ON lab_work(task_id, status);

CREATE TABLE lab_step_entries (
  lab_work_id  uuid NOT NULL,
  task_id      uuid NOT NULL,
  step_id      uuid NOT NULL,
  done         boolean NOT NULL DEFAULT false,
  done_at      timestamptz,
  verified     boolean NOT NULL DEFAULT false,
  verified_by  uuid REFERENCES users(id),
  verified_at  timestamptz,
  PRIMARY KEY (lab_work_id, step_id),
  FOREIGN KEY (lab_work_id, task_id) REFERENCES lab_work(id, task_id),
  FOREIGN KEY (step_id, task_id) REFERENCES lab_steps(id, task_id)
);

-- Screenshots. Removing one keeps the row and the stored file for the audit trail.
CREATE TABLE lab_evidence (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_work_id  uuid NOT NULL,
  task_id      uuid NOT NULL,
  step_id      uuid NOT NULL,
  file_id      uuid NOT NULL UNIQUE REFERENCES files(id),
  added_by     uuid NOT NULL REFERENCES users(id),
  added_at     timestamptz NOT NULL DEFAULT now(),
  removed_at   timestamptz,
  removed_by   uuid REFERENCES users(id),
  FOREIGN KEY (lab_work_id, task_id) REFERENCES lab_work(id, task_id),
  FOREIGN KEY (step_id, task_id) REFERENCES lab_steps(id, task_id)
);
CREATE INDEX lab_evidence_step_idx ON lab_evidence(lab_work_id, step_id) WHERE removed_at IS NULL;

-- Every submission and the teacher's decision on it. Marks are deliberately not stored here.
CREATE TABLE lab_attempts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_work_id   uuid NOT NULL REFERENCES lab_work(id),
  attempt       integer NOT NULL CHECK (attempt > 0),
  submitted_at  timestamptz NOT NULL,
  is_late       boolean NOT NULL,
  late_seconds  integer NOT NULL DEFAULT 0,
  decision      text CHECK (decision IN ('approved', 'returned')),
  remarks       text NOT NULL DEFAULT '',
  reviewed_by   uuid REFERENCES users(id),
  reviewed_at   timestamptz,
  UNIQUE (lab_work_id, attempt)
);

-- ---------------------------------------------------------------------------
-- Marks are for teachers only
-- ---------------------------------------------------------------------------
-- Students, including class representatives, no longer see or finalize marks.
ALTER TABLE cr_assignments DROP COLUMN can_finalize_marks;
-- Notifications already sent to students carried scores; remove them.
DELETE FROM notifications WHERE type = 'marks_published';
UPDATE notifications SET body = replace(body, ' A zero mark has been proposed, pending teacher review.', '')
 WHERE type = 'final_non_submission' AND body LIKE '% A zero mark has been proposed, pending teacher review.';
