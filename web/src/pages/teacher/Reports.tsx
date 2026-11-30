import { Download } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { qs, useApi } from '../../api';
import { WORK, className, fmtShort } from '../../format';
import { Empty, ErrorState, Field, Loading, PageHead, Pill, Section } from '../../ui';

const DATES = new Set(['original_deadline', 'effective_deadline', 'final_cutoff', 'last_submitted_at', 'collected_at', 'submitted_at', 'reviewed_at']);

export function Reports() {
  const [params, setParams] = useSearchParams();
  const list = useApi<{ reports: { type: string; title: string }[] }>('/reports');
  const reports = list.data?.reports ?? [];
  const type = params.get('type') ?? reports[0]?.type ?? '';
  const classId = params.get('classId') ?? '';
  const taskId = params.get('taskId') ?? '';
  const enrollmentId = params.get('enrollmentId') ?? '';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const classes = useApi<{ classes: any[] }>('/classes');
  const tasks = useApi<{ tasks: any[] }>(`/tasks${qs({ classId: classId || undefined })}`);
  const needsStudent = type === 'student-history';
  const roster = useApi<{ students: any[] }>(needsStudent && classId ? `/classes/${classId}/roster` : null);
  const filters = { classId: classId || undefined, taskId: taskId || undefined, enrollmentId: enrollmentId || undefined };
  const report = useApi<any>(type && !(needsStudent && !enrollmentId) ? `/reports/${type}${qs(filters)}` : null);

  if (list.isLoading) return <main className="page"><Loading /></main>;
  if (list.error) return <main className="page"><ErrorState error={list.error} /></main>;
  const rows: any[] = report.data?.rows ?? [];

  return (
    <main className="page wide">
      <PageHead title="Reports" actions={report.data && rows.length > 0 && <a className="btn" href={`/api/reports/${type}${qs({ ...filters, format: 'csv' })}`}><Download /> Download CSV</a>} />
      <Section body>
        <div className="grid-3">
          <Field label="Report">{(id) => (
            <select id={id} className="select" value={type} onChange={(e) => set({ type: e.target.value, taskId: '', enrollmentId: '' })}>
              {reports.map((r) => <option key={r.type} value={r.type}>{r.title}</option>)}
            </select>
          )}</Field>
          {type !== 'storage' && <Field label="Class">{(id) => (
            <select id={id} className="select" value={classId} onChange={(e) => set({ classId: e.target.value, taskId: '', enrollmentId: '' })}>
              <option value="">{needsStudent ? 'Choose a class' : 'All my classes'}</option>
              {(classes.data?.classes ?? []).map((c) => <option key={c.id} value={c.id}>{className(c.department_code, c.name)}</option>)}
            </select>
          )}</Field>}
          {needsStudent ? <Field label="Student">{(id) => (
            <select id={id} className="select" value={enrollmentId} disabled={!classId} onChange={(e) => set({ enrollmentId: e.target.value })}>
              <option value="">Choose a student</option>
              {(roster.data?.students ?? []).map((s) => <option key={s.enrollment_id} value={s.enrollment_id}>{s.full_name} · {s.roll_number}</option>)}
            </select>
          )}</Field> : type !== 'storage' && <Field label="Task">{(id) => (
            <select id={id} className="select" value={taskId} onChange={(e) => set({ taskId: e.target.value })}>
              <option value="">All tasks</option>
              {(tasks.data?.tasks ?? []).filter((t) => t.status !== 'draft').map((t) => <option key={t.id} value={t.id}>{t.subject_code} · {t.title}</option>)}
            </select>
          )}</Field>}
        </div>
      </Section>

      <Section title={report.data?.title} count={report.data ? rows.length : undefined}>
        {needsStudent && !enrollmentId ? <Empty title="Choose a class and a student" />
          : report.isLoading ? <Loading /> : report.error ? <ErrorState error={report.error} retry={report.refetch} />
            : !rows.length ? <Empty title="Nothing to report" /> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr>{report.data.columns.map((c: any) => <th key={c.key}>{c.label}</th>)}</tr></thead>
                  <tbody>{rows.slice(0, 500).map((r, i) => (
                    <tr key={i}>{report.data.columns.map((c: any) => {
                      const v = r[c.key];
                      if (c.key === 'status' && WORK[v]) return <td key={c.key}><Pill tone={WORK[v].tone}>{WORK[v].label}</Pill></td>;
                      if (DATES.has(c.key)) return <td key={c.key} className="nowrap">{v ? fmtShort(v) : '—'}</td>;
                      if (c.key === 'bytes') return <td key={c.key} className="num">{(Number(v) / 1048576).toFixed(1)} MB</td>;
                      return <td key={c.key} className={typeof v === 'number' ? 'num' : undefined}>{v === '' || v == null ? '—' : String(v)}</td>;
                    })}</tr>
                  ))}</tbody>
                </table>
                {rows.length > 500 && <p className="small muted" style={{ padding: 12 }}>Showing 500 of {rows.length}. Download the CSV for everything.</p>}
              </div>
            )}
      </Section>
    </main>
  );
}
