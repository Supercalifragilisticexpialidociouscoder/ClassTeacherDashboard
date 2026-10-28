import { Download, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { downloadUrl, qs, useApi } from '../api';
import { useAuth } from '../auth';
import { Badge, ErrorState, Loading, PageHeader, Panel, Progress } from '../components/ui';
import { TYPE_LABEL, fmtDateTime, fmtRelative } from '../format';

export interface TaskSummary {
  id: string; type: 'ppt' | 'assignment' | 'record'; title: string; status: string; published_at: string | null;
  original_deadline: string; effective_deadline: string; final_cutoff: string; max_marks: number;
  class_id: string; class_subject_id: string; subject_code: string; subject_name: string; class_name: string; department_code: string;
  ppt_mode: string | null; selection_mode: string | null; student_count: number; groups_total: number; groups_submitted?: number;
  collected?: number; verified?: number; corrections?: number; marks_draft?: number; marks_reviewed?: number; marks_finalized?: number;
  allocation_published: boolean; paper_file_id: string | null; perms: any;
  my: null | { status: string; topic: { title: string } | null; group: { label: string } | null; mark: { finalScore: number } | null; collection: any; submission: any };
}

const extended = (t: TaskSummary) => new Date(t.effective_deadline).getTime() !== new Date(t.original_deadline).getTime();

export function Deadline({ t }: { t: Pick<TaskSummary, 'original_deadline' | 'effective_deadline' | 'final_cutoff'> }) {
  const ext = new Date(t.effective_deadline).getTime() !== new Date(t.original_deadline).getTime();
  return (
    <div>
      <div className="nowrap">{fmtDateTime(t.effective_deadline)}</div>
      <div className="sub nowrap">{ext ? <>Extended from {fmtDateTime(t.original_deadline)}</> : fmtRelative(t.effective_deadline)}</div>
    </div>
  );
}

export function progressOf(t: TaskSummary) {
  if (t.type === 'ppt') return t.allocation_published ? { done: t.groups_submitted ?? 0, total: t.groups_total, unit: t.ppt_mode === 'group' ? 'groups' : 'students' } : null;
  return { done: t.collected ?? 0, total: t.student_count, unit: 'collected' };
}

export function TaskListPage() {
  const { role } = useAuth();
  const [params, setParams] = useSearchParams();
  const type = params.get('type') ?? '';
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const q = useApi<{ tasks: TaskSummary[]; now: string }>(`/tasks${qs({ as: role ?? undefined, type: type || undefined, status: status || undefined })}`);
  const tasks = useMemo(() => (q.data?.tasks ?? []).filter((t) => !search || `${t.title} ${t.subject_code} ${t.subject_name}`.toLowerCase().includes(search.toLowerCase())), [q.data, search]);
  const student = role === 'student';
  const cr = role === 'cr';
  const showTopic = !type || type === 'ppt';

  const title = student
    ? type === 'ppt' ? 'My PPT presentations' : type === 'assignment' ? 'Assignment question papers' : type === 'record' ? 'Observation records' : 'My work'
    : cr
      ? type === 'assignment' ? 'Assignment collection register' : type === 'record' ? 'Record collection & verification' : type === 'ppt' ? 'PPT group status' : 'Tasks'
      : 'Tasks';
  const sub = student
    ? type === 'ppt' ? 'Your assigned topics, groups and upload status.' : type ? 'Download question papers and track physical collection by your CR.' : undefined
    : cr ? 'Choose a task to open its register. Only classes and subjects assigned to you are listed.' : 'Tasks within your assigned subjects and classes.';

  return (
    <>
      <PageHeader title={title} sub={sub} actions={role === 'subject_teacher' && <Link to="/tasks/new" className="btn primary"><Plus /> New task</Link>} />
      <Panel>
        <div className="toolbar">
          <div className="segmented" role="group" aria-label="Task type">
            {[['', 'All'], ['ppt', 'PPT'], ['assignment', 'Assignments'], ['record', 'Records']].map(([v, l]) => (
              <button key={v} aria-pressed={type === v} onClick={() => setParams(v ? { type: v } : {})}>{l}</button>
            ))}
          </div>
          {!student && (
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
              <option value="">Any status</option>
              {!cr && <option value="draft">Draft</option>}
              <option value="published">Open</option>
              <option value="closed">Closed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          )}
          <input className="input grow" type="search" placeholder="Search title or subject" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search tasks" />
        </div>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : tasks.length === 0 ? (
          <div className="empty">
            <h3>No tasks{type ? ` of this type` : ''}</h3>
            <p>{student ? 'When a teacher publishes work for your class it will appear here.' : role === 'subject_teacher' ? 'Create a PPT, assignment or record task for one of your subjects.' : 'Nothing in your scope yet.'}</p>
            {role === 'subject_teacher' && <Link to="/tasks/new" className="btn primary">New task</Link>}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Task</th>
                  <th className="hide-sm">Subject</th>
                  {!student && <th className="hide-sm">Class</th>}
                  <th>Deadline</th>
                  {student ? <>{showTopic && <th>Topic / group</th>}<th>My status</th><th className="tight">Paper</th></> : <><th>Status</th><th>Progress</th>{!cr && <th className="hide-sm">Marks finalized</th>}</>}
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => {
                  const p = progressOf(t);
                  return (
                    <tr key={t.id}>
                      <td>
                        <Link to={`/tasks/${t.id}${cr ? (t.type === 'ppt' ? '/submissions' : '/collection') : ''}`}>{t.title}</Link>
                        <div className="sub">{TYPE_LABEL[t.type]}{t.ppt_mode ? ` · ${t.ppt_mode}` : ''}{t.selection_mode && t.selection_mode !== 'auto' ? ' · topic choice' : ''}</div>
                      </td>
                      <td className="hide-sm"><span className="nowrap">{t.subject_code}</span><div className="sub">{t.subject_name}</div></td>
                      {!student && <td className="hide-sm nowrap">{t.department_code} {t.class_name}</td>}
                      <td><Deadline t={t} />{extended(t) && <Badge tone="info" label="Extended" />}</td>
                      {student ? (
                        <>
                          {showTopic && <td>{t.my?.topic?.title ?? (t.type === 'ppt' ? <span className="faint">{t.my?.group ? 'Choose a topic' : 'Not yet allocated'}</span> : <span className="faint">—</span>)}
                            {t.my?.group && t.ppt_mode === 'group' && <div className="sub">Group {t.my.group.label}</div>}</td>}
                          <td>{t.status === 'cancelled' ? <Badge status="cancelled" /> : t.my ? <Badge status={t.my.status} /> : <span className="faint">—</span>}
                            {t.my?.mark && <div className="sub">Marks: {t.my.mark.finalScore}/{t.max_marks}</div>}</td>
                          <td className="tight">{t.paper_file_id ? <a className="btn sm" href={downloadUrl(t.paper_file_id)}><Download /> PDF</a> : <span className="faint">—</span>}</td>
                        </>
                      ) : (
                        <>
                          <td><Badge status={t.status} /></td>
                          <td>{p ? <><Progress value={p.done} total={p.total} /><div className="sub">{p.unit}{t.corrections ? ` · ${t.corrections} need correction` : ''}</div></> : <span className="faint small">{t.type === 'ppt' ? 'Allocation not published' : '—'}</span>}</td>
                          {!cr && <td className="hide-sm">{t.marks_finalized !== undefined ? <span className="small">{t.marks_finalized} / {t.student_count}{t.marks_reviewed ? <span className="faint"> · {t.marks_reviewed} reviewed</span> : null}</span> : '—'}</td>}
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
