import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf, parse, requireAuth } from '../http.js';
import { forbidden } from '../lib/errors.js';
import { toCsv } from '../lib/csv.js';
import { audit } from '../services/audit.js';
import { REPORT_TITLES, REPORT_TYPES, type ReportType, allowedReports, buildReport } from '../services/reports.js';

export async function reportRoutes(app: FastifyInstance) {
  const { pool } = app.deps;

  app.get('/reports', async (req) => {
    const auth = requireAuth(req);
    return { reports: allowedReports(auth.grants).map((type) => ({ type, title: REPORT_TITLES[type] })) };
  });

  app.get('/reports/:type', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const auth = requireAuth(req);
    const { type } = parse(z.object({ type: z.enum(REPORT_TYPES as [ReportType, ...ReportType[]]) }), req.params);
    const qy = parse(z.object({
      classId: z.uuid().optional(), classSubjectId: z.uuid().optional(), taskId: z.uuid().optional(), enrollmentId: z.uuid().optional(),
      format: z.enum(['json', 'csv']).default('json'),
    }), req.query);
    if (!allowedReports(auth.grants).includes(type)) throw forbidden('You do not have access to this report');
    const report = await buildReport(pool, auth.grants, type, qy);
    if (qy.format === 'csv') {
      await audit(pool, actorOf(req, 'user'), { action: 'report.exported', entityType: 'report', entityId: type, summary: `Exported "${report.title}" as CSV (${report.rows.length} rows)`, after: qy });
      const name = `classflow-${type}-${report.generatedAt.toISOString().slice(0, 10)}.csv`;
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="${name}"`)
        .send(toCsv(report.rows, report.csvColumns));
    }
    return { type: report.type, title: report.title, generatedAt: report.generatedAt, columns: report.columns, rows: report.rows };
  });
}
