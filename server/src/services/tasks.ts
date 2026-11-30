import type { FastifyRequest } from 'fastify';
import { type Scope, type TaskPermissions, actingRole, taskPermissions } from '../authz/access.js';
import { type Client, type Queryable, dbNow, many, one } from '../db/pool.js';
import { requireAuth } from '../http.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { applyPenalty, penaltyForLateSeconds } from '../lib/deadlines.js';
import type { FileKind } from '../lib/fileType.js';
import { type Actor, audit } from './audit.js';
import { crUserIdsFor, notify, studentUserIdsOfClass } from './notifications.js';
import { getSettings } from './settings.js';

export interface TaskRow {
  id: string;
  class_subject_id: string;
  class_id: string;
  type: 'ppt' | 'assignment' | 'record' | 'lab';
  title: string;
  description: string;
  instructions: string;
  grading_criteria: string;
  max_marks: number;
  status: 'draft' | 'published' | 'closed' | 'cancelled';
  publish_at: Date | null;
  published_at: Date | null;
  original_deadline: Date;
  effective_deadline: Date;
  final_cutoff: Date;
  late_policy: 'no_penalty' | 'flat_percent' | 'percent_per_day';
  late_penalty_percent: number;
  late_penalty_cap_percent: number;
  missing_policy: 'none' | 'propose_zero';
  allowed_file_types: FileKind[];
  max_file_size_mb: number;
  max_resubmissions: number;
  cutoff_processed_at: Date | null;
  cancel_reason: string | null;
  version: number;
  subject_code: string;
  subject_name: string;
  class_name: string;
  academic_year: string;
  department_code: string;
  ppt_mode: 'individual' | 'group' | null;
  selection_mode: 'auto' | 'student_choice' | 'hybrid' | null;
  group_min_size: number | null;
  group_max_size: number | null;
  group_target_size: number | null;
  remainder_policy: 'distribute' | 'separate_group' | 'teacher_manual' | null;
  balance_policy: 'even' | 'random' | null;
  selection_closes_at: Date | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

export const TASK_SELECT = `
  SELECT t.*, cs.class_id, s.code AS subject_code, s.name AS subject_name, c.name AS class_name, c.academic_year,
         d.code AS department_code, pc.mode AS ppt_mode, pc.selection_mode, pc.group_min_size, pc.group_max_size,
         pc.group_target_size, pc.remainder_policy, pc.balance_policy, pc.selection_closes_at
    FROM tasks t
    JOIN class_subjects cs ON cs.id = t.class_subject_id
    JOIN subjects s ON s.id = cs.subject_id
    JOIN class_sections c ON c.id = cs.class_id
    JOIN departments d ON d.id = c.department_id
    LEFT JOIN ppt_configs pc ON pc.task_id = t.id`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID_RE.test(s);

export async function loadTask(q: Queryable, id: string, lock = false): Promise<TaskRow | null> {
  if (!isUuid(id)) return null;
  return one<TaskRow>(q, `${TASK_SELECT} WHERE t.id = $1 ${lock ? 'FOR UPDATE OF t' : ''}`, [id]);
}

export interface TaskAccess {
  task: TaskRow;
  perms: TaskPermissions;
  scope: Scope;
}

/** Loads a task the current user may view. Unauthorised and missing tasks both return 404 (no existence leak). */
export async function taskForRequest(req: FastifyRequest, q: Queryable, id: string, lock = false): Promise<TaskAccess> {
  const auth = requireAuth(req);
  const task = await loadTask(q, id, lock);
  if (!task) throw notFound('Task');
  const { perms, scope } = taskPermissions(auth.grants, task);
  if (!perms.view) throw notFound('Task');
  return { task, perms, scope };
}

export const roleForManage = (s: Scope) => actingRole(s, ['subject_teacher']);

export const TYPE_NAME: Record<TaskRow['type'], string> = { ppt: 'PPT presentation', assignment: 'Assignment', record: 'Observation record', lab: 'Lab practical' };

export async function allocationPublished(q: Queryable, taskId: string): Promise<boolean> {
  return !!(await one(q, 'SELECT 1 FROM allocation_versions WHERE task_id = $1 LIMIT 1', [taskId]));
}

// ---------------------------------------------------------------------------
// Create / update
// ---------------------------------------------------------------------------

export interface TaskInput {
  title: string;
  description: string;
  instructions: string;
  gradingCriteria: string;
  maxMarks: number;
  publishAt: Date | null;
  deadline: Date;
  finalCutoff: Date;
  latePolicy: TaskRow['late_policy'];
  latePenaltyPercent: number;
  latePenaltyCapPercent: number;
  missingPolicy: TaskRow['missing_policy'];
  allowedFileTypes: FileKind[];
  maxFileSizeMb: number;
  maxResubmissions: number;
  ppt?: {
    mode: 'individual' | 'group';
    selectionMode: 'auto' | 'student_choice' | 'hybrid';
    groupMinSize?: number | null;
    groupMaxSize?: number | null;
    groupTargetSize?: number | null;
    remainderPolicy: 'distribute' | 'separate_group' | 'teacher_manual';
    balancePolicy: 'even' | 'random';
    selectionClosesAt?: Date | null;
  };
}

async function validateInput(q: Queryable, type: TaskRow['type'], input: TaskInput) {
  const settings = await getSettings(q);
  if (input.finalCutoff < input.deadline) throw badRequest('The final cutoff cannot be earlier than the deadline');
  if (input.publishAt && input.publishAt > input.deadline) throw badRequest('The publication date must be before the deadline');
  if (input.latePenaltyPercent > settings.max_late_penalty_percent || input.latePenaltyCapPercent > settings.max_late_penalty_percent) {
    throw badRequest(`Late penalties may not exceed the institutional limit of ${settings.max_late_penalty_percent}%`);
  }
  if (type === 'ppt') {
    if (!input.ppt) throw badRequest('PPT configuration is required');
    if (input.maxFileSizeMb > settings.max_upload_mb) throw badRequest(`Maximum file size cannot exceed the system limit of ${settings.max_upload_mb} MB`);
    if (!input.allowedFileTypes.length) throw badRequest('Choose at least one permitted file type');
    const disallowed = input.allowedFileTypes.filter((k) => !settings.allowed_file_types.includes(k));
    if (disallowed.length) throw badRequest(`File types not permitted by system policy: ${disallowed.join(', ')}`);
    const p = input.ppt;
    if (p.mode === 'group') {
      const { groupMinSize: min, groupMaxSize: max, groupTargetSize: target } = p;
      if (!min || !max || !target || min < 1 || max < min || target < min || target > max || max > 50) {
        throw badRequest('Group sizes must satisfy 1 ≤ minimum ≤ target ≤ maximum ≤ 50');
      }
    }
    if (p.selectionMode !== 'auto' && p.selectionClosesAt && p.selectionClosesAt > input.finalCutoff) {
      throw badRequest('Topic selection must close before the final cutoff');
    }
  }
}

function snapshot(task: Partial<TaskRow>) {
  const { title, status, original_deadline, effective_deadline, final_cutoff, late_policy, late_penalty_percent, max_marks, allowed_file_types, max_file_size_mb, max_resubmissions } = task;
  return { title, status, original_deadline, effective_deadline, final_cutoff, late_policy, late_penalty_percent, max_marks, allowed_file_types, max_file_size_mb, max_resubmissions };
}

export async function createTask(c: Client, actor: Actor, classSubjectId: string, type: TaskRow['type'], input: TaskInput): Promise<string> {
  await validateInput(c, type, input);
  const r = await one<{ id: string }>(
    c,
    `INSERT INTO tasks (class_subject_id, type, title, description, instructions, grading_criteria, max_marks, publish_at,
                        original_deadline, effective_deadline, final_cutoff, late_policy, late_penalty_percent, late_penalty_cap_percent,
                        missing_policy, allowed_file_types, max_file_size_mb, max_resubmissions, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
    [classSubjectId, type, input.title, input.description, input.instructions, input.gradingCriteria, input.maxMarks, input.publishAt,
     input.deadline, input.finalCutoff, input.latePolicy, input.latePenaltyPercent, input.latePenaltyCapPercent, input.missingPolicy,
     type === 'ppt' ? input.allowedFileTypes : [], input.maxFileSizeMb, input.maxResubmissions, actor.userId],
  );
  const id = r!.id;
  if (type === 'ppt' && input.ppt) await upsertPptConfig(c, id, input.ppt);
  const task = (await loadTask(c, id))!;
  await audit(c, actor, { action: 'task.created', entityType: 'task', entityId: id, classId: task.class_id, taskId: id, summary: `Created ${type} task "${input.title}"`, after: snapshot(task) });
  return id;
}

async function upsertPptConfig(c: Client, taskId: string, p: NonNullable<TaskInput['ppt']>) {
  const group = p.mode === 'group';
  await c.query(
    `INSERT INTO ppt_configs (task_id, mode, selection_mode, group_min_size, group_max_size, group_target_size, remainder_policy, balance_policy, selection_closes_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (task_id) DO UPDATE SET mode = EXCLUDED.mode, selection_mode = EXCLUDED.selection_mode, group_min_size = EXCLUDED.group_min_size,
       group_max_size = EXCLUDED.group_max_size, group_target_size = EXCLUDED.group_target_size, remainder_policy = EXCLUDED.remainder_policy,
       balance_policy = EXCLUDED.balance_policy, selection_closes_at = EXCLUDED.selection_closes_at`,
    [taskId, p.mode, p.selectionMode, group ? p.groupMinSize : null, group ? p.groupMaxSize : null, group ? p.groupTargetSize : null,
     p.remainderPolicy, p.balancePolicy, p.selectionMode === 'auto' ? null : (p.selectionClosesAt ?? null)],
  );
}

export async function updateTask(c: Client, actor: Actor, task: TaskRow, input: TaskInput, expectedVersion: number) {
  if (task.version !== expectedVersion) throw conflict('This task was changed by someone else. Reload it and apply your changes again.');
  if (task.status === 'cancelled') throw conflict('Cancelled tasks cannot be edited');
  await validateInput(c, task.type, input);
  const before = snapshot(task);

  if (task.status === 'draft') {
    await c.query(
      `UPDATE tasks SET title=$2, description=$3, instructions=$4, grading_criteria=$5, max_marks=$6, publish_at=$7,
              original_deadline=$8, effective_deadline=$8, final_cutoff=$9, late_policy=$10, late_penalty_percent=$11, late_penalty_cap_percent=$12,
              missing_policy=$13, allowed_file_types=$14, max_file_size_mb=$15, max_resubmissions=$16, updated_at=now(), version=version+1
        WHERE id=$1`,
      [task.id, input.title, input.description, input.instructions, input.gradingCriteria, input.maxMarks, input.publishAt, input.deadline,
       input.finalCutoff, input.latePolicy, input.latePenaltyPercent, input.latePenaltyCapPercent, input.missingPolicy,
       task.type === 'ppt' ? input.allowedFileTypes : [], input.maxFileSizeMb, input.maxResubmissions],
    );
  } else {
    // After publication, deadlines change only through the audited extension workflow and the
    // late policy is locked so every student is graded under the rules they were given.
    const changedLocked =
      input.deadline.getTime() !== new Date(task.original_deadline).getTime() ||
      input.finalCutoff.getTime() !== new Date(task.final_cutoff).getTime() ||
      input.latePolicy !== task.late_policy || input.latePenaltyPercent !== Number(task.late_penalty_percent) ||
      input.latePenaltyCapPercent !== Number(task.late_penalty_cap_percent) || input.missingPolicy !== task.missing_policy;
    if (changedLocked) throw conflict('Deadlines and late policy are locked after publication. Use a deadline extension instead.');
    if (input.maxMarks !== Number(task.max_marks)) {
      const graded = await one(c, `SELECT 1 FROM marks WHERE task_id = $1 AND raw_score IS NOT NULL LIMIT 1`, [task.id]);
      if (graded) throw conflict('Maximum marks cannot change once marks have been entered');
    }
    await c.query(
      `UPDATE tasks SET title=$2, description=$3, instructions=$4, grading_criteria=$5, max_marks=$6, allowed_file_types=$7,
              max_file_size_mb=$8, max_resubmissions=$9, updated_at=now(), version=version+1 WHERE id=$1`,
      [task.id, input.title, input.description, input.instructions, input.gradingCriteria, input.maxMarks,
       task.type === 'ppt' ? input.allowedFileTypes : [], input.maxFileSizeMb, input.maxResubmissions],
    );
  }

  if (task.type === 'ppt' && input.ppt) {
    const published = await allocationPublished(c, task.id);
    if (published) {
      const p = input.ppt;
      const same = p.mode === task.ppt_mode && p.selectionMode === task.selection_mode &&
        (p.mode === 'individual' || (p.groupMinSize === task.group_min_size && p.groupMaxSize === task.group_max_size && p.groupTargetSize === task.group_target_size));
      if (!same) throw conflict('PPT mode and group sizes are locked once the allocation is published');
      await c.query('UPDATE ppt_configs SET selection_closes_at = $2 WHERE task_id = $1', [task.id, p.selectionMode === 'auto' ? null : (p.selectionClosesAt ?? null)]);
    } else {
      await upsertPptConfig(c, task.id, input.ppt);
      await c.query('DELETE FROM allocation_drafts WHERE task_id = $1', [task.id]);
    }
  }
  const after = (await loadTask(c, task.id))!;
  await audit(c, actor, { action: 'task.updated', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id, summary: `Updated task "${after.title}"`, before, after: snapshot(after) });
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

export async function ensureCollectionEntries(c: Queryable, task: Pick<TaskRow, 'id' | 'class_id' | 'type'>) {
  if (task.type !== 'assignment' && task.type !== 'record') return;
  await c.query(
    `INSERT INTO collection_entries (task_id, enrollment_id)
     SELECT $1, e.id FROM enrollments e WHERE e.class_id = $2 AND e.status = 'active'
     ON CONFLICT (task_id, enrollment_id) DO NOTHING`,
    [task.id, task.class_id],
  );
}

export async function publishTask(c: Client, actor: Actor, task: TaskRow) {
  if (task.status !== 'draft') throw conflict('Only draft tasks can be published');
  const now = await dbNow(c);
  if (new Date(task.final_cutoff) <= now) throw badRequest('The final cutoff has already passed; update the deadlines before publishing');
  if (task.type === 'ppt') {
    const topics = await one(c, 'SELECT count(*)::int AS n FROM ppt_topics WHERE task_id = $1 AND is_active', [task.id]);
    if (!topics?.n) throw badRequest('Add at least one topic before publishing a PPT task');
  } else if (task.type === 'lab') {
    const steps = await one(c, 'SELECT count(*)::int AS n FROM lab_steps WHERE task_id = $1 AND is_active', [task.id]);
    if (!steps?.n) throw badRequest('Add at least one step before publishing a lab practical');
  } else {
    const paper = await one(c, `SELECT 1 FROM task_files WHERE task_id = $1 AND is_current AND kind IN ('question_paper','instructions')`, [task.id]);
    if (!paper) throw badRequest('Upload the question paper or instruction PDF before publishing');
  }
  await c.query(`UPDATE tasks SET status = 'published', published_at = now(), published_by = $2, updated_at = now(), version = version + 1 WHERE id = $1`, [task.id, actor.userId]);
  await ensureCollectionEntries(c, task);
  await audit(c, actor, { action: 'task.published', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id, summary: `Published ${task.type} task "${task.title}"` });
  const recipients = [...(await studentUserIdsOfClass(c, task.class_id)), ...(await crUserIdsFor(c, task.class_id, task.class_subject_id))];
  const typeLabel = TYPE_NAME[task.type];
  await notify(c, recipients, {
    type: 'task_published', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `task-published:${task.id}`,
    title: `New ${typeLabel}: ${task.title}`, body: `${task.subject_code} · due ${new Date(task.effective_deadline).toISOString()}`,
  });
}

export async function cancelTask(c: Client, actor: Actor, task: TaskRow, reason: string) {
  if (task.status === 'cancelled') throw conflict('Task is already cancelled');
  await c.query(`UPDATE tasks SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = $3, updated_at = now(), version = version + 1 WHERE id = $1`, [task.id, actor.userId, reason]);
  await audit(c, actor, { action: 'task.cancelled', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id, summary: `Cancelled task "${task.title}"`, reason, before: { status: task.status }, after: { status: 'cancelled' } });
  if (task.published_at) {
    await notify(c, await studentUserIdsOfClass(c, task.class_id), {
      type: 'task_cancelled', taskId: task.id, link: `/tasks/${task.id}`, dedupeKey: `task-cancelled:${task.id}`,
      title: `Cancelled: ${task.title}`, body: reason,
    });
  }
}

export async function extendDeadline(c: Client, actor: Actor & { userId: string }, task: TaskRow, newDeadline: Date, newCutoff: Date, reason: string) {
  if (task.status === 'cancelled' || task.status === 'draft') throw conflict('Deadlines of draft tasks are edited directly; cancelled tasks cannot be extended');
  const settings = await getSettings(c);
  const prevDeadline = new Date(task.effective_deadline);
  const prevCutoff = new Date(task.final_cutoff);
  if (newDeadline < prevDeadline) throw badRequest('An extension cannot move the deadline earlier');
  if (newCutoff < prevCutoff) throw badRequest('An extension cannot move the final cutoff earlier');
  if (newCutoff < newDeadline) throw badRequest('The final cutoff cannot be earlier than the deadline');
  if (newDeadline.getTime() === prevDeadline.getTime() && newCutoff.getTime() === prevCutoff.getTime()) throw badRequest('Nothing changed');
  const maxMs = settings.max_extension_days * 86_400_000;
  if (newDeadline.getTime() - new Date(task.original_deadline).getTime() > maxMs) {
    throw badRequest(`Extensions are limited to ${settings.max_extension_days} days after the original deadline`);
  }
  const now = await dbNow(c);
  const reopen = task.status === 'closed' && newCutoff > now;
  await c.query(
    `INSERT INTO deadline_changes (task_id, prev_effective_deadline, new_effective_deadline, prev_final_cutoff, new_final_cutoff, reason, changed_by, changed_by_role)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [task.id, prevDeadline, newDeadline, prevCutoff, newCutoff, reason, actor.userId, actor.role],
  );
  await c.query(
    `UPDATE tasks SET effective_deadline = $2, final_cutoff = $3, updated_at = now(), version = version + 1,
            status = CASE WHEN $4 THEN 'published'::task_status ELSE status END,
            cutoff_processed_at = CASE WHEN $4 THEN NULL ELSE cutoff_processed_at END
      WHERE id = $1`,
    [task.id, newDeadline, newCutoff, reopen],
  );
  let removedZeros = 0;
  if (reopen) {
    await c.query(`UPDATE submissions SET status = 'pending', updated_at = now() WHERE task_id = $1 AND status = 'missing'`, [task.id]);
    const del = await c.query(`DELETE FROM marks WHERE task_id = $1 AND is_proposed_zero AND status <> 'finalized' RETURNING id`, [task.id]);
    removedZeros = del.rowCount ?? 0;
  }
  const late = await reevaluateLateness(c, task, actor, Math.round((newDeadline.getTime() - prevDeadline.getTime()) / 1000));
  await audit(c, actor, {
    action: 'task.deadline_extended', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id, reason,
    summary: `Extended deadline of "${task.title}"${reopen ? ' and reopened submissions' : ''}${removedZeros ? `; withdrew ${removedZeros} proposed zero mark(s)` : ''}`
      + `${late.noLongerLate ? `; ${late.noLongerLate} item(s) no longer late` : ''}${late.marksRecalculated ? `; recalculated ${late.marksRecalculated} unfinalized penalty(ies)` : ''}`
      + `${late.finalizedAffected ? `; ${late.finalizedAffected} finalized mark(s) still carry the previous penalty and may need correction` : ''}`,
    before: { effective_deadline: prevDeadline, final_cutoff: prevCutoff }, after: { effective_deadline: newDeadline, final_cutoff: newCutoff },
  });
  const recipients = [...(await studentUserIdsOfClass(c, task.class_id)), ...(await crUserIdsFor(c, task.class_id, task.class_subject_id))];
  await notify(c, recipients, {
    type: 'deadline_extended', taskId: task.id, link: `/tasks/${task.id}`,
    dedupeKey: `deadline:${task.id}:${newDeadline.toISOString()}:${newCutoff.toISOString()}`,
    title: `Deadline extended: ${task.title}`, body: `New deadline ${newDeadline.toISOString()} · final cutoff ${newCutoff.toISOString()}. Reason: ${reason}`,
  });
}

/**
 * An extension applies to work already received. Extensions only move the deadline later, so the
 * new lateness is the recorded lateness minus the shift (this also holds for work that was returned
 * and re-collected, whose lateness was fixed at first collection). Unfinalized penalties are
 * recalculated; finalized marks are left for the audited correction workflow and only counted.
 */
async function reevaluateLateness(c: Client, task: TaskRow, actor: Actor, shiftSeconds: number) {
  const result = { noLongerLate: 0, marksRecalculated: 0, finalizedAffected: 0 };
  if (shiftSeconds <= 0) return result;
  await c.query(
    `UPDATE submission_versions v SET late_seconds = GREATEST(0, v.late_seconds - $2), is_late = v.late_seconds - $2 > 0
       FROM submissions s WHERE s.id = v.submission_id AND s.task_id = $1 AND v.is_late`, [task.id, shiftSeconds]);
  const subs = await c.query(
    `UPDATE submissions SET late_seconds = GREATEST(0, late_seconds - $2), is_late = late_seconds - $2 > 0, updated_at = now(),
            status = CASE WHEN status = 'submitted_late' AND late_seconds - $2 <= 0 THEN 'submitted'::submission_status ELSE status END
      WHERE task_id = $1 AND is_late RETURNING is_late`, [task.id, shiftSeconds]);
  const cols = await c.query(
    `UPDATE collection_entries SET late_seconds = GREATEST(0, late_seconds - $2), is_late = late_seconds - $2 > 0, updated_at = now()
      WHERE task_id = $1 AND is_late RETURNING is_late`, [task.id, shiftSeconds]);
  await c.query(
    `UPDATE lab_attempts a SET late_seconds = GREATEST(0, a.late_seconds - $2), is_late = a.late_seconds - $2 > 0
       FROM lab_work w WHERE w.id = a.lab_work_id AND w.task_id = $1 AND a.is_late`, [task.id, shiftSeconds]);
  const labs = await c.query(
    `UPDATE lab_work SET late_seconds = GREATEST(0, late_seconds - $2), is_late = late_seconds - $2 > 0, updated_at = now()
      WHERE task_id = $1 AND is_late RETURNING is_late`, [task.id, shiftSeconds]);
  result.noLongerLate = [...subs.rows, ...cols.rows, ...labs.rows].filter((r) => !r.is_late).length;

  const marks = await many(c, `
    SELECT m.id, m.status, m.raw_score, m.final_score, m.penalty_percent, m.feedback,
           ${task.type === 'ppt' ? 'coalesce(sb.late_seconds, 0)' : task.type === 'lab' ? 'coalesce(lw.late_seconds, 0)' : 'coalesce(ce.late_seconds, 0)'} AS late_seconds
      FROM marks m
      LEFT JOIN group_members gm ON gm.task_id = m.task_id AND gm.enrollment_id = m.enrollment_id AND gm.left_at IS NULL
      LEFT JOIN submissions sb ON sb.group_id = gm.group_id
      LEFT JOIN collection_entries ce ON ce.task_id = m.task_id AND ce.enrollment_id = m.enrollment_id
      LEFT JOIN lab_work lw ON lw.task_id = m.task_id AND lw.enrollment_id = m.enrollment_id
     WHERE m.task_id = $1 AND m.raw_score IS NOT NULL FOR UPDATE OF m`, [task.id]);
  for (const m of marks) {
    const penalty = penaltyForLateSeconds(task, Number(m.late_seconds));
    if (penalty === Number(m.penalty_percent)) continue;
    if (m.status === 'finalized') { result.finalizedAffected++; continue; }
    const final = applyPenalty(Number(m.raw_score), penalty);
    await c.query('UPDATE marks SET penalty_percent = $2, final_score = $3, updated_at = now(), version = version + 1 WHERE id = $1', [m.id, penalty, final]);
    await c.query(
      `INSERT INTO mark_revisions (mark_id, action, prev_status, new_status, prev_raw_score, new_raw_score, prev_final_score, new_final_score, prev_feedback, new_feedback, actor_id, actor_role, reason)
       VALUES ($1, 'update', $2, $2, $3, $3, $4, $5, $6, $6, $7, $8, 'Late penalty recalculated after deadline extension')`,
      [m.id, m.status, m.raw_score, m.final_score, final, m.feedback, actor.userId, actor.role]);
    result.marksRecalculated++;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Topics
// ---------------------------------------------------------------------------

export interface TopicInput {
  id?: string;
  title: string;
  description: string;
  capacity: number | null;
  selectable: boolean;
}

export async function replaceTopics(c: Client, actor: Actor, task: TaskRow, topics: TopicInput[]) {
  if (task.type !== 'ppt') throw badRequest('Topics apply to PPT tasks only');
  if (task.status === 'cancelled' || task.status === 'closed') throw conflict('Topics cannot change on a closed or cancelled task');
  const titles = topics.map((t) => t.title.trim().toLowerCase());
  if (new Set(titles).size !== titles.length) throw badRequest('Topic titles must be unique');
  const existing = await many(c, 'SELECT id, title, is_active FROM ppt_topics WHERE task_id = $1 FOR UPDATE', [task.id]);
  const keepIds = new Set(topics.map((t) => t.id).filter(Boolean));
  const removed = existing.filter((e) => e.is_active && !keepIds.has(e.id));
  if (removed.length) {
    const used = await many(c, `SELECT DISTINCT t.title FROM ppt_groups g JOIN ppt_topics t ON t.id = g.topic_id WHERE g.topic_id = ANY($1) AND g.status = 'active'`, [removed.map((r) => r.id)]);
    if (used.length) throw conflict(`These topics are assigned to students and cannot be removed: ${used.map((u) => u.title).join(', ')}`);
    await c.query('UPDATE ppt_topics SET is_active = false WHERE id = ANY($1)', [removed.map((r) => r.id)]);
  }
  for (const [i, t] of topics.entries()) {
    if (t.id) {
      const row = existing.find((e) => e.id === t.id);
      if (!row) throw badRequest('Unknown topic id');
      await c.query('UPDATE ppt_topics SET title=$2, description=$3, capacity=$4, selectable=$5, sort_order=$6, is_active=true WHERE id=$1', [t.id, t.title.trim(), t.description, t.capacity, t.selectable, i]);
    } else {
      const sameTitle = existing.find((e) => e.title.toLowerCase() === t.title.trim().toLowerCase());
      if (sameTitle) {
        await c.query('UPDATE ppt_topics SET description=$2, capacity=$3, selectable=$4, sort_order=$5, is_active=true WHERE id=$1', [sameTitle.id, t.description, t.capacity, t.selectable, i]);
      } else {
        await c.query('INSERT INTO ppt_topics (task_id, title, description, capacity, selectable, sort_order) VALUES ($1,$2,$3,$4,$5,$6)', [task.id, t.title.trim(), t.description, t.capacity, t.selectable, i]);
      }
    }
  }
  await audit(c, actor, {
    action: 'task.topics_updated', entityType: 'task', entityId: task.id, classId: task.class_id, taskId: task.id,
    summary: `Set ${topics.length} topic(s) on "${task.title}"${removed.length ? `, removed ${removed.length}` : ''}`,
    after: { topics: topics.map((t) => ({ title: t.title, capacity: t.capacity })) },
  });
}

export async function listTopics(q: Queryable, taskId: string) {
  return many(q, `SELECT t.id, t.title, t.description, t.capacity, t.selectable, t.sort_order,
                         (SELECT count(*)::int FROM ppt_groups g WHERE g.topic_id = t.id AND g.status = 'active') AS assigned_count
                    FROM ppt_topics t WHERE t.task_id = $1 AND t.is_active ORDER BY t.sort_order, t.title`, [taskId]);
}

export function assertManage(perms: TaskPermissions) {
  if (!perms.manage) throw forbidden('Only a teacher assigned to this subject can do this');
}
