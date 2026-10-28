import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Grants, Role } from '../authz/grants.js';
import { ROLES } from '../authz/grants.js';
import { dbNow, many, one, tx } from '../db/pool.js';
import { actorOf, parse, requireAuth } from '../http.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { physicalStatus, pptStatus } from '../lib/status.js';
import { audit } from '../services/audit.js';
import { workRows } from '../services/reports.js';
import { visibleClassIds } from '../services/scopes.js';
import { isUuid } from '../services/tasks.js';

function classAccess(g: Grants, classId: string) {
  return {
    admin: g.isAdmin,
    classTeacher: g.classTeacherOf.find((c) => c.classId === classId) ?? null,
    teacher: g.teaching.some((t) => t.classId === classId),
    cr: g.crScopes.some((c) => c.classId === classId),
  };
}

async function loadClass(req: FastifyRequest, pool: any, id: string) {
  if (!isUuid(id)) throw notFound('Class');
  const cls = await one(pool, `SELECT c.*, d.code AS department_code, d.name AS department_name FROM class_sections c JOIN departments d ON d.id = c.department_id WHERE c.id = $1`, [id]);
  if (!cls) throw notFound('Class');
  const access = classAccess(requireAuth(req).grants, id);
  if (!access.admin && !access.classTeacher && !access.teacher && !access.cr) throw notFound('Class');
  return { cls, access };
}

/** Class teachers manage mappings for their own classes; administrators for every class. */
function requireMappingRights(access: ReturnType<typeof classAccess>) {
  if (!access.admin && !access.classTeacher) throw forbidden('Only the class teacher or an administrator can change mappings');
  return access.admin ? 'admin' : 'class_teacher';
}

export async function classRoutes(app: FastifyInstance) {
  const { pool } = app.deps;

  app.get('/classes', async (req) => {
    const auth = requireAuth(req);
    const { as } = parse(z.object({ as: z.enum(ROLES as [Role, ...Role[]]).optional() }), req.query);
    const ids = visibleClassIds(auth.grants, as);
    const rows = await many(pool, `
      SELECT c.id, c.name, c.academic_year, c.semester, c.year_of_study, c.is_active, d.code AS department_code,
             (SELECT count(*) FROM enrollments e WHERE e.class_id = c.id AND e.status = 'active')::int AS student_count,
             (SELECT count(*) FROM class_subjects cs WHERE cs.class_id = c.id)::int AS subject_count
        FROM class_sections c JOIN departments d ON d.id = c.department_id
       WHERE ($1::boolean OR c.id = ANY($2::uuid[]))
       ORDER BY c.academic_year DESC, d.code, c.name`, [ids === 'all', ids === 'all' ? [] : ids]);
    return { classes: rows.map((r) => ({ ...r, access: classAccess(auth.grants, r.id) })) };
  });

  app.get('/classes/:id/overview', async (req) => {
    const { id } = req.params as { id: string };
    const { cls, access } = await loadClass(req, pool, id);
    if (!access.admin && !access.classTeacher) throw forbidden('The class overview is available to the class teacher and administrators');
    const now = await dbNow(pool);
    const [subjects, crs, classTeachers] = await Promise.all([
      many(pool, `SELECT cs.id AS class_subject_id, s.code, s.name,
                         coalesce(json_agg(json_build_object('id', u.id, 'name', u.full_name, 'canFinalize', cst.can_finalize)) FILTER (WHERE u.id IS NOT NULL), '[]') AS teachers
                    FROM class_subjects cs JOIN subjects s ON s.id = cs.subject_id
                    LEFT JOIN class_subject_teachers cst ON cst.class_subject_id = cs.id LEFT JOIN users u ON u.id = cst.teacher_id
                   WHERE cs.class_id = $1 GROUP BY cs.id, s.code, s.name ORDER BY s.code`, [id]),
      many(pool, `SELECT a.id, a.class_subject_id, u.full_name AS name, s.code AS subject_code, a.can_upload_on_behalf, a.can_finalize_marks
                    FROM cr_assignments a JOIN users u ON u.id = a.user_id LEFT JOIN class_subjects cs ON cs.id = a.class_subject_id
                    LEFT JOIN subjects s ON s.id = cs.subject_id WHERE a.class_id = $1 ORDER BY u.full_name`, [id]),
      many(pool, `SELECT u.id, u.full_name AS name, ct.can_finalize FROM class_teachers ct JOIN users u ON u.id = ct.teacher_id WHERE ct.class_id = $1`, [id]),
    ]);
    const work = await workRows(pool, { admin: true, classSubjectIds: [], classIds: [], crClassSubjectIds: [], crClassIds: [] }, { classId: id }, ['ppt', 'assignment', 'record']);
    const perSubject = new Map<string, any>();
    const queues = { collectedAwaitingCheck: 0, awaitingGrading: 0, draftMarks: 0, awaitingFinalization: 0, corrections: 0, returnedSubmissions: 0, missing: 0, overdue: 0, late: 0 };
    const tasks = new Map<string, any>();
    for (const r of work) {
      const status = r.type === 'ppt' ? pptStatus(r, r.submission_status, now) : physicalStatus(r, r.collection_status, now);
      const s = perSubject.get(r.class_subject_id) ?? { total: 0, completed: 0, outstanding: 0, missing: 0, late: 0, finalized: 0, tasks: new Set<string>() };
      perSubject.set(r.class_subject_id, s);
      s.total++;
      s.tasks.add(r.task_id);
      if (['submitted', 'late', 'collected', 'verified'].includes(status)) s.completed++;
      else if (status === 'missing') { s.missing++; queues.missing++; }
      else { s.outstanding++; if (status === 'overdue') queues.overdue++; }
      if (status === 'late' || (r.type !== 'ppt' && r.collection_late)) { s.late++; queues.late++; }
      if (r.mark_status === 'finalized') s.finalized++;
      if (r.type === 'record' && status === 'collected') queues.collectedAwaitingCheck++;
      if (status === 'correction_required') queues.corrections++;
      if (status === 'returned') queues.returnedSubmissions++;
      if (!r.mark_id && ['submitted', 'late', 'verified'].includes(status) || (r.type === 'assignment' && status === 'collected' && !r.mark_id)) queues.awaitingGrading++;
      if (r.mark_status === 'draft') queues.draftMarks++;
      if (r.mark_status === 'reviewed') queues.awaitingFinalization++;
      const t = tasks.get(r.task_id) ?? { id: r.task_id, title: r.task_title, type: r.type, subject_code: r.subject_code, effective_deadline: r.effective_deadline, final_cutoff: r.final_cutoff, original_deadline: r.original_deadline, task_status: r.task_status, total: 0, completed: 0, missing: 0, finalized: 0 };
      t.total++;
      if (['submitted', 'late', 'collected', 'verified'].includes(status)) t.completed++;
      if (status === 'missing') t.missing++;
      if (r.mark_status === 'finalized') t.finalized++;
      tasks.set(r.task_id, t);
    }
    const studentCount = (await one(pool, `SELECT count(*)::int AS n FROM enrollments WHERE class_id = $1 AND status = 'active'`, [id])).n;
    const extensions = await many(pool, `SELECT dc.changed_at, dc.new_effective_deadline, dc.prev_effective_deadline, dc.reason, t.title, s.code AS subject_code, u.full_name AS changed_by_name
                                          FROM deadline_changes dc JOIN tasks t ON t.id = dc.task_id JOIN class_subjects cs ON cs.id = t.class_subject_id
                                          JOIN subjects s ON s.id = cs.subject_id JOIN users u ON u.id = dc.changed_by
                                         WHERE cs.class_id = $1 ORDER BY dc.changed_at DESC LIMIT 20`, [id]);
    return {
      now,
      class: cls,
      studentCount,
      classTeachers,
      crs,
      queues,
      subjects: subjects.map((s) => {
        const p = perSubject.get(s.class_subject_id);
        return { ...s, taskCount: p?.tasks.size ?? 0, total: p?.total ?? 0, completed: p?.completed ?? 0, outstanding: p?.outstanding ?? 0, missing: p?.missing ?? 0, late: p?.late ?? 0, finalized: p?.finalized ?? 0, completionRate: p?.total ? Math.round((p.completed / p.total) * 1000) / 10 : null };
      }),
      tasks: [...tasks.values()].sort((a, b) => +new Date(b.effective_deadline) - +new Date(a.effective_deadline)),
      extensions,
    };
  });

  app.get('/classes/:id/roster', async (req) => {
    const { id } = req.params as { id: string };
    const { access } = await loadClass(req, pool, id);
    const full = access.admin || !!access.classTeacher;
    const qy = parse(z.object({ q: z.string().trim().max(100).optional(), includeWithdrawn: z.enum(['true', 'false']).default('false') }), req.query);
    const students = await many(pool, `
      SELECT e.id AS enrollment_id, e.roll_number, e.status, e.enrolled_at, u.full_name, ${full ? 'u.email, sp.register_number,' : ''} u.id AS user_id
        FROM enrollments e JOIN users u ON u.id = e.student_id LEFT JOIN student_profiles sp ON sp.user_id = u.id
       WHERE e.class_id = $1 AND ($2::boolean OR e.status = 'active')
         AND ($3::text IS NULL OR u.full_name ILIKE '%' || $3 || '%' OR e.roll_number ILIKE '%' || $3 || '%')
       ORDER BY length(e.roll_number), e.roll_number`, [id, qy.includeWithdrawn === 'true', qy.q ?? null]);
    if (!full) return { full, students: students.map(({ user_id, ...s }) => s) };
    const now = await dbNow(pool);
    const work = await workRows(pool, { admin: true, classSubjectIds: [], classIds: [], crClassSubjectIds: [], crClassIds: [] }, { classId: id }, ['ppt', 'assignment', 'record']);
    const stats = new Map<string, { outstanding: number; missing: number; late: number; completed: number; finalized: number }>();
    for (const r of work) {
      const s = stats.get(r.enrollment_id) ?? { outstanding: 0, missing: 0, late: 0, completed: 0, finalized: 0 };
      const status = r.type === 'ppt' ? pptStatus(r, r.submission_status, now) : physicalStatus(r, r.collection_status, now);
      if (status === 'missing') s.missing++;
      else if (['pending', 'overdue', 'returned', 'correction_required', 'awaiting_allocation'].includes(status)) s.outstanding++;
      else s.completed++;
      if (status === 'late' || (r.type !== 'ppt' && r.collection_late)) s.late++;
      if (r.mark_status === 'finalized') s.finalized++;
      stats.set(r.enrollment_id, s);
    }
    return { full, students: students.map(({ user_id, ...s }) => ({ ...s, stats: stats.get(s.enrollment_id) ?? { outstanding: 0, missing: 0, late: 0, completed: 0, finalized: 0 } })) };
  });

  // -------------------------------------------------------------------------
  // Subject–teacher and CR mappings
  // -------------------------------------------------------------------------

  app.get('/classes/:id/mappings', async (req) => {
    const { id } = req.params as { id: string };
    const { cls, access } = await loadClass(req, pool, id);
    requireMappingRights(access);
    const [subjects, crs, teacherCandidates, crCandidates, availableSubjects] = await Promise.all([
      many(pool, `SELECT cs.id AS class_subject_id, s.id AS subject_id, s.code, s.name,
                         coalesce(json_agg(json_build_object('teacherId', u.id, 'name', u.full_name, 'canFinalize', t.can_finalize) ORDER BY u.full_name) FILTER (WHERE u.id IS NOT NULL), '[]') AS teachers,
                         (SELECT count(*)::int FROM tasks tk WHERE tk.class_subject_id = cs.id) AS task_count
                    FROM class_subjects cs JOIN subjects s ON s.id = cs.subject_id
                    LEFT JOIN class_subject_teachers t ON t.class_subject_id = cs.id LEFT JOIN users u ON u.id = t.teacher_id
                   WHERE cs.class_id = $1 GROUP BY cs.id, s.id ORDER BY s.code`, [id]),
      many(pool, `SELECT a.id, a.user_id, u.full_name AS name, a.class_subject_id, s.code AS subject_code, a.can_upload_on_behalf, a.can_finalize_marks,
                         EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = a.user_id AND r.role = 'cr') AS role_granted
                    FROM cr_assignments a JOIN users u ON u.id = a.user_id LEFT JOIN class_subjects cs ON cs.id = a.class_subject_id
                    LEFT JOIN subjects s ON s.id = cs.subject_id WHERE a.class_id = $1 ORDER BY u.full_name, s.code`, [id]),
      many(pool, `SELECT u.id, u.full_name AS name, fp.employee_code FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'subject_teacher'
                   LEFT JOIN faculty_profiles fp ON fp.user_id = u.id WHERE u.is_active ORDER BY u.full_name`),
      many(pool, `SELECT u.id, u.full_name AS name, e.roll_number, EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role = 'cr') AS has_cr_role
                    FROM enrollments e JOIN users u ON u.id = e.student_id WHERE e.class_id = $1 AND e.status = 'active' ORDER BY length(e.roll_number), e.roll_number`, [id]),
      access.admin ? many(pool, `SELECT s.id, s.code, s.name FROM subjects s WHERE s.department_id = $1 AND NOT EXISTS (SELECT 1 FROM class_subjects cs WHERE cs.class_id = $2 AND cs.subject_id = s.id) ORDER BY s.code`, [cls.department_id, id]) : Promise.resolve([]),
    ]);
    return { class: cls, canSetFinalize: access.admin, subjects, crs, teacherCandidates, crCandidates, availableSubjects };
  });

  app.post('/classes/:id/subject-teachers', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ classSubjectId: z.uuid(), teacherId: z.uuid(), canFinalize: z.boolean().default(true) }), req.body);
    const { access } = await loadClass(req, pool, id);
    const role = requireMappingRights(access);
    await tx(pool, async (c) => {
      const cs = await one(c, 'SELECT cs.id, s.code FROM class_subjects cs JOIN subjects s ON s.id = cs.subject_id WHERE cs.id = $1 AND cs.class_id = $2', [body.classSubjectId, id]);
      if (!cs) throw badRequest('Subject is not offered in this class');
      const teacher = await one(c, `SELECT u.full_name FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'subject_teacher' WHERE u.id = $1 AND u.is_active`, [body.teacherId]);
      if (!teacher) throw badRequest('That user does not hold the subject teacher role');
      const canFinalize = access.admin ? body.canFinalize : true;
      const prev = await one(c, 'SELECT can_finalize FROM class_subject_teachers WHERE class_subject_id = $1 AND teacher_id = $2', [body.classSubjectId, body.teacherId]);
      await c.query(`INSERT INTO class_subject_teachers (class_subject_id, teacher_id, can_finalize, assigned_by) VALUES ($1,$2,$3,$4)
                     ON CONFLICT (class_subject_id, teacher_id) DO UPDATE SET can_finalize = ${access.admin ? 'EXCLUDED.can_finalize' : 'class_subject_teachers.can_finalize'}`,
        [body.classSubjectId, body.teacherId, canFinalize, req.auth!.user.id]);
      await audit(c, actorOf(req, role), { action: 'mapping.subject_teacher_assigned', entityType: 'class_subject', entityId: body.classSubjectId, classId: id, summary: `Assigned ${teacher.full_name} to ${cs.code}`, before: prev ?? undefined, after: { teacherId: body.teacherId, canFinalize } });
    });
    return { ok: true };
  });

  app.delete('/classes/:id/subject-teachers', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ classSubjectId: z.uuid(), teacherId: z.uuid() }), req.body);
    const { access } = await loadClass(req, pool, id);
    const role = requireMappingRights(access);
    await tx(pool, async (c) => {
      const r = await c.query(`DELETE FROM class_subject_teachers t USING class_subjects cs WHERE t.class_subject_id = cs.id AND cs.class_id = $1 AND t.class_subject_id = $2 AND t.teacher_id = $3`, [id, body.classSubjectId, body.teacherId]);
      if (!r.rowCount) throw notFound('Mapping');
      await audit(c, actorOf(req, role), { action: 'mapping.subject_teacher_removed', entityType: 'class_subject', entityId: body.classSubjectId, classId: id, summary: 'Removed a subject teacher mapping', before: { teacherId: body.teacherId } });
    });
    return { ok: true };
  });

  app.post('/classes/:id/crs', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ userId: z.uuid(), classSubjectId: z.uuid().nullable(), canUploadOnBehalf: z.boolean().default(false), canFinalizeMarks: z.boolean().default(false) }), req.body);
    const { access } = await loadClass(req, pool, id);
    const role = requireMappingRights(access);
    if (body.canFinalizeMarks && !access.admin) throw forbidden('Only an administrator can grant a CR permission to finalize marks');
    await tx(pool, async (c) => {
      const user = await one(c, `SELECT u.full_name, EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role = 'cr') AS has_role FROM users u WHERE u.id = $1 AND u.is_active`, [body.userId]);
      if (!user) throw badRequest('User not found');
      if (!user.has_role) throw badRequest('Ask an administrator to grant this student the CR role first');
      if (body.classSubjectId && !(await one(c, 'SELECT 1 FROM class_subjects WHERE id = $1 AND class_id = $2', [body.classSubjectId, id]))) throw badRequest('Subject is not offered in this class');
      const r = await one(c, `INSERT INTO cr_assignments (class_id, user_id, class_subject_id, can_upload_on_behalf, can_finalize_marks, assigned_by)
                              VALUES ($1,$2,$3,$4,$5,$6)
                              ON CONFLICT (class_id, user_id, class_subject_id) DO UPDATE SET can_upload_on_behalf = EXCLUDED.can_upload_on_behalf,
                                can_finalize_marks = ${access.admin ? 'EXCLUDED.can_finalize_marks' : 'cr_assignments.can_finalize_marks'}
                              RETURNING id`, [id, body.userId, body.classSubjectId, body.canUploadOnBehalf, body.canFinalizeMarks, req.auth!.user.id]);
      await audit(c, actorOf(req, role), { action: 'mapping.cr_assigned', entityType: 'cr_assignment', entityId: r.id, classId: id, summary: `Assigned ${user.full_name} as CR${body.classSubjectId ? ' for one subject' : ' for all subjects'}`, after: body });
    });
    return { ok: true };
  });

  app.delete('/classes/:id/crs/:assignmentId', async (req) => {
    const { id, assignmentId } = req.params as { id: string; assignmentId: string };
    if (!isUuid(assignmentId)) throw notFound('Mapping');
    const { access } = await loadClass(req, pool, id);
    const role = requireMappingRights(access);
    await tx(pool, async (c) => {
      const r = await one(c, 'DELETE FROM cr_assignments WHERE id = $1 AND class_id = $2 RETURNING user_id, class_subject_id', [assignmentId, id]);
      if (!r) throw notFound('Mapping');
      await audit(c, actorOf(req, role), { action: 'mapping.cr_removed', entityType: 'cr_assignment', entityId: assignmentId, classId: id, summary: 'Removed a CR assignment', before: r });
    });
    return { ok: true };
  });
}
