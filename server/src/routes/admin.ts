import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hashPassword } from '../auth/password.js';
import { revokeAllSessions } from '../auth/session.js';
import { ROLES, type Role } from '../authz/grants.js';
import { type Client, many, one, tx } from '../db/pool.js';
import { actorOf, parse, requireRole } from '../http.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { parseCsv } from '../lib/csv.js';
import { KNOWN_KINDS } from '../lib/fileType.js';
import { audit } from '../services/audit.js';
import { runJobsOnce } from '../services/jobs.js';
import { SETTING_KEYS, getSettings } from '../services/settings.js';
import { isUuid } from '../services/tasks.js';

const roleEnum = z.enum(ROLES as [Role, ...Role[]]);
const email = z.string().trim().toLowerCase().email().max(254);

/** Random temporary password; the user must replace it at first sign-in. Shown to the admin once, never stored in plain text. */
function temporaryPassword(): string {
  return `${randomBytes(9).toString('base64url')}-${Math.floor(10 + Math.random() * 89)}`;
}

async function createUser(c: Client, by: string, u: { email: string; fullName: string; roles: Role[]; registerNumber?: string | null; employeeCode?: string | null; departmentId?: string | null; designation?: string }) {
  const password = temporaryPassword();
  const user = await one(c, `INSERT INTO users (email, full_name, password_hash, must_change_password) VALUES ($1,$2,$3,true) RETURNING id`, [u.email, u.fullName, await hashPassword(password)]);
  for (const r of new Set(u.roles)) await c.query('INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1,$2,$3)', [user.id, r, by]);
  if (u.registerNumber) await c.query('INSERT INTO student_profiles (user_id, register_number, department_id) VALUES ($1,$2,$3)', [user.id, u.registerNumber, u.departmentId ?? null]);
  if (u.employeeCode) await c.query('INSERT INTO faculty_profiles (user_id, employee_code, department_id, designation) VALUES ($1,$2,$3,$4)', [user.id, u.employeeCode, u.departmentId ?? null, u.designation ?? '']);
  return { id: user.id as string, temporaryPassword: password };
}

export async function adminRoutes(app: FastifyInstance) {
  const { pool, storage } = app.deps;
  const admin = (req: any) => requireRole(req, 'admin');
  const actor = (req: any) => actorOf(req, 'admin');

  // ---------------------------------------------------------------- users
  app.get('/admin/users', async (req) => {
    admin(req);
    const qy = parse(z.object({ q: z.string().trim().max(100).optional(), role: roleEnum.optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(10).max(100).default(25) }), req.query);
    const where = `($1::text IS NULL OR u.full_name ILIKE '%' || $1 || '%' OR u.email::text ILIKE '%' || $1 || '%' OR sp.register_number ILIKE '%' || $1 || '%' OR fp.employee_code ILIKE '%' || $1 || '%')
                   AND ($2::role_name IS NULL OR EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role = $2))`;
    const [rows, total] = await Promise.all([
      many(pool, `SELECT u.id, u.email, u.full_name, u.is_active, u.must_change_password, u.last_login_at, u.locked_until, u.created_at,
                         sp.register_number, fp.employee_code, fp.designation,
                         coalesce((SELECT array_agg(r.role::text ORDER BY r.role) FROM user_roles r WHERE r.user_id = u.id), '{}'::text[]) AS roles
                    FROM users u LEFT JOIN student_profiles sp ON sp.user_id = u.id LEFT JOIN faculty_profiles fp ON fp.user_id = u.id
                   WHERE ${where} ORDER BY u.full_name LIMIT $3 OFFSET $4`, [qy.q ?? null, qy.role ?? null, qy.pageSize, (qy.page - 1) * qy.pageSize]),
      one(pool, `SELECT count(*)::int AS n FROM users u LEFT JOIN student_profiles sp ON sp.user_id = u.id LEFT JOIN faculty_profiles fp ON fp.user_id = u.id WHERE ${where}`, [qy.q ?? null, qy.role ?? null]),
    ]);
    return { users: rows, total: total.n, page: qy.page, pageSize: qy.pageSize };
  });

  app.post('/admin/users', async (req, reply) => {
    const auth = admin(req);
    const body = parse(z.object({
      email, fullName: z.string().trim().min(2).max(120), roles: z.array(roleEnum).min(1),
      registerNumber: z.string().trim().max(40).nullable().optional(), employeeCode: z.string().trim().max(40).nullable().optional(),
      departmentId: z.uuid().nullable().optional(), designation: z.string().trim().max(80).optional(),
    }), req.body);
    const created = await tx(pool, async (c) => {
      const r = await createUser(c, auth.user.id, body);
      await audit(c, actor(req), { action: 'user.created', entityType: 'user', entityId: r.id, summary: `Created user ${body.email} with roles ${body.roles.join(', ')}`, after: { email: body.email, roles: body.roles } });
      return r;
    });
    return reply.status(201).send(created);
  });

  app.patch('/admin/users/:id', async (req) => {
    const auth = admin(req);
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('User');
    const body = parse(z.object({ fullName: z.string().trim().min(2).max(120).optional(), isActive: z.boolean().optional(), roles: z.array(roleEnum).optional(), unlock: z.boolean().optional() }), req.body);
    await tx(pool, async (c) => {
      const user = await one(c, `SELECT u.*, coalesce((SELECT array_agg(role::text) FROM user_roles WHERE user_id = u.id), '{}'::text[]) AS roles FROM users u WHERE u.id = $1 FOR UPDATE`, [id]);
      if (!user) throw notFound('User');
      if (id === auth.user.id && (body.isActive === false || (body.roles && !body.roles.includes('admin')))) throw badRequest('You cannot deactivate yourself or remove your own administrator role');
      if (body.fullName) await c.query('UPDATE users SET full_name = $2, updated_at = now() WHERE id = $1', [id, body.fullName]);
      if (body.isActive !== undefined) {
        await c.query('UPDATE users SET is_active = $2, updated_at = now() WHERE id = $1', [id, body.isActive]);
        if (!body.isActive) await revokeAllSessions(c, id);
      }
      if (body.unlock) await c.query('UPDATE users SET locked_until = NULL, failed_login_count = 0 WHERE id = $1', [id]);
      if (body.roles) {
        const next = [...new Set(body.roles)];
        await c.query('DELETE FROM user_roles WHERE user_id = $1 AND NOT (role = ANY($2::role_name[]))', [id, next]);
        for (const r of next) await c.query('INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [id, r, auth.user.id]);
      }
      await audit(c, actor(req), {
        action: body.roles ? 'user.roles_changed' : 'user.updated', entityType: 'user', entityId: id, summary: `Updated ${user.email}`,
        before: { full_name: user.full_name, is_active: user.is_active, roles: user.roles }, after: body,
      });
    });
    return { ok: true };
  });

  app.post('/admin/users/:id/reset-password', async (req) => {
    admin(req);
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('User');
    const password = temporaryPassword();
    const hash = await hashPassword(password);
    await tx(pool, async (c) => {
      const r = await c.query('UPDATE users SET password_hash = $2, must_change_password = true, locked_until = NULL, failed_login_count = 0, updated_at = now() WHERE id = $1 RETURNING email', [id, hash]);
      if (!r.rowCount) throw notFound('User');
      await revokeAllSessions(c, id);
      await audit(c, actor(req), { action: 'user.password_reset', entityType: 'user', entityId: id, summary: `Issued a temporary password for ${r.rows[0].email}; sessions revoked` });
    });
    return { temporaryPassword: password };
  });

  // ---------------------------------------------------------------- departments & subjects
  app.get('/admin/departments', async (req) => {
    admin(req);
    return { departments: await many(pool, 'SELECT * FROM departments ORDER BY code') };
  });

  app.post('/admin/departments', async (req, reply) => {
    admin(req);
    const body = parse(z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,16}$/), name: z.string().trim().min(2).max(120) }), req.body);
    const r = await tx(pool, async (c) => {
      const d = await one(c, 'INSERT INTO departments (code, name) VALUES ($1,$2) RETURNING id', [body.code, body.name]);
      await audit(c, actor(req), { action: 'department.created', entityType: 'department', entityId: d.id, summary: `Created department ${body.code}` });
      return d;
    });
    return reply.status(201).send(r);
  });

  app.get('/admin/subjects', async (req) => {
    admin(req);
    return { subjects: await many(pool, 'SELECT s.*, d.code AS department_code FROM subjects s JOIN departments d ON d.id = s.department_id ORDER BY d.code, s.code') };
  });

  app.post('/admin/subjects', async (req, reply) => {
    admin(req);
    const body = parse(z.object({ departmentId: z.uuid(), code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,16}$/), name: z.string().trim().min(2).max(120) }), req.body);
    const r = await tx(pool, async (c) => {
      const s = await one(c, 'INSERT INTO subjects (department_id, code, name) VALUES ($1,$2,$3) RETURNING id', [body.departmentId, body.code, body.name]);
      await audit(c, actor(req), { action: 'subject.created', entityType: 'subject', entityId: s.id, summary: `Created subject ${body.code} ${body.name}` });
      return s;
    });
    return reply.status(201).send(r);
  });

  // ---------------------------------------------------------------- classes
  app.post('/admin/classes', async (req, reply) => {
    admin(req);
    const body = parse(z.object({
      departmentId: z.uuid(), academicYear: z.string().regex(/^\d{4}-\d{2}$/), name: z.string().trim().min(1).max(40),
      yearOfStudy: z.number().int().min(1).max(6), semester: z.number().int().min(1).max(12),
    }), req.body);
    const r = await tx(pool, async (c) => {
      const cls = await one(c, 'INSERT INTO class_sections (department_id, academic_year, name, year_of_study, semester) VALUES ($1,$2,$3,$4,$5) RETURNING id', [body.departmentId, body.academicYear, body.name, body.yearOfStudy, body.semester]);
      await audit(c, actor(req), { action: 'class.created', entityType: 'class', entityId: cls.id, classId: cls.id, summary: `Created class ${body.name} (${body.academicYear})` });
      return cls;
    });
    return reply.status(201).send(r);
  });

  app.patch('/admin/classes/:id', async (req) => {
    admin(req);
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('Class');
    const body = parse(z.object({ isActive: z.boolean() }), req.body);
    await tx(pool, async (c) => {
      const r = await c.query('UPDATE class_sections SET is_active = $2 WHERE id = $1', [id, body.isActive]);
      if (!r.rowCount) throw notFound('Class');
      await audit(c, actor(req), { action: 'class.updated', entityType: 'class', entityId: id, classId: id, summary: `${body.isActive ? 'Activated' : 'Archived'} class` });
    });
    return { ok: true };
  });

  app.post('/admin/classes/:id/subjects', async (req, reply) => {
    admin(req);
    const { id } = req.params as { id: string };
    const body = parse(z.object({ subjectId: z.uuid() }), req.body);
    const r = await tx(pool, async (c) => {
      const cls = await one(c, 'SELECT department_id FROM class_sections WHERE id = $1', [id]);
      if (!cls) throw notFound('Class');
      const cs = await one(c, 'INSERT INTO class_subjects (class_id, subject_id) VALUES ($1,$2) RETURNING id', [id, body.subjectId]);
      await audit(c, actor(req), { action: 'mapping.subject_added', entityType: 'class_subject', entityId: cs.id, classId: id, summary: 'Added a subject to the class' });
      return cs;
    });
    return reply.status(201).send(r);
  });

  app.delete('/admin/classes/:id/subjects/:classSubjectId', async (req) => {
    admin(req);
    const { id, classSubjectId } = req.params as { id: string; classSubjectId: string };
    if (!isUuid(classSubjectId)) throw notFound('Subject');
    await tx(pool, async (c) => {
      if (await one(c, 'SELECT 1 FROM tasks WHERE class_subject_id = $1 LIMIT 1', [classSubjectId])) throw conflict('Subjects with tasks cannot be removed');
      const r = await c.query('DELETE FROM class_subjects WHERE id = $1 AND class_id = $2', [classSubjectId, id]);
      if (!r.rowCount) throw notFound('Subject');
      await audit(c, actor(req), { action: 'mapping.subject_removed', entityType: 'class_subject', entityId: classSubjectId, classId: id, summary: 'Removed a subject from the class' });
    });
    return { ok: true };
  });

  app.post('/admin/classes/:id/class-teachers', async (req) => {
    const auth = admin(req);
    const { id } = req.params as { id: string };
    const body = parse(z.object({ teacherId: z.uuid(), canFinalize: z.boolean().default(false) }), req.body);
    await tx(pool, async (c) => {
      const t = await one(c, `SELECT u.full_name FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'class_teacher' WHERE u.id = $1`, [body.teacherId]);
      if (!t) throw badRequest('That user does not hold the class teacher role');
      await c.query(`INSERT INTO class_teachers (class_id, teacher_id, can_finalize, assigned_by) VALUES ($1,$2,$3,$4)
                     ON CONFLICT (class_id, teacher_id) DO UPDATE SET can_finalize = EXCLUDED.can_finalize`, [id, body.teacherId, body.canFinalize, auth.user.id]);
      await audit(c, actor(req), { action: 'mapping.class_teacher_assigned', entityType: 'class', entityId: id, classId: id, summary: `Assigned ${t.full_name} as class teacher`, after: body });
    });
    return { ok: true };
  });

  app.delete('/admin/classes/:id/class-teachers/:teacherId', async (req) => {
    admin(req);
    const { id, teacherId } = req.params as { id: string; teacherId: string };
    if (!isUuid(teacherId) || !isUuid(id)) throw notFound('Mapping');
    await tx(pool, async (c) => {
      const r = await c.query('DELETE FROM class_teachers WHERE class_id = $1 AND teacher_id = $2', [id, teacherId]);
      if (!r.rowCount) throw notFound('Mapping');
      await audit(c, actor(req), { action: 'mapping.class_teacher_removed', entityType: 'class', entityId: id, classId: id, summary: 'Removed a class teacher', before: { teacherId } });
    });
    return { ok: true };
  });

  app.get('/admin/classes/:id/class-teachers', async (req) => {
    admin(req);
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('Class');
    const [assigned, candidates] = await Promise.all([
      many(pool, 'SELECT u.id, u.full_name AS name, ct.can_finalize FROM class_teachers ct JOIN users u ON u.id = ct.teacher_id WHERE ct.class_id = $1', [id]),
      many(pool, `SELECT u.id, u.full_name AS name FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'class_teacher' WHERE u.is_active ORDER BY u.full_name`),
    ]);
    return { assigned, candidates };
  });

  // ---------------------------------------------------------------- enrollments
  app.get('/admin/classes/:id/enrollments', async (req) => {
    admin(req);
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('Class');
    return {
      enrollments: await many(pool, `SELECT e.id, e.roll_number, e.status, e.enrolled_at, e.withdrawn_at, u.id AS user_id, u.full_name, u.email, sp.register_number
                                       FROM enrollments e JOIN users u ON u.id = e.student_id LEFT JOIN student_profiles sp ON sp.user_id = u.id
                                      WHERE e.class_id = $1 ORDER BY length(e.roll_number), e.roll_number`, [id]),
    };
  });

  app.post('/admin/classes/:id/enrollments', async (req, reply) => {
    admin(req);
    const { id } = req.params as { id: string };
    const body = parse(z.object({ studentId: z.uuid(), rollNumber: z.string().trim().min(1).max(30) }), req.body);
    const r = await tx(pool, async (c) => {
      const st = await one(c, `SELECT 1 FROM user_roles WHERE user_id = $1 AND role = 'student'`, [body.studentId]);
      if (!st) throw badRequest('That user does not hold the student role');
      const e = await one(c, 'INSERT INTO enrollments (class_id, student_id, roll_number) VALUES ($1,$2,$3) RETURNING id', [id, body.studentId, body.rollNumber]);
      await audit(c, actor(req), { action: 'enrollment.created', entityType: 'enrollment', entityId: e.id, classId: id, summary: `Enrolled roll ${body.rollNumber}` });
      return e;
    });
    return reply.status(201).send(r);
  });

  /**
   * Roster import. CSV columns: roll_number, full_name, email, register_number (header required).
   * Existing users (matched by email) are enrolled; new users are created with a temporary password
   * that is returned once so it can be distributed.
   */
  app.post('/admin/classes/:id/enrollments/import', async (req) => {
    const auth = admin(req);
    const { id } = req.params as { id: string };
    const body = parse(z.object({ csv: z.string().min(1).max(2_000_000) }), req.body);
    const rows = parseCsv(body.csv);
    if (rows.length < 2) throw badRequest('The CSV needs a header row and at least one student');
    const header = rows[0].map((h) => h.toLowerCase().replace(/\s+/g, '_'));
    const col = (name: string) => header.indexOf(name);
    for (const required of ['roll_number', 'full_name', 'email']) if (col(required) < 0) throw badRequest(`Missing column "${required}"`);
    const cls = await one(pool, 'SELECT department_id FROM class_sections WHERE id = $1', [id]);
    if (!cls) throw notFound('Class');
    const entries = rows.slice(1).map((r, i) => ({
      line: i + 2, roll: r[col('roll_number')] ?? '', name: r[col('full_name')] ?? '', email: (r[col('email')] ?? '').toLowerCase(),
      register: col('register_number') >= 0 ? r[col('register_number')] || null : null,
    }));
    const problems: string[] = [];
    const seenRoll = new Set<string>();
    const seenEmail = new Set<string>();
    for (const e of entries) {
      if (!e.roll || !e.name || !email.safeParse(e.email).success) problems.push(`Line ${e.line}: roll number, name and a valid email are required`);
      if (seenRoll.has(e.roll)) problems.push(`Line ${e.line}: duplicate roll number ${e.roll}`);
      if (seenEmail.has(e.email)) problems.push(`Line ${e.line}: duplicate email ${e.email}`);
      seenRoll.add(e.roll); seenEmail.add(e.email);
    }
    if (problems.length) throw badRequest(problems[0], problems);

    return tx(pool, async (c) => {
      const created: { email: string; fullName: string; rollNumber: string; temporaryPassword: string }[] = [];
      let enrolled = 0;
      for (const e of entries) {
        let user = await one(c, 'SELECT id FROM users WHERE email = $1', [e.email]);
        if (!user) {
          const u = await createUser(c, auth.user.id, { email: e.email, fullName: e.name, roles: ['student'], registerNumber: e.register, departmentId: cls.department_id });
          user = { id: u.id };
          created.push({ email: e.email, fullName: e.name, rollNumber: e.roll, temporaryPassword: u.temporaryPassword });
        } else {
          await c.query(`INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1, 'student', $2) ON CONFLICT DO NOTHING`, [user.id, auth.user.id]);
        }
        const exists = await one(c, 'SELECT id, roll_number FROM enrollments WHERE class_id = $1 AND student_id = $2', [id, user.id]);
        if (exists) {
          if (exists.roll_number !== e.roll) throw conflict(`Line ${e.line}: ${e.email} is already enrolled with roll number ${exists.roll_number}`);
          continue;
        }
        await c.query('INSERT INTO enrollments (class_id, student_id, roll_number) VALUES ($1,$2,$3)', [id, user.id, e.roll]);
        enrolled++;
      }
      await audit(c, actor(req), { action: 'enrollment.imported', entityType: 'class', entityId: id, classId: id, summary: `Imported roster: ${enrolled} enrolled, ${created.length} new account(s)` });
      return { enrolled, created };
    });
  });

  app.patch('/admin/enrollments/:id', async (req) => {
    const auth = admin(req);
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('Enrollment');
    const body = parse(z.object({ status: z.enum(['active', 'withdrawn']).optional(), rollNumber: z.string().trim().min(1).max(30).optional(), reason: z.string().trim().min(3).max(500) }), req.body);
    await tx(pool, async (c) => {
      const e = await one(c, 'SELECT * FROM enrollments WHERE id = $1 FOR UPDATE', [id]);
      if (!e) throw notFound('Enrollment');
      if (body.rollNumber && body.rollNumber !== e.roll_number) await c.query('UPDATE enrollments SET roll_number = $2 WHERE id = $1', [id, body.rollNumber]);
      if (body.status && body.status !== e.status) {
        await c.query(`UPDATE enrollments SET status = $2, withdrawn_at = CASE WHEN $2 = 'withdrawn' THEN now() ELSE NULL END WHERE id = $1`, [id, body.status]);
        if (body.status === 'withdrawn') {
          // Leave active PPT groups so the student no longer appears as a member; history is kept.
          const left = await many(c, `UPDATE group_members SET left_at = now(), removed_by = $2, change_reason = $3 WHERE enrollment_id = $1 AND left_at IS NULL RETURNING group_id`, [id, auth.user.id, `Withdrawn: ${body.reason}`]);
          for (const g of left) {
            const n = await one(c, 'SELECT count(*)::int AS n FROM group_members WHERE group_id = $1 AND left_at IS NULL', [g.group_id]);
            if (n.n === 0) await c.query(`UPDATE ppt_groups SET status = 'dissolved' WHERE id = $1`, [g.group_id]);
          }
        }
      }
      await audit(c, actor(req), { action: 'enrollment.updated', entityType: 'enrollment', entityId: id, classId: e.class_id, reason: body.reason, summary: `Updated enrollment ${e.roll_number}`, before: { status: e.status, roll_number: e.roll_number }, after: { status: body.status ?? e.status, roll_number: body.rollNumber ?? e.roll_number } });
    });
    return { ok: true };
  });

  // ---------------------------------------------------------------- settings, storage, audit, jobs
  app.get('/admin/settings', async (req) => {
    admin(req);
    return { settings: await getSettings(pool), knownFileTypes: KNOWN_KINDS };
  });

  app.put('/admin/settings', async (req) => {
    const auth = admin(req);
    const body = parse(z.object({
      allowed_file_types: z.array(z.enum(KNOWN_KINDS as [string, ...string[]])).min(1).optional(),
      max_upload_mb: z.number().int().min(1).max(500).optional(),
      max_extension_days: z.number().int().min(0).max(365).optional(),
      max_late_penalty_percent: z.number().min(0).max(100).optional(),
      file_retention_days: z.number().int().min(30).max(3650).optional(),
    }), req.body);
    await tx(pool, async (c) => {
      const before = await getSettings(c);
      for (const k of SETTING_KEYS) {
        if (body[k] === undefined) continue;
        await c.query('UPDATE system_settings SET value = $2, updated_by = $3, updated_at = now() WHERE key = $1', [k, JSON.stringify(body[k]), auth.user.id]);
      }
      await audit(c, actor(req), { action: 'settings.updated', entityType: 'system_settings', summary: `Updated ${Object.keys(body).join(', ')}`, before, after: body });
    });
    return { settings: await getSettings(pool) };
  });

  app.get('/admin/storage', async (req) => {
    admin(req);
    let health = 'ok';
    try { await storage.check(); } catch { health = 'unavailable'; }
    const [totals, byPurpose, failures, failureCount] = await Promise.all([
      one(pool, `SELECT count(*)::int AS files, coalesce(sum(size_bytes), 0)::bigint AS bytes,
                        count(*) FILTER (WHERE status = 'superseded')::int AS superseded, coalesce(sum(size_bytes) FILTER (WHERE status = 'superseded'), 0)::bigint AS superseded_bytes
                   FROM files WHERE status <> 'deleted'`),
      many(pool, `SELECT purpose, count(*)::int AS files, sum(size_bytes)::bigint AS bytes FROM files WHERE status <> 'deleted' GROUP BY purpose ORDER BY purpose`),
      many(pool, `SELECT f.id, f.created_at, f.purpose, f.original_name, f.size_bytes, f.reason, u.full_name AS user_name, t.title AS task_title
                    FROM upload_failures f LEFT JOIN users u ON u.id = f.user_id LEFT JOIN tasks t ON t.id = f.task_id ORDER BY f.created_at DESC LIMIT 50`),
      one(pool, `SELECT count(*)::int AS n FROM upload_failures WHERE created_at > now() - interval '7 days'`),
    ]);
    return { driver: storage.name, health, totals, byPurpose, recentFailures: failures, failuresLast7Days: failureCount.n };
  });

  app.get('/admin/audit', async (req) => {
    admin(req);
    const qy = parse(z.object({
      q: z.string().trim().max(100).optional(), action: z.string().trim().max(80).optional(), entityType: z.string().trim().max(40).optional(),
      actorId: z.uuid().optional(), taskId: z.uuid().optional(), from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional(),
      page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(10).max(200).default(50),
    }), req.query);
    const params = [qy.q ?? null, qy.action ?? null, qy.entityType ?? null, qy.actorId ?? null, qy.taskId ?? null, qy.from ?? null, qy.to ?? null];
    const where = `($1::text IS NULL OR a.summary ILIKE '%' || $1 || '%' OR u.full_name ILIKE '%' || $1 || '%')
      AND ($2::text IS NULL OR a.action LIKE $2 || '%') AND ($3::text IS NULL OR a.entity_type = $3) AND ($4::uuid IS NULL OR a.actor_id = $4)
      AND ($5::uuid IS NULL OR a.task_id = $5) AND ($6::timestamptz IS NULL OR a.occurred_at >= $6) AND ($7::timestamptz IS NULL OR a.occurred_at <= $7)`;
    const [rows, total] = await Promise.all([
      many(pool, `SELECT a.id, a.occurred_at, a.actor_role, a.action, a.entity_type, a.entity_id, a.task_id, a.summary, a.before, a.after, a.reason, a.request_id, host(a.ip) AS ip, u.full_name AS actor_name
                    FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id WHERE ${where} ORDER BY a.occurred_at DESC LIMIT $8 OFFSET $9`,
        [...params, qy.pageSize, (qy.page - 1) * qy.pageSize]),
      one(pool, `SELECT count(*)::int AS n FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id WHERE ${where}`, params),
    ]);
    return { events: rows, total: total.n, page: qy.page, pageSize: qy.pageSize };
  });

  app.post('/admin/jobs/run', async (req) => {
    admin(req);
    const result = await runJobsOnce({ pool }, req.log);
    await audit(pool, actor(req), { action: 'jobs.run', entityType: 'system', summary: `Ran background jobs manually: ${JSON.stringify(result)}` });
    return result;
  });
}
