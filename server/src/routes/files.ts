import type { FastifyInstance } from 'fastify';
import { one } from '../db/pool.js';
import { actorOf, requireAuth } from '../http.js';
import { notFound } from '../lib/errors.js';
import { contentDisposition } from '../lib/fileType.js';
import { audit } from '../services/audit.js';
import { isUuid, taskForRequest } from '../services/tasks.js';

export async function fileRoutes(app: FastifyInstance) {
  const { pool, storage, config } = app.deps;

  /**
   * Authorised download. Question papers and reference files: anyone who can view the task.
   * Submission files: current members of the submitting group, and the subject/class teachers.
   * Everyone else gets 404 so file ids cannot be probed.
   */
  app.get('/files/:id/download', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound('File');
    const file = await one(pool, `SELECT * FROM files WHERE id = $1 AND status <> 'deleted'`, [id]);
    if (!file || !file.task_id) throw notFound('File');
    const { task, perms } = await taskForRequest(req, pool, file.task_id).catch(() => { throw notFound('File'); });

    let auditDownload = false;
    if (file.purpose === 'submission') {
      const link = await one(pool, `SELECT sv.submission_id, s.group_id FROM submission_versions sv JOIN submissions s ON s.id = sv.submission_id WHERE sv.file_id = $1`, [id]);
      if (!link) throw notFound('File');
      let allowed = perms.viewSubmissionFiles;
      if (!allowed && perms.studentEnrollmentId) {
        allowed = !!(await one(pool, 'SELECT 1 FROM group_members WHERE group_id = $1 AND enrollment_id = $2 AND left_at IS NULL', [link.group_id, perms.studentEnrollmentId]));
      }
      if (!allowed) throw notFound('File');
      auditDownload = perms.viewSubmissionFiles;
    } else {
      const tf = await one(pool, 'SELECT is_current FROM task_files WHERE file_id = $1', [id]);
      // Students only receive the current version of a paper; staff can retrieve superseded ones.
      if (!tf || (!tf.is_current && !perms.viewRoster)) throw notFound('File');
    }

    await pool.query('INSERT INTO file_downloads (file_id, user_id) VALUES ($1, $2)', [id, auth.user.id]);
    if (auditDownload) {
      await audit(pool, actorOf(req, perms.manage ? 'subject_teacher' : 'class_teacher'), {
        action: 'file.downloaded', entityType: 'file', entityId: id, classId: task.class_id, taskId: task.id, summary: `Downloaded submission file "${file.safe_name}"`,
      });
    }

    const disposition = contentDisposition(file.safe_name);
    const signed = await storage.signedUrl(file.storage_key, { filename: file.safe_name, contentType: file.mime_type, ttlSeconds: config.SIGNED_URL_TTL_SECONDS, disposition });
    if (signed) return reply.header('cache-control', 'no-store').redirect(signed, 302);
    let stream;
    try {
      stream = await storage.open(file.storage_key);
    } catch {
      req.log.error({ fileId: id }, 'stored file missing from storage');
      return reply.status(503).send({ error: { code: 'storage_unavailable', message: 'The file is temporarily unavailable' } });
    }
    return reply
      .header('content-type', file.mime_type)
      .header('content-length', String(file.size_bytes))
      .header('content-disposition', disposition)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .send(stream);
  });
}
