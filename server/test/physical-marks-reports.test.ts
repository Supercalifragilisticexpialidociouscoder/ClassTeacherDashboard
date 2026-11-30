import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApiError, type Session, api, raw, upload } from '../scripts/lib/inject-client.js';
import { makePdf } from '../scripts/lib/sample-files.js';
import { many, one } from '../src/db/pool.js';
import { processCutoffs, runJobsOnce, sendDeadlineNotices } from '../src/services/jobs.js';
import { notify } from '../src/services/notifications.js';
import { type TestContext, setDeadlines, setup, taskPayload } from './helpers.js';

let ctx: TestContext;
let teacherA: Session;
let teacherB: Session;
let cr: Session;
let crLab: Session;

const code = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as ApiError).status; } };

beforeAll(async () => {
  ctx = await setup({ students: 10 });
  teacherA = await ctx.as(ctx.fx.users.teacherA.email);
  teacherB = await ctx.as(ctx.fx.users.teacherB.email);
  cr = await ctx.as(ctx.fx.users.crA.email);
  crLab = await ctx.as(ctx.fx.users.crLab.email);
});
afterAll(async () => { await ctx.close(); });

async function physicalTask(teacher: Session, classSubjectId: string, type: 'assignment' | 'record', extra: Record<string, unknown> = {}) {
  const { id } = await api(ctx.app, teacher, 'POST', '/api/tasks', taskPayload(classSubjectId, type, extra));
  await upload(ctx.app, teacher, `/api/tasks/${id}/files?kind=question_paper`, 'question-paper.pdf', makePdf(['Question paper', 'Answer all questions']));
  await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/publish`);
  return id as string;
}

describe('assignment question papers and physical collection', () => {
  let id: string;
  beforeAll(async () => { id = await physicalTask(teacherB, ctx.fx.csDb, 'assignment'); });

  it('students download the real stored question paper; downloads are tracked but are not submissions', async () => {
    const student = await ctx.as(ctx.fx.studentsA[4].email);
    const detail = await api(ctx.app, student, 'GET', `/api/tasks/${id}`);
    const qp = detail.files.find((f: any) => f.kind === 'question_paper');
    const res = await raw(ctx.app, student, 'GET', `/api/files/${qp.file_id}/download`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await one(ctx.pool, 'SELECT count(*)::int AS n FROM file_downloads WHERE file_id = $1 AND user_id = $2', [qp.file_id, ctx.fx.studentsA[4].id])).n).toBe(1);
    expect((await api(ctx.app, student, 'GET', `/api/tasks/${id}`)).my.status).toBe('pending');
    // A student from another class cannot download it.
    const other = await ctx.as(ctx.fx.studentsB[0].email);
    expect((await raw(ctx.app, other, 'GET', `/api/files/${qp.file_id}/download`)).statusCode).toBe(404);
  });

  it('only an assigned CR can confirm collection; the server records who and when', async () => {
    const target = ctx.fx.studentsA[4];
    // Teachers, students and CRs scoped to another subject cannot confirm.
    expect(await code(api(ctx.app, teacherB, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'confirm', enrollmentIds: [target.enrollmentId] }))).toBe(403);
    expect(await code(api(ctx.app, await ctx.as(target.email), 'POST', `/api/tasks/${id}/collection/actions`, { action: 'confirm', enrollmentIds: [target.enrollmentId] }))).toBe(403);
    expect(await code(api(ctx.app, crLab, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'confirm', enrollmentIds: [target.enrollmentId] }))).toBe(403);

    const r = await api(ctx.app, cr, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'confirm', enrollmentIds: [target.enrollmentId, ctx.fx.studentsA[5].enrollmentId] });
    expect(r.updated).toBe(2);
    const entry = await one(ctx.pool, 'SELECT status, collected_by, collected_at, is_late FROM collection_entries WHERE task_id = $1 AND enrollment_id = $2', [id, target.enrollmentId]);
    expect(entry.status).toBe('collected');
    expect(entry.collected_by).toBe(ctx.fx.users.crA.id);
    expect(Math.abs(new Date(entry.collected_at).getTime() - Date.now())).toBeLessThan(60_000);
    expect(entry.is_late).toBe(false);

    // Duplicate confirmation is refused with who/when.
    const dup = await api(ctx.app, cr, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'confirm', enrollmentIds: [target.enrollmentId] }).catch((e) => e);
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toMatch(/Already collected by/);

    // Corrections need a reason and keep history.
    expect(await code(api(ctx.app, cr, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'undo_collection', enrollmentIds: [ctx.fx.studentsA[5].enrollmentId] }))).toBe(400);
    await api(ctx.app, cr, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'undo_collection', enrollmentIds: [ctx.fx.studentsA[5].enrollmentId], reason: 'Marked the wrong student' });
    const hist = await api(ctx.app, teacherB, 'GET', `/api/tasks/${id}/collection/${ctx.fx.studentsA[5].enrollmentId}/history`);
    expect(hist.events.map((e: any) => `${e.from_status}>${e.to_status}`)).toEqual(['not_collected>collected', 'collected>not_collected']);
    expect(hist.events[1].reason).toBe('Marked the wrong student');

    // The teacher received a collection summary.
    const summary = await one(ctx.pool, `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'collection_summary' AND task_id = $2`, [ctx.fx.users.teacherB.id, id]);
    expect(summary.n).toBe(1);
  });
});

describe('observation records: CR verification gates the teacher review queue', () => {
  it('a record must be collected and checked before it can receive a non-zero mark', async () => {
    const id = await physicalTask(teacherA, ctx.fx.csLab, 'record');
    const [s1, s2, s3] = ctx.fx.studentsA.slice(3, 6);
    // crLab (LAB-scoped CR) handles records for this subject.
    await api(ctx.app, crLab, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'confirm', enrollmentIds: [s1.enrollmentId, s2.enrollmentId] });
    await api(ctx.app, crLab, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'verify', enrollmentIds: [s1.enrollmentId] });
    await api(ctx.app, crLab, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'return', enrollmentIds: [s2.enrollmentId], reason: 'Experiment 3 output missing' });

    const marks = await api(ctx.app, teacherA, 'GET', `/api/tasks/${id}/marks`);
    const row = (eid: string) => marks.rows.find((r: any) => r.enrollment_id === eid);
    expect(row(s1.enrollmentId).gradable).toBe(true);
    expect(row(s2.enrollmentId).gradable).toBe(false);
    expect(row(s3.enrollmentId).gradable).toBe(false);
    expect(row(s3.enrollmentId).work_status).toBe('pending');

    const bad = await api(ctx.app, teacherA, 'PUT', `/api/tasks/${id}/marks`, { entries: [{ enrollmentId: s3.enrollmentId, rawScore: 15 }] }).catch((e) => e);
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/collected and checked/);
    await api(ctx.app, teacherA, 'PUT', `/api/tasks/${id}/marks`, { entries: [{ enrollmentId: s1.enrollmentId, rawScore: 18, feedback: 'Neat work' }] });
    const st = await api(ctx.app, await ctx.as(s2.email), 'GET', `/api/tasks/${id}`);
    expect(st.my.status).toBe('correction_required');
    expect(st.my.collection.correctionReason).toBe('Experiment 3 output missing');
  });
});

describe('grading and finalization', () => {
  let id: string;
  let students: typeof ctx.fx.studentsA;
  beforeAll(async () => {
    id = await physicalTask(teacherB, ctx.fx.csDb, 'assignment', { maxMarks: 25 });
    students = ctx.fx.studentsA.slice(2, 6);
    await api(ctx.app, cr, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'confirm', enrollmentIds: students.map((s) => s.enrollmentId) });
  });

  it('validates marks against the maximum and restricts entry to the subject teacher', async () => {
    expect(await code(api(ctx.app, teacherB, 'PUT', `/api/tasks/${id}/marks`, { entries: [{ enrollmentId: students[0].enrollmentId, rawScore: 26 }] }))).toBe(400);
    expect(await code(api(ctx.app, teacherB, 'PUT', `/api/tasks/${id}/marks`, { entries: [{ enrollmentId: students[0].enrollmentId, rawScore: 12.345 }] }))).toBe(400);
    expect(await code(api(ctx.app, cr, 'PUT', `/api/tasks/${id}/marks`, { entries: [{ enrollmentId: students[0].enrollmentId, rawScore: 20 }] }))).toBe(403);
    expect(await code(api(ctx.app, await ctx.as(ctx.fx.users.classTeacher.email), 'PUT', `/api/tasks/${id}/marks`, { entries: [{ enrollmentId: students[0].enrollmentId, rawScore: 20 }] }))).toBe(403);
    await api(ctx.app, teacherB, 'PUT', `/api/tasks/${id}/marks`, { entries: students.map((s, i) => ({ enrollmentId: s.enrollmentId, rawScore: 20 + i, feedback: 'ok' })) });
  });

  it('enforces draft → reviewed → finalized and who may finalize', async () => {
    const ids = students.slice(0, 2).map((s) => s.enrollmentId);
    // Cannot finalize drafts directly.
    const ct = await ctx.as(ctx.fx.users.classTeacher.email);
    expect(await code(api(ctx.app, ct, 'POST', `/api/tasks/${id}/marks/finalize`, { enrollmentIds: ids }))).toBe(400);
    await api(ctx.app, teacherB, 'POST', `/api/tasks/${id}/marks/review`, { enrollmentIds: ids });
    // teacherB's mapping has can_finalize = false; CRs never finalize without a grant; students never.
    expect(await code(api(ctx.app, teacherB, 'POST', `/api/tasks/${id}/marks/finalize`, { enrollmentIds: ids }))).toBe(403);
    expect(await code(api(ctx.app, cr, 'POST', `/api/tasks/${id}/marks/finalize`, { enrollmentIds: ids }))).toBe(403);
    const s0 = await ctx.as(students[0].email);
    expect(await code(api(ctx.app, s0, 'GET', `/api/tasks/${id}/marks`))).toBe(403);
    // The class teacher (can_finalize) finalizes.
    await api(ctx.app, ct, 'POST', `/api/tasks/${id}/marks/finalize`, { enrollmentIds: ids });
    // Marks are for teachers only: even finalized marks never reach the student, by any route.
    const mine = await api(ctx.app, s0, 'GET', `/api/tasks/${id}`);
    expect(mine.my).not.toHaveProperty('mark');
    expect(mine.task.max_marks).toBeUndefined();
    const list = await api(ctx.app, s0, 'GET', '/api/tasks?as=student');
    expect(JSON.stringify(list)).not.toMatch(/"(mark|max_marks|final_score|raw_score|marks_finalized)"/);
    expect(await code(api(ctx.app, s0, 'GET', '/api/me/marks'))).toBe(404);
    expect(await code(api(ctx.app, cr, 'GET', `/api/tasks/${id}/marks`))).toBe(403);
    const notes = await api(ctx.app, s0, 'GET', '/api/notifications');
    expect(JSON.stringify(notes)).not.toMatch(/marks/i);
    const audit = await one(ctx.pool, `SELECT actor_id, actor_role FROM audit_events WHERE action = 'marks.finalized' AND task_id = $1 LIMIT 1`, [id]);
    expect(audit).toEqual({ actor_id: ctx.fx.users.classTeacher.id, actor_role: 'class_teacher' });
  });

  it('finalized marks cannot be silently modified — only corrected with a reason, preserving history', async () => {
    const eid = students[0].enrollmentId;
    expect(await code(api(ctx.app, teacherB, 'PUT', `/api/tasks/${id}/marks`, { entries: [{ enrollmentId: eid, rawScore: 10 }] }))).toBe(400);
    const mark = await one(ctx.pool, 'SELECT id, final_score FROM marks WHERE task_id = $1 AND enrollment_id = $2', [id, eid]);
    // Even direct SQL is blocked by the database trigger.
    await expect(ctx.pool.query('UPDATE marks SET raw_score = 1, final_score = 1 WHERE id = $1', [mark.id])).rejects.toThrow(/correction workflow/);
    await expect(ctx.pool.query('DELETE FROM marks WHERE id = $1', [mark.id])).rejects.toThrow(/cannot be deleted/);
    // Correction by an authorised finalizer with a reason.
    const ct = await ctx.as(ctx.fx.users.classTeacher.email);
    expect(await code(api(ctx.app, ct, 'POST', `/api/marks/${mark.id}/correct`, { rawScore: 22, reason: 'no' }))).toBe(400);
    expect(await code(api(ctx.app, teacherB, 'POST', `/api/marks/${mark.id}/correct`, { rawScore: 22, reason: 'Re-totalled answer 4' }))).toBe(403);
    await api(ctx.app, ct, 'POST', `/api/marks/${mark.id}/correct`, { rawScore: 22, feedback: 'ok', reason: 'Re-totalled answer 4' });
    const hist = await api(ctx.app, ct, 'GET', `/api/marks/${mark.id}/history`);
    const corr = hist.revisions.find((r: any) => r.action === 'correct');
    expect(corr).toMatchObject({ prev_raw_score: 20, new_raw_score: 22, reason: 'Re-totalled answer 4', actor_role: 'class_teacher' });
    expect(hist.revisions.map((r: any) => r.action)).toEqual(['enter', 'review', 'finalize', 'correct']);
  });
});

describe('cutoff processing, notifications and reports', () => {
  it('records final non-submission, proposes (never finalizes) zeros, and is idempotent', async () => {
    const id = await physicalTask(teacherA, ctx.fx.csNet, 'assignment', { missingPolicy: 'propose_zero' });
    const collected = ctx.fx.studentsA.slice(0, 3);
    await api(ctx.app, cr, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'confirm', enrollmentIds: collected.map((s) => s.enrollmentId) });
    await setDeadlines(ctx.pool, id, -48, -1);

    // Report before processing: everyone else is "missing" (cutoff passed) — matches the database.
    const report = await api(ctx.app, teacherA, 'GET', `/api/reports/uncollected-assignments?taskId=${id}`);
    const activeCount = (await one(ctx.pool, `SELECT count(*)::int AS n FROM enrollments WHERE class_id = $1 AND status = 'active'`, [ctx.fx.classA])).n;
    const notCollected = await many(ctx.pool, `SELECT e.roll_number FROM collection_entries ce JOIN enrollments e ON e.id = ce.enrollment_id WHERE ce.task_id = $1 AND ce.status = 'not_collected' AND e.status = 'active'`, [id]);
    expect(report.rows).toHaveLength(activeCount - 3);
    expect(report.rows.map((r: any) => r.roll_number).sort()).toEqual(notCollected.map((r) => r.roll_number).sort());
    expect(report.rows.every((r: any) => r.status === 'missing' && r.penalty === 'Zero will be proposed')).toBe(true);

    expect(await processCutoffs(ctx.pool)).toBeGreaterThanOrEqual(1);
    expect(await processCutoffs(ctx.pool)).toBe(0);
    const zeros = await many(ctx.pool, `SELECT status, raw_score, is_proposed_zero FROM marks WHERE task_id = $1`, [id]);
    expect(zeros).toHaveLength(activeCount - 3);
    expect(zeros.every((z) => z.status === 'draft' && z.raw_score === 0 && z.is_proposed_zero)).toBe(true);
    const task = await one(ctx.pool, 'SELECT status FROM tasks WHERE id = $1', [id]);
    expect(task.status).toBe('closed');
    const finalNotices = await one(ctx.pool, `SELECT count(*)::int AS n FROM notifications WHERE task_id = $1 AND type = 'final_non_submission'`, [id]);
    expect(finalNotices.n).toBe(activeCount - 3 + 1); // students + one teacher summary
    const after = await api(ctx.app, teacherA, 'GET', `/api/reports/uncollected-assignments?taskId=${id}&format=csv`).catch((e) => e);
    expect(typeof after).toBe('string');
    expect(after.split('\r\n')[0]).toContain('Roll number');
  });

  it('retried notifications and repeated job runs never duplicate', async () => {
    const userId = ctx.fx.studentsA[7].id;
    const n1 = await notify(ctx.pool, [userId, userId], { type: 'reminder', title: 'Hello', dedupeKey: 'test:retry' });
    const n2 = await notify(ctx.pool, [userId], { type: 'reminder', title: 'Hello', dedupeKey: 'test:retry' });
    expect([n1, n2]).toEqual([1, 0]);

    const id = await physicalTask(teacherA, ctx.fx.csNet, 'assignment');
    await setDeadlines(ctx.pool, id, 5, 30);
    const first = await sendDeadlineNotices(ctx.pool);
    const second = await sendDeadlineNotices(ctx.pool);
    expect(first).toBeGreaterThan(0);
    expect(second).toBe(0);
    await runJobsOnce({ pool: ctx.pool });
    const dupes = await many(ctx.pool, `SELECT user_id, dedupe_key, count(*)::int AS n FROM notifications GROUP BY user_id, dedupe_key HAVING count(*) > 1`);
    expect(dupes).toEqual([]);

    // CR reminders are throttled to one per student per task per day.
    const r1 = await api(ctx.app, cr, 'POST', `/api/tasks/${id}/reminders`, {});
    const r2 = await api(ctx.app, cr, 'POST', `/api/tasks/${id}/reminders`, {});
    expect(r1.sent).toBeGreaterThan(0);
    expect(r2.sent).toBe(0);
  });

  it('missing-PPT report lists exactly the groups without a submission', async () => {
    const { id } = await api(ctx.app, teacherA, 'POST', '/api/tasks', taskPayload(ctx.fx.csNet, 'ppt'));
    await api(ctx.app, teacherA, 'PUT', `/api/tasks/${id}/topics`, { topics: [{ title: 'TCP congestion control' }, { title: 'BGP' }] });
    await api(ctx.app, teacherA, 'POST', `/api/tasks/${id}/publish`);
    await api(ctx.app, teacherA, 'POST', `/api/tasks/${id}/allocation/draft`, {});
    await api(ctx.app, teacherA, 'POST', `/api/tasks/${id}/allocation/publish`, {});
    const submitter = ctx.fx.studentsA[8];
    await upload(ctx.app, await ctx.as(submitter.email), `/api/tasks/${id}/submissions`, 'deck.pdf', makePdf(['TCP']));
    const report = await api(ctx.app, teacherA, 'GET', `/api/reports/missing-ppt?taskId=${id}`);
    const pending = await many(ctx.pool, `SELECT e.roll_number FROM submissions s JOIN group_members gm ON gm.group_id = s.group_id AND gm.left_at IS NULL
                                           JOIN enrollments e ON e.id = gm.enrollment_id WHERE s.task_id = $1 AND s.status = 'pending' AND e.status = 'active'`, [id]);
    expect(report.rows.map((r: any) => r.roll_number).sort()).toEqual(pending.map((p) => p.roll_number).sort());
    expect(report.rows.find((r: any) => r.roll_number === submitter.roll)).toBeUndefined();
    expect(report.rows[0]).toHaveProperty('topic_title');
    expect(report.rows[0].status).toBe('pending');
    // CRs can see this report; students cannot; CRs cannot see mark reports.
    expect(await code(api(ctx.app, cr, 'GET', `/api/reports/missing-ppt?taskId=${id}`))).toBe(200);
    expect(await code(api(ctx.app, cr, 'GET', '/api/reports/marks-awaiting-finalization'))).toBe(403);
    expect(await code(api(ctx.app, await ctx.as(ctx.fx.studentsA[9].email), 'GET', '/api/reports/missing-ppt'))).toBe(403);
    // A teacher with no teaching assignment has no report access at all...
    expect(await code(api(ctx.app, await ctx.as(ctx.fx.users.outsider.email), 'GET', `/api/reports/missing-ppt?taskId=${id}`))).toBe(403);
    // ...and a teacher of a different subject in the same class sees none of this task's rows.
    const other = await api(ctx.app, teacherB, 'GET', `/api/reports/missing-ppt?taskId=${id}`);
    expect(other.rows).toHaveLength(0);
  });
});

describe('audit trail', () => {
  it('records critical changes with actor, role and before/after, and is append-only', async () => {
    const actions = (await many(ctx.pool, 'SELECT DISTINCT action FROM audit_events')).map((r) => r.action);
    for (const a of ['auth.login', 'task.created', 'task.published', 'task.file_added', 'collection.confirm', 'collection.undo_collection',
      'marks.entered', 'marks.reviewed', 'marks.finalized', 'marks.corrected', 'allocation.published', 'task.cutoff_processed']) {
      expect(actions, a).toContain(a);
    }
    const e = await one(ctx.pool, `SELECT * FROM audit_events WHERE action = 'marks.corrected' LIMIT 1`);
    expect(e.actor_id).toBe(ctx.fx.users.classTeacher.id);
    expect(e.reason).toBe('Re-totalled answer 4');
    expect(e.before).toMatchObject({ raw_score: 20 });
    expect(e.after).toMatchObject({ raw_score: 22 });
    expect(e.request_id).toBeTruthy();
    await expect(ctx.pool.query('UPDATE audit_events SET summary = $1 WHERE id = $2', ['tampered', e.id])).rejects.toThrow(/append-only/);
    await expect(ctx.pool.query('DELETE FROM audit_events WHERE id = $1', [e.id])).rejects.toThrow(/append-only/);
    // No secrets in audit payloads.
    const leaked = await one(ctx.pool, `SELECT count(*)::int AS n FROM audit_events WHERE before::text ~* 'password|token' OR after::text ~* 'password_hash|token'`);
    expect(leaked.n).toBe(0);
  });
});

describe('regressions found in browser testing', () => {
  it('a deadline extension clears lateness of work already received and recalculates unfinalized penalties', async () => {
    const id = await physicalTask(teacherA, ctx.fx.csNet, 'assignment', { latePolicy: 'flat_percent', latePenaltyPercent: 20 });
    const [lateDraft, lateFinal] = ctx.fx.studentsA.slice(6, 8);
    await setDeadlines(ctx.pool, id, -2, 5);
    await api(ctx.app, cr, 'POST', `/api/tasks/${id}/collection/actions`, { action: 'confirm', enrollmentIds: [lateDraft.enrollmentId, lateFinal.enrollmentId] });
    await api(ctx.app, teacherA, 'PUT', `/api/tasks/${id}/marks`, { entries: [{ enrollmentId: lateDraft.enrollmentId, rawScore: 10 }, { enrollmentId: lateFinal.enrollmentId, rawScore: 10 }] });
    await api(ctx.app, teacherA, 'POST', `/api/tasks/${id}/marks/review`, { enrollmentIds: [lateFinal.enrollmentId] });
    await api(ctx.app, teacherA, 'POST', `/api/tasks/${id}/marks/finalize`, { enrollmentIds: [lateFinal.enrollmentId] });
    const before = await one(ctx.pool, 'SELECT penalty_percent, final_score FROM marks WHERE task_id = $1 AND enrollment_id = $2', [id, lateDraft.enrollmentId]);
    expect(before).toEqual({ penalty_percent: 20, final_score: 8 });

    await api(ctx.app, teacherA, 'POST', `/api/tasks/${id}/deadline`, {
      effectiveDeadline: new Date(Date.now() + 3_600_000).toISOString(), finalCutoff: new Date(Date.now() + 6 * 3_600_000).toISOString(), reason: 'Exam timetable clash',
    });
    const entries = await many(ctx.pool, 'SELECT is_late, late_seconds FROM collection_entries WHERE task_id = $1 AND enrollment_id = ANY($2)', [id, [lateDraft.enrollmentId, lateFinal.enrollmentId]]);
    expect(entries.every((e) => e.is_late === false && e.late_seconds === 0)).toBe(true);
    const draft = await one(ctx.pool, 'SELECT penalty_percent, final_score FROM marks WHERE task_id = $1 AND enrollment_id = $2', [id, lateDraft.enrollmentId]);
    expect(draft).toEqual({ penalty_percent: 0, final_score: 10 });
    // Finalized marks are never silently changed; the audit entry flags them for correction.
    const finalized = await one(ctx.pool, 'SELECT penalty_percent, final_score FROM marks WHERE task_id = $1 AND enrollment_id = $2', [id, lateFinal.enrollmentId]);
    expect(finalized).toEqual({ penalty_percent: 20, final_score: 8 });
    const auditRow = await one(ctx.pool, `SELECT summary FROM audit_events WHERE task_id = $1 AND action = 'task.deadline_extended'`, [id]);
    expect(auditRow.summary).toMatch(/2 item\(s\) no longer late/);
    expect(auditRow.summary).toMatch(/1 finalized mark\(s\) still carry the previous penalty/);
    const rev = await one(ctx.pool, `SELECT r.reason FROM mark_revisions r JOIN marks m ON m.id = r.mark_id WHERE m.task_id = $1 AND m.enrollment_id = $2 ORDER BY r.created_at DESC LIMIT 1`, [id, lateDraft.enrollmentId]);
    expect(rev.reason).toBe('Late penalty recalculated after deadline extension');
  });

  it('class overview reports per-subject progress', async () => {
    const ct = await ctx.as(ctx.fx.users.classTeacher.email);
    const o = await api(ctx.app, ct, 'GET', `/api/classes/${ctx.fx.classA}/overview`);
    const net = o.subjects.find((s: any) => s.class_subject_id === ctx.fx.csNet);
    expect(net.taskCount).toBeGreaterThan(0);
    expect(net.total).toBe(net.completed + net.outstanding + net.missing);
    expect(net.completed).toBeGreaterThan(0);
  });

  it('admin user listing returns roles as an array', async () => {
    const admin = await ctx.as(ctx.fx.users.admin.email);
    const r = await api(ctx.app, admin, 'GET', `/api/admin/users?q=${encodeURIComponent(ctx.fx.users.crA.email)}`);
    expect(r.users[0].roles).toEqual(['student', 'cr']);
  });
});
