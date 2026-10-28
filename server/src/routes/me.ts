import type { FastifyInstance } from 'fastify';
import { many } from '../db/pool.js';
import { requireAuth } from '../http.js';

/** Student self-service views. Everything is filtered to the caller's own enrollments. */
export async function meRoutes(app: FastifyInstance) {
  const { pool } = app.deps;

  app.get('/me/subjects', async (req) => {
    const auth = requireAuth(req);
    const classIds = auth.grants.enrollments.map((e) => e.classId);
    if (!classIds.length) return { subjects: [] };
    const subjects = await many(pool, `
      SELECT cs.id AS class_subject_id, cs.class_id, s.code, s.name, d.code || ' ' || c.name AS class_label,
             coalesce((SELECT json_agg(u.full_name ORDER BY u.full_name) FROM class_subject_teachers t JOIN users u ON u.id = t.teacher_id WHERE t.class_subject_id = cs.id), '[]') AS teachers,
             (SELECT count(*)::int FROM tasks t WHERE t.class_subject_id = cs.id AND t.published_at IS NOT NULL AND t.status IN ('published', 'closed')) AS task_count,
             (SELECT count(*)::int FROM tasks t WHERE t.class_subject_id = cs.id AND t.status = 'published') AS open_count
        FROM class_subjects cs JOIN subjects s ON s.id = cs.subject_id JOIN class_sections c ON c.id = cs.class_id JOIN departments d ON d.id = c.department_id
       WHERE cs.class_id = ANY($1) ORDER BY s.code`, [classIds]);
    return { subjects };
  });

  /** Every upload made for a group the student currently belongs to — their submission receipts. */
  app.get('/me/submissions', async (req) => {
    const auth = requireAuth(req);
    const ids = auth.grants.enrollments.map((e) => e.enrollmentId);
    if (!ids.length) return { submissions: [] };
    const rows = await many(pool, `
      SELECT t.id AS task_id, t.title AS task_title, s.code AS subject_code, g.label AS group_label, pc.mode AS ppt_mode, tp.title AS topic_title,
             sb.status, v.version_no, v.submitted_at, v.is_late, v.is_correction, v.on_behalf, u.full_name AS uploaded_by_name,
             f.id AS file_id, f.safe_name, f.size_bytes, f.sha256
        FROM group_members gm
        JOIN ppt_groups g ON g.id = gm.group_id
        JOIN tasks t ON t.id = gm.task_id
        JOIN ppt_configs pc ON pc.task_id = t.id
        JOIN class_subjects cs ON cs.id = t.class_subject_id JOIN subjects s ON s.id = cs.subject_id
        JOIN submissions sb ON sb.group_id = g.id
        JOIN submission_versions v ON v.submission_id = sb.id
        JOIN users u ON u.id = v.uploaded_by
        JOIN files f ON f.id = v.file_id
        LEFT JOIN ppt_topics tp ON tp.id = g.topic_id
       WHERE gm.enrollment_id = ANY($1) AND gm.left_at IS NULL
       ORDER BY v.submitted_at DESC`, [ids]);
    return { submissions: rows };
  });
}
