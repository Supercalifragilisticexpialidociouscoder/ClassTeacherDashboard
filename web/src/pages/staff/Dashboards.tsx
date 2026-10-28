import { Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { useAuth } from '../../auth';
import { Badge, ErrorState, Loading, PageHeader, Panel, Progress } from '../../components/ui';
import { TYPE_LABEL, fmtDateTime, fmtRelative } from '../../format';
import { Deadline, type TaskSummary, progressOf } from '../TaskListPage';

const open = (t: TaskSummary) => t.status === 'published';

export function TeacherDashboard() {
  const { me } = useAuth();
  const q = useApi<{ tasks: TaskSummary[]; now: string }>('/tasks?as=subject_teacher');
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const now = new Date(q.data!.now).getTime();
  const tasks = q.data!.tasks;
  const teaching = me?.scopes.teaching ?? [];
  const drafts = tasks.filter((t) => t.status === 'draft');
  const upcoming = tasks.filter((t) => open(t) && new Date(t.effective_deadline).getTime() >= now).sort((a, b) => +new Date(a.effective_deadline) - +new Date(b.effective_deadline));
  const pendingAllocation = tasks.filter((t) => t.type === 'ppt' && open(t) && !t.allocation_published);
  const toGrade = tasks.filter((t) => (t.marks_draft ?? 0) > 0 || (t.marks_reviewed ?? 0) > 0);
  const reviewQueue = tasks.filter((t) => open(t) || t.status === 'closed').map((t) => {
    const received = t.type === 'ppt' ? (t.groups_submitted ?? 0) : (t.type === 'record' ? (t.verified ?? 0) : (t.collected ?? 0));
    return { t, received };
  }).filter((x) => x.received > 0 && (x.t.marks_finalized ?? 0) < x.t.student_count);

  return (
    <>
      <PageHeader title="Faculty dashboard" sub={`${teaching.length} subject assignment${teaching.length === 1 ? '' : 's'}`} actions={<Link className="btn primary" to="/tasks/new"><Plus /> New task</Link>} />
      <div className="stack">
        <div className="figures">
          <div className="figure"><div className="label">Open tasks</div><div className="value">{tasks.filter(open).length}</div></div>
          <div className="figure"><div className="label">Drafts</div><div className="value">{drafts.length}</div></div>
          <div className="figure"><div className="label">Allocation not published</div><div className={`value ${pendingAllocation.length ? 'warning-text' : ''}`}>{pendingAllocation.length}</div></div>
          <div className="figure"><div className="label">Draft marks</div><div className="value">{tasks.reduce((n, t) => n + (t.marks_draft ?? 0), 0)}</div></div>
          <div className="figure"><div className="label">Awaiting finalization</div><div className="value">{tasks.reduce((n, t) => n + (t.marks_reviewed ?? 0), 0)}</div></div>
        </div>
        <Panel title="My subjects">
          {!teaching.length ? <div className="empty"><p>No subject assignments yet. Ask your class teacher or the administrator.</p></div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Subject</th><th>Class</th><th className="num">Open</th><th className="num">Drafts</th><th>Finalize marks</th><th className="tight" /></tr></thead>
              <tbody>{teaching.map((s) => {
                const mine = tasks.filter((t) => t.class_subject_id === s.classSubjectId);
                return (
                  <tr key={s.classSubjectId}>
                    <td>{s.subjectCode}<div className="sub">{s.subjectName}</div></td><td>{s.classLabel}</td>
                    <td className="num">{mine.filter(open).length}</td><td className="num">{mine.filter((t) => t.status === 'draft').length}</td>
                    <td>{s.canFinalize ? <Badge tone="success" label="Permitted" /> : <Badge tone="neutral" label="Class teacher finalizes" />}</td>
                    <td className="tight"><Link className="btn sm" to={`/tasks/new?classSubjectId=${s.classSubjectId}`}>New task</Link></td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          )}
        </Panel>
        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <Panel title="Upcoming deadlines">
            {!upcoming.length ? <div className="empty"><p>No open deadlines.</p></div> : (
              <div className="table-wrap"><table className="table"><tbody>
                {upcoming.slice(0, 8).map((t) => {
                  const p = progressOf(t);
                  return (
                    <tr key={t.id}>
                      <td><Link to={`/tasks/${t.id}`}>{t.title}</Link><div className="sub">{t.subject_code} · {t.department_code} {t.class_name}</div></td>
                      <td><Deadline t={t} /></td>
                      <td>{p ? <Progress value={p.done} total={p.total} /> : <span className="small warning-text">Allocate</span>}</td>
                    </tr>
                  );
                })}
              </tbody></table></div>
            )}
          </Panel>
          <Panel title="Needs your attention">
            {!(pendingAllocation.length || drafts.length || toGrade.length || reviewQueue.length) ? <div className="empty"><p>Nothing waiting.</p></div> : (
              <div className="table-wrap"><table className="table"><tbody>
                {pendingAllocation.map((t) => <tr key={`a${t.id}`}><td><Link to={`/tasks/${t.id}/allocation`}>{t.title}</Link><div className="sub">PPT topic allocation not published</div></td><td className="tight"><Badge tone="warning" label="Allocate" /></td></tr>)}
                {reviewQueue.map(({ t, received }) => <tr key={`r${t.id}`}><td><Link to={`/tasks/${t.id}/marks`}>{t.title}</Link><div className="sub">{received} {t.type === 'ppt' ? (t.ppt_mode === 'group' ? 'group uploads' : 'uploads') : t.type === 'record' ? 'records checked' : 'collected'} · {t.marks_finalized ?? 0} of {t.student_count} marks finalized</div></td><td className="tight"><Badge tone="info" label="Review" /></td></tr>)}
                {toGrade.filter((t) => (t.marks_reviewed ?? 0) > 0).map((t) => <tr key={`f${t.id}`}><td><Link to={`/tasks/${t.id}/marks`}>{t.title}</Link><div className="sub">{t.marks_reviewed} reviewed mark(s) awaiting finalization</div></td><td className="tight"><Badge tone="info" label="Finalize" /></td></tr>)}
                {drafts.map((t) => <tr key={`d${t.id}`}><td><Link to={`/tasks/${t.id}`}>{t.title}</Link><div className="sub">Draft — not visible to students</div></td><td className="tight"><Badge status="draft" /></td></tr>)}
              </tbody></table></div>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}

export function CrDashboard() {
  const { me } = useAuth();
  const q = useApi<{ tasks: TaskSummary[]; now: string }>('/tasks?as=cr');
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const tasks = q.data!.tasks.filter((t) => t.status === 'published' || t.status === 'closed');
  const physical = tasks.filter((t) => t.type !== 'ppt');
  const ppt = tasks.filter((t) => t.type === 'ppt');
  const scopes = me?.scopes.cr ?? [];
  const uncollected = physical.filter((t) => t.status === 'published').reduce((n, t) => n + (t.student_count - (t.collected ?? 0)), 0);
  const toCheck = physical.filter((t) => t.type === 'record').reduce((n, t) => n + ((t.collected ?? 0) - (t.verified ?? 0) - (t.corrections ?? 0)), 0);

  return (
    <>
      <PageHeader title="Class representative" sub={scopes.map((s) => `${s.classLabel} · ${s.subjectCode ?? 'all subjects'}${s.canUploadOnBehalf ? ' (may upload on behalf)' : ''}`).join('; ')} />
      <div className="stack">
        <div className="figures">
          <div className="figure"><div className="label">Open registers</div><div className="value">{physical.filter((t) => t.status === 'published').length}</div></div>
          <div className="figure"><div className="label">Still to collect</div><div className="value">{uncollected}</div><div className="hint">across open tasks</div></div>
          <div className="figure"><div className="label">Records to check</div><div className={`value ${toCheck ? 'warning-text' : ''}`}>{toCheck}</div></div>
          <div className="figure"><div className="label">Corrections pending</div><div className="value">{physical.reduce((n, t) => n + (t.corrections ?? 0), 0)}</div></div>
        </div>
        <Panel title="Collection registers" sub="Record each hand-in as it happens: the server stores your name and the exact time.">
          {!physical.length ? <div className="empty"><p>No assignments or records in your scope.</p></div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Task</th><th>Deadline</th><th>Collected</th>{physical.some((t) => t.type === 'record') && <th>Checked</th>}<th>Status</th></tr></thead>
              <tbody>{physical.map((t) => (
                <tr key={t.id}>
                  <td style={{ minWidth: 200 }}><Link to={`/tasks/${t.id}/collection`}>{t.title}</Link><div className="sub">{t.subject_code} · {TYPE_LABEL[t.type]} · {t.department_code} {t.class_name}</div></td>
                  <td><Deadline t={t} /></td>
                  <td><Progress value={t.collected ?? 0} total={t.student_count} /></td>
                  {physical.some((x) => x.type === 'record') && <td>{t.type === 'record' ? <Progress value={t.verified ?? 0} total={t.student_count} /> : <span className="faint">—</span>}</td>}
                  <td><Badge status={t.status} />{(t.corrections ?? 0) > 0 && <div className="sub">{t.corrections} need correction</div>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>
        <Panel title="PPT group status" actions={<Link className="btn sm ghost" to="/reports">Missing submissions report</Link>}>
          {!ppt.length ? <div className="empty"><p>No PPT tasks in your scope.</p></div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Task</th><th>Deadline</th><th>Uploaded</th></tr></thead>
              <tbody>{ppt.map((t) => {
                const p = progressOf(t);
                return (
                  <tr key={t.id}>
                    <td><Link to={`/tasks/${t.id}/submissions`}>{t.title}</Link><div className="sub">{t.subject_code} · {t.ppt_mode}</div></td>
                    <td><Deadline t={t} /><div className="sub">{fmtRelative(t.effective_deadline)}</div></td>
                    <td>{p ? <Progress value={p.done} total={p.total} /> : <span className="faint small">Allocation not published</span>}</td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          )}
        </Panel>
        <p className="small faint">Last refreshed {fmtDateTime(q.data!.now)}.</p>
      </div>
    </>
  );
}
