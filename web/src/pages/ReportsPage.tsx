import { Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { qs, useApi } from '../api';
import { useAuth } from '../auth';
import { Badge, ErrorState, Loading, PageHeader, Panel } from '../components/ui';
import { STATUS, fmtDateTime } from '../format';

const DESCRIPTIONS: Record<string, string> = {
  'missing-ppt': 'Students whose PPT has not been uploaded, distinguishing pending (before deadline), overdue (late window) and not submitted (cutoff passed).',
  'uncollected-assignments': 'Students whose assignment has not been physically collected by a CR, or was returned for correction.',
  'uncollected-records': 'Students whose observation record has not been collected, or needs correction.',
  'late-submissions': 'Work received after the effective deadline, with how late it was and the penalty that applies.',
  'topic-allocations': 'Topic and group allocated to each student.',
  'groups-not-uploaded': 'PPT groups that have not uploaded their presentation.',
  'marks-pending-review': 'Received work without a mark, and draft marks (including proposed zeros).',
  'marks-awaiting-finalization': 'Reviewed marks that still need finalization.',
  'completion-rates': 'Per task: how many students completed, are outstanding, or missed it.',
  'student-history': 'Every task for one student with status, timestamps and marks.',
  storage: 'Stored files by purpose and class.',
};

const DATE_COLS = new Set(['original_deadline', 'effective_deadline', 'final_cutoff', 'last_submitted_at', 'collected_at', 'submitted_at', 'reviewed_at']);

export function ReportsPage() {
  const { role } = useAuth();
  const [params, setParams] = useSearchParams();
  const reports = useApi<{ reports: { type: string; title: string }[] }>('/reports');
  const list = reports.data?.reports ?? [];
  const type = params.get('type') ?? list[0]?.type ?? '';
  const classId = params.get('classId') ?? '';
  const taskId = params.get('taskId') ?? '';
  const enrollmentId = params.get('enrollmentId') ?? '';
  const [search, setSearch] = useState('');
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };

  const classes = useApi<{ classes: any[] }>(`/classes${qs({ as: role ?? undefined })}`);
  const tasks = useApi<{ tasks: any[] }>(`/tasks${qs({ as: role ?? undefined, classId: classId || undefined })}`);
  const roster = useApi<{ students: any[] }>(type === 'student-history' && classId ? `/classes/${classId}/roster` : null);
  const filters = { classId: classId || undefined, taskId: taskId || undefined, enrollmentId: enrollmentId || undefined };
  const needsStudent = type === 'student-history' && !enrollmentId;
  const report = useApi<any>(type && !needsStudent ? `/reports/${type}${qs(filters)}` : null);
  const rows = useMemo(() => (report.data?.rows ?? []).filter((r: any) => !search || Object.values(r).join(' ').toLowerCase().includes(search.toLowerCase())), [report.data, search]);
  const taskTypes = type === 'missing-ppt' || type === 'topic-allocations' || type === 'groups-not-uploaded' ? ['ppt'] : type === 'uncollected-assignments' ? ['assignment'] : type === 'uncollected-records' ? ['record'] : null;

  if (reports.isLoading) return <Loading />;
  if (reports.error) return <ErrorState error={reports.error} />;
  if (!list.length) return <div className="empty"><h3>No reports available</h3><p>Reports are available to teachers, class teachers, CRs and administrators within their assigned scope.</p></div>;

  return (
    <>
      <PageHeader title="Reports" sub="Generated from current database records, restricted to your classes and subjects. CSV exports follow the same rules and are logged."
        actions={type && !needsStudent && <a className="btn" href={`/api/reports/${type}${qs({ ...filters, format: 'csv' })}`}><Download /> Export CSV</a>} />
      <Panel>
        <div className="toolbar">
          <select className="select" value={type} onChange={(e) => set({ type: e.target.value, taskId: '', enrollmentId: '' })} aria-label="Report">
            {list.map((r) => <option key={r.type} value={r.type}>{r.title}</option>)}
          </select>
          {type !== 'storage' && (
            <select className="select" value={classId} onChange={(e) => set({ classId: e.target.value, taskId: '', enrollmentId: '' })} aria-label="Class">
              <option value="">{type === 'student-history' ? 'Choose a class' : 'All my classes'}</option>
              {(classes.data?.classes ?? []).map((c) => <option key={c.id} value={c.id}>{c.department_code} {c.name} ({c.academic_year})</option>)}
            </select>
          )}
          {type === 'student-history' ? (
            <select className="select" value={enrollmentId} onChange={(e) => set({ enrollmentId: e.target.value })} aria-label="Student" disabled={!classId}>
              <option value="">Choose a student</option>
              {(roster.data?.students ?? []).map((s) => <option key={s.enrollment_id} value={s.enrollment_id}>{s.roll_number} — {s.full_name}</option>)}
            </select>
          ) : type !== 'storage' && (
            <select className="select" value={taskId} onChange={(e) => set({ taskId: e.target.value })} aria-label="Task">
              <option value="">All tasks</option>
              {(tasks.data?.tasks ?? []).filter((t) => t.status !== 'draft' && (!taskTypes || taskTypes.includes(t.type))).map((t) => <option key={t.id} value={t.id}>{t.subject_code} — {t.title}</option>)}
            </select>
          )}
          <input className="input grow" type="search" placeholder="Filter rows" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Filter rows" />
        </div>
        <div className="panel-body small muted" style={{ paddingBottom: 0 }}>{DESCRIPTIONS[type]}{report.data && <> Generated {fmtDateTime(report.data.generatedAt)} · {rows.length} row(s).</>}</div>
        {needsStudent ? <div className="empty"><p>Choose a class and a student to see their history.</p></div>
          : report.isLoading ? <Loading /> : report.error ? <ErrorState error={report.error} retry={report.refetch} />
          : !rows.length ? <div className="empty"><h3>No rows</h3><p>Nothing matches this report for your scope and filters.</p></div> : (
            <div className="table-wrap" style={{ maxHeight: 640, marginTop: 12 }}><table className="table">
              <thead><tr>{report.data.columns.map((c: any) => <th key={c.key}>{c.label}</th>)}</tr></thead>
              <tbody>{rows.slice(0, 1000).map((r: any, i: number) => (
                <tr key={i}>{report.data.columns.map((c: any) => {
                  const v = r[c.key];
                  if ((c.key === 'status' || c.key === 'mark_status') && v && STATUS[v]) return <td key={c.key}><Badge status={v} /></td>;
                  if (DATE_COLS.has(c.key)) return <td key={c.key} className="nowrap small">{v ? fmtDateTime(v) : '—'}</td>;
                  if (c.key === 'bytes') return <td key={c.key} className="num">{(Number(v) / 1024 / 1024).toFixed(1)} MB</td>;
                  return <td key={c.key} className={typeof v === 'number' ? 'num' : undefined}>{v === '' || v === null || v === undefined ? '—' : String(v)}</td>;
                })}</tr>
              ))}</tbody>
            </table></div>
          )}
        {rows.length > 1000 && <div className="pager"><span>Showing the first 1000 rows. Export CSV for the full report.</span></div>}
      </Panel>
    </>
  );
}
