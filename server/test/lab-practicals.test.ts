import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApiError, type Session, api, raw, upload, uploadRaw } from '../scripts/lib/inject-client.js';
import { makePdf, solidPng } from '../scripts/lib/sample-files.js';
import { one } from '../src/db/pool.js';
import { processCutoffs } from '../src/services/jobs.js';
import { type TestContext, setDeadlines, setup, taskPayload } from './helpers.js';

let ctx: TestContext;
let teacher: Session; // teaches the lab subject (can finalize)
let otherTeacher: Session;
let crLab: Session;

const code = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as ApiError).status; } };
const STEPS = [
  { title: 'Display the current working directory using pwd', instructions: 'Run pwd.', expectedOutput: '/home/<user>' },
  { title: 'Create a directory named lab1', instructions: 'mkdir lab1 && cd lab1', expectedOutput: '/home/<user>/lab1' },
  { title: 'Delete the created file using rm', instructions: 'rm notes.txt, then ls', expectedOutput: '(empty)' },
];

async function labTask(extra: Record<string, unknown> = {}) {
  const { id } = await api(ctx.app, teacher, 'POST', '/api/tasks', taskPayload(ctx.fx.csLab, 'lab', { title: 'OS Lab — Practical 01', ...extra }));
  return id as string;
}
const shot = (s: Session, taskId: string, stepId: string, name = 'step.png', body = solidPng()) =>
  upload(ctx.app, s, `/api/tasks/${taskId}/lab/steps/${stepId}/evidence`, name, body);
const tick = (s: Session, taskId: string, stepId: string, done = true) => api(ctx.app, s, 'PUT', `/api/tasks/${taskId}/lab/steps/${stepId}`, { done });
const mine = (s: Session, taskId: string) => api(ctx.app, s, 'GET', `/api/tasks/${taskId}/lab/me`);
async function completeAll(s: Session, taskId: string) {
  const v = await mine(s, taskId);
  for (const st of v.steps) {
    if (!st.evidence.length) await shot(s, taskId, st.id);
    if (!st.done) await tick(s, taskId, st.id);
  }
}

beforeAll(async () => {
  ctx = await setup({ students: 8 });
  teacher = await ctx.as(ctx.fx.users.teacherA.email);
  otherTeacher = await ctx.as(ctx.fx.users.teacherB.email);
  crLab = await ctx.as(ctx.fx.users.crLab.email);
});
afterAll(async () => { await ctx.close(); });

describe('lab practicals', () => {
  let id: string;
  let steps: any[];
  const s1 = () => ctx.fx.studentsA[2];

  it('needs at least one step before publishing; students never see drafts or marks', async () => {
    id = await labTask();
    expect(await code(api(ctx.app, teacher, 'POST', `/api/tasks/${id}/publish`))).toBe(400);
    expect(await code(api(ctx.app, otherTeacher, 'PUT', `/api/tasks/${id}/lab-steps`, { steps: STEPS }))).toBe(404);
    steps = (await api(ctx.app, teacher, 'PUT', `/api/tasks/${id}/lab-steps`, { steps: STEPS })).steps;
    expect(steps.map((s) => s.title)).toEqual(STEPS.map((s) => s.title));
    const student = await ctx.as(s1().email);
    expect(await code(api(ctx.app, student, 'GET', `/api/tasks/${id}`))).toBe(404);
    // No question paper is needed for a lab practical.
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/publish`);
    const detail = await api(ctx.app, student, 'GET', `/api/tasks/${id}`);
    expect(detail.steps).toHaveLength(3);
    expect(detail.task.max_marks).toBeUndefined();
    expect(detail.my.status).toBe('pending');
    expect(detail.my.lab).toMatchObject({ status: 'not_started', stepsTotal: 3, stepsComplete: 0 });
    // A student of another class cannot open it.
    expect(await code(mine(await ctx.as(ctx.fx.studentsB[0].email), id))).toBe(404);
  });

  it('accepts only real images as evidence, at most three per step, and submission needs every step ticked with a screenshot', async () => {
    const student = await ctx.as(s1().email);
    expect((await mine(student, id)).work).toBeNull();
    // A PDF renamed to .png is rejected by its content.
    const fake = await uploadRaw(ctx.app, student, `/api/tasks/${id}/lab/steps/${steps[0].id}/evidence`, 'shot.png', makePdf(['not an image']));
    expect(fake.statusCode).toBe(400);
    await shot(student, id, steps[0].id);
    await tick(student, id, steps[0].id);
    const incomplete = await raw(ctx.app, student, 'POST', `/api/tasks/${id}/lab/submit`);
    expect(incomplete.statusCode).toBe(400);
    expect(incomplete.json().error.details).toHaveLength(2);

    for (let i = 0; i < 3; i++) await shot(student, id, steps[1].id, `s${i}.png`);
    expect((await uploadRaw(ctx.app, student, `/api/tasks/${id}/lab/steps/${steps[1].id}/evidence`, 'four.png', solidPng())).statusCode).toBe(409);
    await completeAll(student, id);
    const r = await api(ctx.app, student, 'POST', `/api/tasks/${id}/lab/submit`);
    expect(r).toMatchObject({ status: 'submitted', attempt: 1, isLate: false });
    // Locked until the teacher reviews it.
    expect(await code(tick(student, id, steps[0].id, false))).toBe(409);
    expect((await uploadRaw(ctx.app, student, `/api/tasks/${id}/lab/steps/${steps[2].id}/evidence`, 'late.png', solidPng())).statusCode).toBe(409);
    expect((await mine(student, id)).editBlock).toMatch(/locked/);
  });

  it('shows a screenshot only to its owner and the class’s teachers; CRs have no part in lab work', async () => {
    const student = await ctx.as(s1().email);
    const evId = (await mine(student, id)).steps[0].evidence[0].id;
    const own = await raw(ctx.app, student, 'GET', `/api/lab-evidence/${evId}`);
    expect(own.statusCode).toBe(200);
    expect(own.headers['content-type']).toBe('image/png');
    expect(own.rawPayload.subarray(1, 4).toString()).toBe('PNG');
    expect((await raw(ctx.app, teacher, 'GET', `/api/lab-evidence/${evId}`)).statusCode).toBe(200);
    expect((await raw(ctx.app, await ctx.as(ctx.fx.users.classTeacher.email), 'GET', `/api/lab-evidence/${evId}`)).statusCode).toBe(200);
    for (const who of [await ctx.as(ctx.fx.studentsA[3].email), crLab, otherTeacher]) {
      expect((await raw(ctx.app, who, 'GET', `/api/lab-evidence/${evId}`)).statusCode).toBe(404);
    }
    expect(await code(api(ctx.app, crLab, 'GET', `/api/tasks/${id}/lab`))).toBe(403);
    const crList = await api(ctx.app, crLab, 'GET', '/api/tasks?as=cr');
    expect(crList.tasks.find((t: any) => t.id === id)).not.toHaveProperty('lab_awaiting');
  });

  it('the teacher verifies steps and returns work with remarks; a changed step must be verified again', async () => {
    const list = await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/lab`);
    const row = list.students.find((r: any) => r.enrollment_id === s1().enrollmentId);
    expect(row).toMatchObject({ lab_status: 'submitted', display_status: 'submitted', steps_complete: 3, screenshots: 5 });
    const detail = await api(ctx.app, teacher, 'GET', `/api/lab-work/${row.work_id}`);
    expect(detail.steps.every((s: any) => s.evidence.length > 0)).toBe(true);
    expect(await code(api(ctx.app, teacher, 'POST', `/api/lab-work/${row.work_id}/review`, { decision: 'returned', remarks: '' }))).toBe(400);
    expect(await code(api(ctx.app, otherTeacher, 'POST', `/api/lab-work/${row.work_id}/review`, { decision: 'returned', remarks: 'Redo step 3' }))).toBe(404);
    expect(await code(api(ctx.app, await ctx.as(ctx.fx.users.classTeacher.email), 'POST', `/api/lab-work/${row.work_id}/review`, { decision: 'returned', remarks: 'Redo step 3' }))).toBe(403);
    await api(ctx.app, teacher, 'POST', `/api/lab-work/${row.work_id}/review`, {
      decision: 'returned', remarks: 'Step 3: the screenshot does not show ls after rm.', verifiedStepIds: [steps[0].id, steps[2].id],
    });
    // Steps students have worked on cannot be deleted from under them.
    expect(await code(api(ctx.app, teacher, 'PUT', `/api/tasks/${id}/lab-steps`, { steps: [{ id: steps[0].id, ...STEPS[0] }] }))).toBe(409);

    const student = await ctx.as(s1().email);
    const v = await mine(student, id);
    expect(v.work).toMatchObject({ status: 'returned', remarks: 'Step 3: the screenshot does not show ls after rm.' });
    expect(v.steps.map((s: any) => s.verified)).toEqual([true, false, true]);
    expect(v.editBlock).toBeNull();
    await shot(student, id, steps[2].id, 'redo.png');
    expect((await mine(student, id)).steps[2].verified).toBe(false);
    const again = await api(ctx.app, student, 'POST', `/api/tasks/${id}/lab/submit`);
    expect(again).toMatchObject({ attempt: 2, isLate: false });
  });

  it('approving records a draft mark in the shared workflow that the student never sees', async () => {
    const workId = (await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/lab`)).students.find((r: any) => r.enrollment_id === s1().enrollmentId).work_id;
    const review = (body: object) => api(ctx.app, teacher, 'POST', `/api/lab-work/${workId}/review`, { decision: 'approved', verifiedStepIds: steps.map((s) => s.id), remarks: 'Neat, complete work.', ...body });
    expect(await code(review({ rawScore: null }))).toBe(400);
    expect(await code(review({ rawScore: 25 }))).toBe(400);
    await review({ rawScore: 18 });
    const m = await one(ctx.pool, 'SELECT id, status, raw_score FROM marks WHERE task_id = $1 AND enrollment_id = $2', [id, s1().enrollmentId]);
    expect(m).toMatchObject({ status: 'draft', raw_score: 18 });
    const grading = await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/marks`);
    expect(grading.rows.find((r: any) => r.enrollment_id === s1().enrollmentId)).toMatchObject({ gradable: true, work_status: 'approved' });

    const student = await ctx.as(s1().email);
    const before = await api(ctx.app, student, 'GET', '/api/notifications');
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/marks/review`, { enrollmentIds: [s1().enrollmentId] });
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/marks/finalize`, { enrollmentIds: [s1().enrollmentId] });
    const after = await api(ctx.app, student, 'GET', '/api/notifications');
    expect(after.notifications.length).toBe(before.notifications.length);
    expect(after.notifications.some((n: any) => n.title.startsWith('Approved:'))).toBe(true);

    const everything = JSON.stringify([
      await mine(student, id), await api(ctx.app, student, 'GET', `/api/tasks/${id}`), await api(ctx.app, student, 'GET', '/api/tasks?as=student'), after,
    ]);
    expect(everything).not.toMatch(/"(mark|marks|max_marks|raw_score|final_score|penalty_percent)"/);
    expect(everything).not.toMatch(/\b18\s*\/\s*20\b/);
    expect((await mine(student, id)).work.status).toBe('approved');
    expect(await code(api(ctx.app, student, 'GET', `/api/tasks/${id}/lab`))).toBe(403);
    expect(await code(api(ctx.app, student, 'GET', `/api/lab-work/${workId}`))).toBe(404);
  });

  it('fixes lateness at the first submission, keeps it through corrections, and accepts nothing new after the cutoff', async () => {
    const late = await labTask({ title: 'OS Lab — Practical 02' });
    const lateSteps = (await api(ctx.app, teacher, 'PUT', `/api/tasks/${late}/lab-steps`, { steps: STEPS.slice(0, 2) })).steps;
    await api(ctx.app, teacher, 'POST', `/api/tasks/${late}/publish`);
    await setDeadlines(ctx.pool, late, -2, 24);
    const s2 = await ctx.as(ctx.fx.studentsA[3].email);
    await completeAll(s2, late);
    expect(await api(ctx.app, s2, 'POST', `/api/tasks/${late}/lab/submit`)).toMatchObject({ isLate: true });
    const workId = (await mine(s2, late)).work.id;
    await api(ctx.app, teacher, 'POST', `/api/lab-work/${workId}/review`, { decision: 'returned', remarks: 'Show the full prompt.', verifiedStepIds: [lateSteps[0].id] });

    // The cutoff passes and the practical closes. Returned work can still be corrected; new work cannot start.
    await setDeadlines(ctx.pool, late, -48, -24);
    await processCutoffs(ctx.pool);
    expect((await one(ctx.pool, 'SELECT status FROM tasks WHERE id = $1', [late])).status).toBe('closed');
    await shot(s2, late, lateSteps[1].id, 'fixed.png');
    expect(await api(ctx.app, s2, 'POST', `/api/tasks/${late}/lab/submit`)).toMatchObject({ attempt: 2, isLate: true });

    const s3 = await ctx.as(ctx.fx.studentsA[4].email);
    expect((await uploadRaw(ctx.app, s3, `/api/tasks/${late}/lab/steps/${lateSteps[0].id}/evidence`, 'x.png', solidPng())).statusCode).toBe(422);
    expect(await code(api(ctx.app, s3, 'POST', `/api/tasks/${late}/lab/submit`))).toBe(422);
    const list = await api(ctx.app, teacher, 'GET', `/api/tasks/${late}/lab`);
    expect(list.students.find((r: any) => r.enrollment_id === ctx.fx.studentsA[4].enrollmentId).display_status).toBe('missing');
    expect(list.students.find((r: any) => r.enrollment_id === ctx.fx.studentsA[3].enrollmentId).display_status).toBe('late');
  });

  it('a deadline extension clears lateness on lab work submitted before the new deadline', async () => {
    const t = await labTask({ title: 'OS Lab — Practical 03' });
    await api(ctx.app, teacher, 'PUT', `/api/tasks/${t}/lab-steps`, { steps: STEPS.slice(0, 1) });
    await api(ctx.app, teacher, 'POST', `/api/tasks/${t}/publish`);
    await setDeadlines(ctx.pool, t, -1, 24);
    const s = await ctx.as(ctx.fx.studentsA[5].email);
    await completeAll(s, t);
    expect(await api(ctx.app, s, 'POST', `/api/tasks/${t}/lab/submit`)).toMatchObject({ isLate: true });
    const extended = new Date(Date.now() + 5 * 3_600_000).toISOString();
    await api(ctx.app, teacher, 'POST', `/api/tasks/${t}/deadline`, { effectiveDeadline: extended, finalCutoff: new Date(Date.now() + 30 * 3_600_000).toISOString(), reason: 'Lab machines were down' });
    expect((await mine(s, t)).work).toMatchObject({ isLate: false, lateSeconds: 0 });
  });
});
