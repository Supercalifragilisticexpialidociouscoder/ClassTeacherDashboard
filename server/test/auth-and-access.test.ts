import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, api, login, raw } from '../scripts/lib/inject-client.js';
import { makePdf } from '../scripts/lib/sample-files.js';
import { PASSWORD, type TestContext, setup, taskPayload } from './helpers.js';
import { upload } from '../scripts/lib/inject-client.js';

let ctx: TestContext;

beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const status = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as ApiError).status; } };

describe('authentication', () => {
  it('rejects unauthenticated access to protected APIs and dashboards data', async () => {
    for (const url of ['/api/tasks', '/api/auth/me', '/api/admin/users', '/api/reports/missing-ppt', '/api/notifications', `/api/classes/${ctx.fx.classA}/overview`]) {
      const res = await raw(ctx.app, null, 'GET', url);
      expect(res.statusCode, url).toBe(401);
    }
  });

  it('uses a generic error for wrong passwords and locks after repeated failures', async () => {
    const email = ctx.fx.studentsA[5].email;
    for (let i = 0; i < 3; i++) {
      const r = await raw(ctx.app, null, 'POST', '/api/auth/login', { email, password: 'wrong-password-1' });
      expect(r.statusCode).toBe(401);
      expect(r.json().error.message).toBe('Email or password is incorrect');
    }
    const locked = await raw(ctx.app, null, 'POST', '/api/auth/login', { email, password: PASSWORD });
    expect(locked.statusCode).toBe(423);
    const unknown = await raw(ctx.app, null, 'POST', '/api/auth/login', { email: 'nobody@test.edu', password: PASSWORD });
    expect(unknown.statusCode).toBe(401);
  });

  it('requires the CSRF token for state-changing requests and rejects foreign origins', async () => {
    const s = await ctx.as(ctx.fx.users.teacherA.email);
    const noCsrf = await ctx.app.inject({ method: 'POST', url: '/api/notifications/read-all', headers: { cookie: s.cookie } });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json().error.code).toBe('csrf_failed');
    const foreign = await ctx.app.inject({ method: 'POST', url: '/api/notifications/read-all', headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, origin: 'https://evil.example' } });
    expect(foreign.statusCode).toBe(403);
    const ok = await raw(ctx.app, s, 'POST', '/api/notifications/read-all');
    expect(ok.statusCode).toBe(200);
  });

  it('revokes the session on logout', async () => {
    const s = await login(ctx.app, ctx.fx.studentsA[6].email, PASSWORD);
    expect((await raw(ctx.app, s, 'GET', '/api/auth/me')).statusCode).toBe(200);
    await api(ctx.app, s, 'POST', '/api/auth/logout');
    expect((await raw(ctx.app, s, 'GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('forces a temporary password to be changed before anything else', async () => {
    const admin = await ctx.as(ctx.fx.users.admin.email);
    const created = await api(ctx.app, admin, 'POST', '/api/admin/users', { email: 'newteacher@test.edu', fullName: 'New Teacher', roles: ['subject_teacher'] });
    const s = await login(ctx.app, 'newteacher@test.edu', created.temporaryPassword);
    const blocked = await raw(ctx.app, s, 'GET', '/api/tasks');
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('password_change_required');
    await api(ctx.app, s, 'POST', '/api/auth/change-password', { currentPassword: created.temporaryPassword, newPassword: 'A-much-better-pass-9' });
    expect((await raw(ctx.app, s, 'GET', '/api/tasks')).statusCode).toBe(200);
  });
});

describe('role and scope enforcement', () => {
  it('blocks non-admins from administration endpoints', async () => {
    for (const email of [ctx.fx.studentsA[3].email, ctx.fx.users.crA.email, ctx.fx.users.teacherA.email, ctx.fx.users.classTeacher.email]) {
      const s = await ctx.as(email);
      expect(await status(api(ctx.app, s, 'GET', '/api/admin/users')), email).toBe(403);
      expect(await status(api(ctx.app, s, 'GET', '/api/admin/audit')), email).toBe(403);
    }
  });

  it('teachers cannot create or manage tasks for subjects they do not teach', async () => {
    const outsider = await ctx.as(ctx.fx.users.outsider.email);
    expect(await status(api(ctx.app, outsider, 'POST', '/api/tasks', taskPayload(ctx.fx.csNet, 'assignment')))).toBe(403);

    const teacherA = await ctx.as(ctx.fx.users.teacherA.email);
    const { id } = await api(ctx.app, teacherA, 'POST', '/api/tasks', taskPayload(ctx.fx.csNet, 'assignment'));
    // Not visible at all (404, no existence leak) to an unrelated teacher...
    expect(await status(api(ctx.app, outsider, 'GET', `/api/tasks/${id}`))).toBe(404);
    // ...and a teacher of another subject in the same class cannot manage it.
    const teacherB = await ctx.as(ctx.fx.users.teacherB.email);
    expect(await status(api(ctx.app, teacherB, 'POST', `/api/tasks/${id}/publish`))).toBe(404);
    // The class teacher can see it but cannot manage it.
    const ct = await ctx.as(ctx.fx.users.classTeacher.email);
    expect(await status(api(ctx.app, ct, 'GET', `/api/tasks/${id}`))).toBe(200);
    expect(await status(api(ctx.app, ct, 'POST', `/api/tasks/${id}/cancel`, { reason: 'not mine' }))).toBe(403);
  });

  it('students never see draft tasks; CRs cannot act on unassigned classes or subjects', async () => {
    const teacherA = await ctx.as(ctx.fx.users.teacherA.email);
    const draft = await api(ctx.app, teacherA, 'POST', '/api/tasks', taskPayload(ctx.fx.csLab, 'record'));
    const student = await ctx.as(ctx.fx.studentsA[4].email);
    expect(await status(api(ctx.app, student, 'GET', `/api/tasks/${draft.id}`))).toBe(404);

    await upload(ctx.app, teacherA, `/api/tasks/${draft.id}/files?kind=question_paper`, 'lab.pdf', makePdf(['Lab record']));
    await api(ctx.app, teacherA, 'POST', `/api/tasks/${draft.id}/publish`);
    expect(await status(api(ctx.app, student, 'GET', `/api/tasks/${draft.id}`))).toBe(200);

    // Class B NET task: crA (class A CR) must not see or collect it.
    const teacherB = await ctx.as(ctx.fx.users.teacherB.email);
    const bTask = await api(ctx.app, teacherB, 'POST', '/api/tasks', taskPayload(ctx.fx.csNetB, 'assignment'));
    await upload(ctx.app, teacherB, `/api/tasks/${bTask.id}/files?kind=question_paper`, 'qp.pdf', makePdf(['Assignment']));
    await api(ctx.app, teacherB, 'POST', `/api/tasks/${bTask.id}/publish`);
    const crA = await ctx.as(ctx.fx.users.crA.email);
    expect(await status(api(ctx.app, crA, 'GET', `/api/tasks/${bTask.id}/collection`))).toBe(404);
    expect(await status(api(ctx.app, crA, 'POST', `/api/tasks/${bTask.id}/collection/actions`, { action: 'confirm', enrollmentIds: [ctx.fx.studentsB[0].enrollmentId] }))).toBe(404);

    // crLab is scoped to the LAB subject only: a DBMS assignment in the same class is off-limits.
    const dbTask = await api(ctx.app, teacherB, 'POST', '/api/tasks', taskPayload(ctx.fx.csDb, 'assignment'));
    await upload(ctx.app, teacherB, `/api/tasks/${dbTask.id}/files?kind=question_paper`, 'qp.pdf', makePdf(['DB assignment']));
    await api(ctx.app, teacherB, 'POST', `/api/tasks/${dbTask.id}/publish`);
    const crLab = await ctx.as(ctx.fx.users.crLab.email);
    const asStudent = await api(ctx.app, crLab, 'GET', `/api/tasks/${dbTask.id}`);
    expect(asStudent.perms.collect).toBe(false); // visible as a student of the class, but no CR rights
    expect(await status(api(ctx.app, crLab, 'POST', `/api/tasks/${dbTask.id}/collection/actions`, { action: 'confirm', enrollmentIds: [ctx.fx.studentsA[3].enrollmentId] }))).toBe(403);
    expect(await status(api(ctx.app, crLab, 'GET', `/api/tasks/${dbTask.id}/collection`))).toBe(403);
  });

  it('revoking a role immediately disables its scoped assignments', async () => {
    const admin = await ctx.as(ctx.fx.users.admin.email);
    const s = await login(ctx.app, ctx.fx.users.crLab.email, PASSWORD);
    const before = await api(ctx.app, s, 'GET', '/api/auth/me');
    expect(before.roles).toContain('cr');
    await api(ctx.app, admin, 'PATCH', `/api/admin/users/${ctx.fx.users.crLab.id}`, { roles: ['student'] });
    const after = await api(ctx.app, s, 'GET', '/api/auth/me');
    expect(after.roles).not.toContain('cr');
    expect(after.scopes.cr).toHaveLength(0);
    await api(ctx.app, admin, 'PATCH', `/api/admin/users/${ctx.fx.users.crLab.id}`, { roles: ['student', 'cr'] });
  });
});

describe('demo sign-in', () => {
  it('does not exist unless DEMO_LOGIN is on, and is refused in production', async () => {
    expect((await raw(ctx.app, null, 'POST', '/api/auth/demo-login', { email: ctx.fx.users.admin.email })).statusCode).toBe(404);
    expect((await raw(ctx.app, null, 'GET', '/api/auth/demo-accounts')).statusCode).toBe(404);
    const { loadConfig } = await import('../src/config.js');
    expect(() => loadConfig({ NODE_ENV: 'production', DATABASE_URL: 'postgres://x', DEMO_LOGIN: 'true' } as any)).toThrow(/DEMO_LOGIN/);
  });

  it('signs in as any active account without a password when enabled, and audits it', async () => {
    const { buildApp } = await import('../src/app.js');
    const { loadConfig } = await import('../src/config.js');
    const demo = await buildApp({ config: loadConfig({ NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://localhost:5432/classflow_test', DEMO_LOGIN: 'true', JOBS_ENABLED: 'false' } as any), pool: ctx.pool, storage: ctx.storage });
    try {
      const list = await demo.inject({ method: 'GET', url: '/api/auth/demo-accounts' });
      expect(list.json().accounts.some((a: any) => a.email === ctx.fx.users.teacherA.email)).toBe(true);
      const res = await demo.inject({ method: 'POST', url: '/api/auth/demo-login', payload: { email: ctx.fx.users.teacherA.email } });
      expect(res.statusCode).toBe(200);
      const cookie = String(res.headers['set-cookie']).split(';')[0];
      const me = await demo.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
      expect(me.json().user.email).toBe(ctx.fx.users.teacherA.email);
      const audited = await ctx.pool.query(`SELECT 1 FROM audit_events WHERE action = 'auth.demo_login' AND actor_id = $1`, [ctx.fx.users.teacherA.id]);
      expect(audited.rowCount).toBe(1);
    } finally {
      await demo.close();
    }
  });
});
