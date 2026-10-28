import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApiError, type Session, api, raw, upload, uploadRaw } from '../scripts/lib/inject-client.js';
import { makePdf, makePptx } from '../scripts/lib/sample-files.js';
import { many, one } from '../src/db/pool.js';
import { LocalStorage } from '../src/storage/index.js';
import { type TestContext, setDeadlines, setup, taskPayload } from './helpers.js';

let ctx: TestContext;
let teacher: Session;

const failing = { value: false };
class FlakyStorage extends LocalStorage {
  async put(key: string, src: string) {
    if (failing.value) throw new Error('simulated object storage outage');
    return super.put(key, src);
  }
}

beforeAll(async () => {
  ctx = await setup({ students: 22, storage: (dir) => new FlakyStorage(dir) });
  teacher = await ctx.as(ctx.fx.users.teacherA.email);
});
afterAll(async () => { await ctx.close(); });

const topics = (n: number, capacity: number | null = null) => ({ topics: Array.from({ length: n }, (_, i) => ({ title: `Topic ${i + 1}`, capacity })) });

async function pptTask(ppt: Record<string, unknown>, nTopics = 5, extra: Record<string, unknown> = {}) {
  const { id } = await api(ctx.app, teacher, 'POST', '/api/tasks', taskPayload(ctx.fx.csNet, 'ppt', { ppt: { remainderPolicy: 'distribute', balancePolicy: 'even', selectionMode: 'auto', ...ppt }, ...extra }));
  await api(ctx.app, teacher, 'PUT', `/api/tasks/${id}/topics`, topics(nTopics));
  await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/publish`);
  return id as string;
}

const code = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as ApiError).status; } };

describe('individual allocation', () => {
  it('allocates exactly one topic to every eligible student and publishes stable PENDING work', async () => {
    const id = await pptTask({ mode: 'individual' }, 5);
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/draft`, { seed: 'fixed' });
    const view = await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/allocation`);
    expect(view.draft.groups).toHaveLength(22);
    expect(view.draft.unassigned).toHaveLength(0);
    expect(view.draft.blockers).toEqual([]);
    const counts = Object.values(view.draft.validation.topicCounts) as number[];
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);

    // Students cannot see the draft.
    const student = await ctx.as(ctx.fx.studentsA[3].email);
    expect((await api(ctx.app, student, 'GET', `/api/tasks/${id}`)).my.status).toBe('awaiting_allocation');
    expect(await code(api(ctx.app, student, 'GET', `/api/tasks/${id}/allocation`))).toBe(403);

    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/publish`, {});
    const members = await many(ctx.pool, 'SELECT enrollment_id FROM group_members WHERE task_id = $1 AND left_at IS NULL', [id]);
    expect(new Set(members.map((m) => m.enrollment_id)).size).toBe(22);
    const mine = await api(ctx.app, student, 'GET', `/api/tasks/${id}`);
    expect(mine.my.status).toBe('pending');
    expect(mine.my.topic.title).toMatch(/^Topic \d$/);
    // Allocation is not a submission.
    expect(mine.my.submission.status).toBe('pending');
    const notif = await one(ctx.pool, `SELECT title FROM notifications WHERE user_id = $1 AND type = 'topic_allocated' AND task_id = $2`, [ctx.fx.studentsA[3].id, id]);
    expect(notif.title).toBe(`Topic allocated: ${mine.my.topic.title}`);
  });

  it('a newly enrolled student is reported as unallocated, never silently omitted', async () => {
    const id = await pptTask({ mode: 'individual' }, 3);
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/draft`, {});
    // Roster changes after the draft was generated: the draft becomes stale and cannot be published.
    const u = await one(ctx.pool, `INSERT INTO users (email, full_name, password_hash) VALUES ('late@student.test.edu', 'Late Joiner', 'x') RETURNING id`);
    await ctx.pool.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'student')`, [u.id]);
    const e = await one(ctx.pool, `INSERT INTO enrollments (class_id, student_id, roll_number) VALUES ($1, $2, '23CSA999') RETURNING id`, [ctx.fx.classA, u.id]);
    const view = await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/allocation`);
    expect(view.draft.stale).toBe(true);
    expect(view.draft.blockers.join(' ')).toMatch(/missing from the allocation/);
    expect(await code(api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/publish`, {}))).toBe(422);
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/draft`, {});
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/publish`, {});
    // Withdraw then re-add path: after publication a further student shows up in `unallocated`.
    const u2 = await one(ctx.pool, `INSERT INTO users (email, full_name, password_hash) VALUES ('later@student.test.edu', 'Later Joiner', 'x') RETURNING id`);
    await ctx.pool.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'student')`, [u2.id]);
    const e2 = await one(ctx.pool, `INSERT INTO enrollments (class_id, student_id, roll_number) VALUES ($1, $2, '23CSA998') RETURNING id`, [ctx.fx.classA, u2.id]);
    const after = await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/allocation`);
    expect(after.unallocated.map((s: any) => s.enrollmentId)).toEqual([e2.id]);
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/changes`, { change: { op: 'move', enrollmentId: e2.id, toGroupId: 'new' }, reason: 'Joined the class late' });
    const final = await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/allocation`);
    expect(final.unallocated).toHaveLength(0);
    // Clean up so other tests keep their roster size.
    await ctx.pool.query(`UPDATE enrollments SET status = 'withdrawn' WHERE id = ANY($1)`, [[e.id, e2.id]]);
  });
});

describe('group allocation', () => {
  it('never assigns a student to two groups, at engine or database level', async () => {
    const id = await pptTask({ mode: 'group', groupMinSize: 3, groupTargetSize: 4, groupMaxSize: 5 }, 4);
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/draft`, {});
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/publish`, {});
    const rows = await many(ctx.pool, 'SELECT enrollment_id, count(*)::int AS n FROM group_members WHERE task_id = $1 AND left_at IS NULL GROUP BY enrollment_id', [id]);
    expect(rows).toHaveLength(22);
    expect(rows.every((r) => r.n === 1)).toBe(true);
    const sizes = await many(ctx.pool, `SELECT count(*)::int AS n FROM group_members WHERE task_id = $1 AND left_at IS NULL GROUP BY group_id`, [id]);
    expect(sizes.every((s) => s.n >= 3 && s.n <= 5)).toBe(true);

    // The partial unique index rejects a second active membership even if application checks were bypassed.
    const [g1, g2] = await many(ctx.pool, `SELECT id FROM ppt_groups WHERE task_id = $1 ORDER BY label LIMIT 2`, [id]);
    const someone = await one(ctx.pool, 'SELECT enrollment_id FROM group_members WHERE group_id = $1 AND left_at IS NULL LIMIT 1', [g1.id]);
    await expect(ctx.pool.query('INSERT INTO group_members (group_id, task_id, enrollment_id) VALUES ($1, $2, $3)', [g2.id, id, someone.enrollment_id])).rejects.toThrow(/group_members_one_active/);

    // A post-publication move closes the old membership and records a version with the reason.
    const res = await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/changes`, { change: { op: 'move', enrollmentId: someone.enrollment_id, toGroupId: g2.id }, reason: 'Student requested to join a lab partner' });
    expect(res.version).toBe(2);
    const history = await many(ctx.pool, 'SELECT group_id, left_at, change_reason FROM group_members WHERE task_id = $1 AND enrollment_id = $2 ORDER BY joined_at', [id, someone.enrollment_id]);
    expect(history).toHaveLength(2);
    expect(history[0].left_at).not.toBeNull();
    expect(history[1].group_id).toBe(g2.id);
    const v = await one(ctx.pool, 'SELECT reason, created_by FROM allocation_versions WHERE task_id = $1 AND version_no = 2', [id]);
    expect(v.reason).toBe('Student requested to join a lab partner');
    expect(v.created_by).toBe(ctx.fx.users.teacherA.id);
  });

  it('refuses invalid group policies instead of creating invalid groups', async () => {
    // 22 students, exact groups of 4 with min 4: "separate_group" would leave 2 students.
    const id = await pptTask({ mode: 'group', groupMinSize: 4, groupTargetSize: 4, groupMaxSize: 4, remainderPolicy: 'separate_group' }, 3);
    const err = await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/draft`, {}).catch((e) => e);
    expect(err.status).toBe(400);
    expect(err.body.error.message).toMatch(/below the minimum group size/);
    const view = await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/allocation`);
    const manual = view.policyAnalysis.find((p: any) => p.policy === 'teacher_manual');
    expect(manual.unassignedCount).toBe(2);
  });

  it('unpublished draft edits never alter the published allocation', async () => {
    const id = await pptTask({ mode: 'group', groupMinSize: 2, groupTargetSize: 3, groupMaxSize: 4 }, 4);
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/draft`, { seed: 'a' });
    const draft = (await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/allocation`)).draft;
    const [ga, gb] = draft.groups;
    await api(ctx.app, teacher, 'PATCH', `/api/tasks/${id}/allocation/draft`, { op: 'move', enrollmentId: ga.members[0].enrollmentId, toGroupKey: gb.key });
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/publish`, { acceptExceptions: true });
    const before = JSON.stringify((await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/allocation`)).groups.map((g: any) => [g.label, g.topic_id, g.members.map((m: any) => m.enrollmentId)]));
    // Drafts cannot be regenerated or edited once published.
    expect(await code(api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/draft`, {}))).toBe(409);
    expect(await code(api(ctx.app, teacher, 'PATCH', `/api/tasks/${id}/allocation/draft`, { op: 'addGroup' }))).toBe(409);
    // A post-publication change requires a reason.
    expect(await code(api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/changes`, { change: { op: 'setTopic', groupId: draft.groups[0].key, topicId: null } }))).toBe(400);
    const after = JSON.stringify((await api(ctx.app, teacher, 'GET', `/api/tasks/${id}/allocation`)).groups.map((g: any) => [g.label, g.topic_id, g.members.map((m: any) => m.enrollmentId)]));
    expect(after).toBe(before);
  });
});

describe('student topic choice', () => {
  it('enforces topic capacity under concurrent selection requests', async () => {
    const id = await pptTask({ mode: 'individual', selectionMode: 'student_choice', selectionClosesAt: new Date(Date.now() + 86_400_000).toISOString() }, 1);
    await api(ctx.app, teacher, 'PUT', `/api/tasks/${id}/topics`, { topics: [{ title: 'Popular topic', capacity: 2 }, { title: 'Other topic', capacity: 30 }] });
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/draft`, {});
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/publish`, {});
    const popular = await one(ctx.pool, `SELECT id FROM ppt_topics WHERE task_id = $1 AND title = 'Popular topic'`, [id]);
    const sessions = await Promise.all(ctx.fx.studentsA.slice(2, 12).map((s) => ctx.as(s.email)));
    const results = await Promise.all(sessions.map((s) => raw(ctx.app, s, 'POST', `/api/tasks/${id}/topic-selection`, { topicId: popular.id })));
    const ok = results.filter((r) => r.statusCode === 200);
    const full = results.filter((r) => r.statusCode === 409);
    expect(ok).toHaveLength(2);
    expect(full).toHaveLength(8);
    const taken = await one(ctx.pool, `SELECT count(*)::int AS n FROM ppt_groups WHERE topic_id = $1 AND status = 'active'`, [popular.id]);
    expect(taken.n).toBe(2);

    // Teacher auto-fills the rest (hybrid fallback) without exceeding any capacity.
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/auto-fill`, {});
    const counts = await many(ctx.pool, `SELECT t.title, t.capacity, count(g.id)::int AS n FROM ppt_topics t LEFT JOIN ppt_groups g ON g.topic_id = t.id AND g.status = 'active' WHERE t.task_id = $1 AND t.is_active GROUP BY t.id`, [id]);
    for (const c of counts) expect(c.n).toBeLessThanOrEqual(c.capacity);
    const none = await one(ctx.pool, `SELECT count(*)::int AS n FROM ppt_groups WHERE task_id = $1 AND status = 'active' AND topic_id IS NULL`, [id]);
    expect(none.n).toBe(0);
  });
});

describe('group submissions and file security', () => {
  let taskId: string;
  let groups: any[];

  beforeAll(async () => {
    taskId = await pptTask({ mode: 'group', groupMinSize: 3, groupTargetSize: 4, groupMaxSize: 5 }, 6);
    await api(ctx.app, teacher, 'POST', `/api/tasks/${taskId}/allocation/draft`, {});
    await api(ctx.app, teacher, 'POST', `/api/tasks/${taskId}/allocation/publish`, {});
    groups = (await api(ctx.app, teacher, 'GET', `/api/tasks/${taskId}/allocation`)).groups;
  });

  const member = (g: any, i = 0) => ctx.fx.studentsA.find((s) => s.enrollmentId === g.members[i].enrollmentId)!;

  it('one upload is the whole group\'s submission and is visible to members and teachers only', async () => {
    // The CR is also a student; use groups the CR is not a member of (and not used by later tests).
    const crEnrollment = ctx.fx.studentsA[0].enrollmentId;
    const candidates = groups.filter((g, i) => (i < 2 || i > 4) && !g.members.some((m: any) => m.enrollmentId === crEnrollment));
    const [g1, g2] = candidates;
    const uploader = await ctx.as(member(g1, 0).email);
    const res = await upload(ctx.app, uploader, `/api/tasks/${taskId}/submissions`, 'slides.pptx', makePptx('Group deck'));
    expect(res.versionNo).toBe(1);
    expect(res.isLate).toBe(false);

    const teammate = await ctx.as(member(g1, 1).email);
    const mine = await api(ctx.app, teammate, 'GET', `/api/tasks/${taskId}/my-group`);
    expect(mine.group.status).toBe('submitted');
    expect(mine.group.versions[0].uploaded_by_name).toBe(`Student ${member(g1, 0).roll}`);
    const fileId = mine.group.versions[0].file_id;
    expect((await raw(ctx.app, teammate, 'GET', `/api/files/${fileId}/download`)).statusCode).toBe(200);

    // Another group's member sees their own group as pending and cannot fetch this file.
    const other = await ctx.as(member(g2, 0).email);
    expect((await api(ctx.app, other, 'GET', `/api/tasks/${taskId}/my-group`)).group.status).toBe('pending');
    expect((await raw(ctx.app, other, 'GET', `/api/files/${fileId}/download`)).statusCode).toBe(404);
    // CRs see statuses but not file contents; teachers of other subjects see nothing.
    const cr = await ctx.as(ctx.fx.users.crA.email);
    expect((await raw(ctx.app, cr, 'GET', `/api/files/${fileId}/download`)).statusCode).toBe(404);
    const teacherB = await ctx.as(ctx.fx.users.teacherB.email);
    expect((await raw(ctx.app, teacherB, 'GET', `/api/files/${fileId}/download`)).statusCode).toBe(404);
    // Subject and class teachers can download.
    const dl = await raw(ctx.app, teacher, 'GET', `/api/files/${fileId}/download`);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/attachment/);
    expect(dl.rawPayload.subarray(0, 2).toString()).toBe('PK');
    const ct = await ctx.as(ctx.fx.users.classTeacher.email);
    expect((await raw(ctx.app, ct, 'GET', `/api/files/${fileId}/download`)).statusCode).toBe(200);

    // A second independent upload by a teammate is a new version of the same group submission.
    await upload(ctx.app, teammate, `/api/tasks/${taskId}/submissions`, 'slides-v2.pdf', makePdf(['Version 2']));
    const subs = await many(ctx.pool, 'SELECT id FROM submissions WHERE group_id = $1', [g1.id]);
    expect(subs).toHaveLength(1);
    const versions = await many(ctx.pool, 'SELECT version_no FROM submission_versions WHERE submission_id = $1 ORDER BY version_no', [subs[0].id]);
    expect(versions.map((v) => v.version_no)).toEqual([1, 2]);
    // Resubmission limit (1 + 1 allowed) is enforced.
    const third = await uploadRaw(ctx.app, teammate, `/api/tasks/${taskId}/submissions`, 'v3.pdf', makePdf(['Version 3']));
    expect(third.statusCode).toBe(409);
    // The old version's file is retained (superseded), not deleted.
    const old = await one(ctx.pool, `SELECT f.status FROM submission_versions v JOIN files f ON f.id = v.file_id WHERE v.submission_id = $1 AND v.version_no = 1`, [subs[0].id]);
    expect(old.status).toBe('superseded');
  });

  it('validates file content, not the extension', async () => {
    const s = await ctx.as(member(groups[2], 0).email);
    const fake = await uploadRaw(ctx.app, s, `/api/tasks/${taskId}/submissions`, 'slides.pdf', Buffer.from('MZ\x90\x00 this is really an executable'));
    expect(fake.statusCode).toBe(400);
    const mismatch = await uploadRaw(ctx.app, s, `/api/tasks/${taskId}/submissions`, 'slides.pptx', makePdf(['pdf renamed to pptx']));
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json().error.message).toMatch(/does not match/);
    const exe = await uploadRaw(ctx.app, s, `/api/tasks/${taskId}/submissions`, 'run.exe', Buffer.from('MZ....'));
    expect(exe.statusCode).toBe(400);
    const sub = await one(ctx.pool, 'SELECT current_version_no FROM submissions WHERE group_id = $1', [groups[2].id]);
    expect(sub.current_version_no).toBe(0);
    const failures = await one(ctx.pool, 'SELECT count(*)::int AS n FROM upload_failures WHERE task_id = $1', [taskId]);
    expect(failures.n).toBeGreaterThanOrEqual(3);
  });

  it('a storage outage never produces a false successful submission', async () => {
    const s = await ctx.as(member(groups[3], 0).email);
    failing.value = true;
    try {
      const res = await uploadRaw(ctx.app, s, `/api/tasks/${taskId}/submissions`, 'deck.pdf', makePdf(['deck']));
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('storage_unavailable');
    } finally {
      failing.value = false;
    }
    const sub = await one(ctx.pool, 'SELECT status, current_version_no FROM submissions WHERE group_id = $1', [groups[3].id]);
    expect(sub).toEqual({ status: 'pending', current_version_no: 0 });
    expect((await one(ctx.pool, `SELECT count(*)::int AS n FROM notifications WHERE type = 'submission_received' AND user_id = $1 AND task_id = $2`, [member(groups[3], 0).id, taskId])).n).toBe(0);
    const fail = await one(ctx.pool, `SELECT reason FROM upload_failures WHERE task_id = $1 ORDER BY id DESC LIMIT 1`, [taskId]);
    expect(fail.reason).toMatch(/storage_unavailable/);
    // Retry succeeds once storage recovers.
    expect((await uploadRaw(ctx.app, s, `/api/tasks/${taskId}/submissions`, 'deck.pdf', makePdf(['deck']))).statusCode).toBe(201);
  });

  it('CR with upload permission can submit on behalf of a group; others cannot', async () => {
    const g = groups[4];
    const cr = await ctx.as(ctx.fx.users.crA.email);
    const res = await upload(ctx.app, cr, `/api/tasks/${taskId}/submissions?groupId=${g.id}`, 'deck.pdf', makePdf(['on behalf']));
    expect(res.versionNo).toBe(1);
    const v = await one(ctx.pool, `SELECT on_behalf, uploaded_by_role FROM submission_versions v JOIN submissions s ON s.id = v.submission_id WHERE s.group_id = $1`, [g.id]);
    expect(v).toEqual({ on_behalf: true, uploaded_by_role: 'cr' });
    const crLab = await ctx.as(ctx.fx.users.crLab.email);
    expect((await uploadRaw(ctx.app, crLab, `/api/tasks/${taskId}/submissions?groupId=${g.id}`, 'deck.pdf', makePdf(['x']))).statusCode).toBe(403);
  });
});

describe('server-side deadlines', () => {
  it('accepts at the boundary, marks late in the late window, blocks after cutoff, and honours extensions', async () => {
    const id = await pptTask({ mode: 'individual' }, 3, { maxResubmissions: 3 });
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/draft`, {});
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/allocation/publish`, {});
    const s1 = await ctx.as(ctx.fx.studentsA[5].email);
    const s2 = await ctx.as(ctx.fx.studentsA[6].email);

    // Deadline passed 2h ago, cutoff in 1h: accepted but late; client-supplied clocks are ignored.
    await setDeadlines(ctx.pool, id, -2, 1);
    const m = (await import('../scripts/lib/inject-client.js')).multipart('deck.pdf', makePdf(['late']));
    const late = await ctx.app.inject({
      method: 'POST', url: `/api/tasks/${id}/submissions?submittedAt=2020-01-01T00:00:00Z`,
      headers: { cookie: s1.cookie, 'x-csrf-token': s1.csrf, 'content-type': m.contentType, date: 'Wed, 01 Jan 2020 00:00:00 GMT' }, payload: m.payload,
    });
    expect(late.statusCode).toBe(201);
    expect(late.json().isLate).toBe(true);
    expect(new Date(late.json().submittedAt).getFullYear()).toBeGreaterThanOrEqual(2026);

    // Cutoff passed: blocked regardless of what the client claims.
    await setDeadlines(ctx.pool, id, -3, -1);
    const blocked = await uploadRaw(ctx.app, s2, `/api/tasks/${id}/submissions`, 'deck.pdf', makePdf(['too late']));
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().error.code).toBe('deadline_passed');

    // An authorised extension reopens submissions; the extension is recorded with author and reason.
    const newDeadline = new Date(Date.now() + 3_600_000).toISOString();
    const newCutoff = new Date(Date.now() + 7_200_000).toISOString();
    expect(await code(api(ctx.app, await ctx.as(ctx.fx.users.crA.email), 'POST', `/api/tasks/${id}/deadline`, { effectiveDeadline: newDeadline, finalCutoff: newCutoff, reason: 'x' }))).toBe(400);
    expect(await code(api(ctx.app, await ctx.as(ctx.fx.users.crA.email), 'POST', `/api/tasks/${id}/deadline`, { effectiveDeadline: newDeadline, finalCutoff: newCutoff, reason: 'University holiday' }))).toBe(403);
    await api(ctx.app, teacher, 'POST', `/api/tasks/${id}/deadline`, { effectiveDeadline: newDeadline, finalCutoff: newCutoff, reason: 'University holiday declared' });
    const ok = await uploadRaw(ctx.app, s2, `/api/tasks/${id}/submissions`, 'deck.pdf', makePdf(['after extension']));
    expect(ok.statusCode).toBe(201);
    expect(ok.json().isLate).toBe(false);
    const ext = await one(ctx.pool, 'SELECT reason, changed_by, changed_by_role FROM deadline_changes WHERE task_id = $1', [id]);
    expect(ext).toEqual({ reason: 'University holiday declared', changed_by: ctx.fx.users.teacherA.id, changed_by_role: 'subject_teacher' });
    // Extensions can never shorten deadlines.
    expect(await code(api(ctx.app, teacher, 'POST', `/api/tasks/${id}/deadline`, { effectiveDeadline: new Date(Date.now() + 600_000).toISOString(), finalCutoff: newCutoff, reason: 'shorten' }))).toBe(400);
    const notified = await one(ctx.pool, `SELECT count(*)::int AS n FROM notifications WHERE task_id = $1 AND type = 'deadline_extended'`, [id]);
    expect(notified.n).toBeGreaterThan(0);
  });
});
