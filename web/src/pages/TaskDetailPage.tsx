import { Bell, Download, Pencil, Send, Trash2, Upload, XCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, downloadUrl, uploadFile, useAction, useApi } from '../api';
import { useAuth } from '../auth';
import { Badge, Button, ConfirmDialog, ErrorList, ErrorState, Field, Loading, PageHeader, Panel, useToast } from '../components/ui';
import { TYPE_LABEL, fmtBytes, fmtDateTime, fmtRelative, fromInputValue, toInputValue } from '../format';
import { AllocationTab } from './task/AllocationTab';
import { CollectionTab } from './task/CollectionTab';
import { MarksTab } from './task/MarksTab';
import { MyWork } from './task/MyWork';
import { SubmissionsTab } from './task/SubmissionsTab';

export interface TaskDetail {
  now: string;
  task: any;
  perms: {
    view: boolean; viewRoster: boolean; manage: boolean; grade: boolean; review: boolean; finalize: boolean; collect: boolean;
    correctCollection: boolean; submitOnBehalf: boolean; viewSubmissionFiles: boolean; viewMarks: boolean; studentEnrollmentId: string | null;
  };
  files: { id: string; kind: string; title: string; added_at: string; file_id: string; safe_name: string; size_bytes: number; detected_type: string }[];
  deadlineChanges: any[];
  topics: { id: string; title: string; description: string; capacity: number | null; selectable: boolean; assigned_count: number }[];
  allocationPublished: boolean;
  my: any;
}

const LATE_POLICY: Record<string, (t: any) => string> = {
  no_penalty: () => 'Late work accepted until the final cutoff without penalty.',
  flat_percent: (t) => `Late work accepted until the final cutoff with a flat ${t.late_penalty_percent}% penalty.`,
  percent_per_day: (t) => `Late work accepted until the final cutoff with ${t.late_penalty_percent}% per day late (capped at ${t.late_penalty_cap_percent}%).`,
};

export function phaseOf(task: any, now: string) {
  const n = new Date(now).getTime();
  if (n <= new Date(task.effective_deadline).getTime()) return 'open';
  if (n <= new Date(task.final_cutoff).getTime()) return 'late_window';
  return 'closed';
}

export function TaskDetailPage() {
  const { id = '', tab = 'overview' } = useParams();
  const { role } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const q = useApi<TaskDetail>(`/tasks/${id}`);
  const [confirm, setConfirm] = useState<null | 'publish' | 'cancel' | 'remind'>(null);
  const publish = useAction(() => api.post(`/tasks/${id}/publish`), [`/tasks`]);
  const cancel = useAction((reason: string) => api.post(`/tasks/${id}/cancel`, { reason }), [`/tasks`]);
  const remind = useAction((message: string) => api.post(`/tasks/${id}/reminders`, { message }), [`/tasks/${id}`]);

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.refetch} />;
  const { task, perms } = q.data;
  const physical = task.type !== 'ppt';
  const studentView = role === 'student' && perms.studentEnrollmentId;

  const tabs = [
    { key: 'overview', label: studentView ? 'Overview & my work' : 'Overview', show: true },
    { key: 'allocation', label: 'Topics & allocation', show: task.type === 'ppt' && perms.viewRoster && !studentView },
    { key: 'submissions', label: 'Submissions', show: task.type === 'ppt' && perms.viewRoster && !studentView },
    { key: 'collection', label: task.type === 'record' ? 'Collection & verification' : 'Collection register', show: physical && perms.viewRoster && !studentView },
    { key: 'marks', label: 'Marks', show: perms.viewMarks && !studentView },
    { key: 'deadlines', label: 'Deadlines', show: (perms.manage || perms.review) && !studentView },
    { key: 'activity', label: 'Activity', show: (perms.manage || perms.review) && !studentView },
  ].filter((t) => t.show);
  const active = tabs.some((t) => t.key === tab) ? tab : 'overview';
  const canRemind = task.status === 'published' && (perms.manage || (perms.viewRoster && role === 'cr'));

  return (
    <>
      <PageHeader
        crumbs={<><Link to={`/tasks?type=${task.type}`}>{TYPE_LABEL[task.type]}s</Link> / {task.subject_code}</>}
        title={task.title}
        sub={<span className="row" style={{ gap: 8 }}>
          <Badge status={task.status} />
          <span>{task.subject_code} {task.subject_name} · {task.department_code} {task.class_name} ({task.academic_year})</span>
          {task.ppt_mode && <span className="faint">· {task.ppt_mode === 'group' ? `Groups of ${task.group_min_size}–${task.group_max_size}` : 'Individual'} · {task.selection_mode === 'auto' ? 'automatic topics' : task.selection_mode === 'hybrid' ? 'hybrid topic choice' : 'student topic choice'}</span>}
        </span>}
        actions={<>
          {canRemind && <button className="btn" onClick={() => setConfirm('remind')}><Bell /> Send reminders</button>}
          {perms.manage && task.status !== 'cancelled' && <Link className="btn" to={`/tasks/${id}/edit`}><Pencil /> Edit</Link>}
          {perms.manage && task.status === 'draft' && <button className="btn primary" onClick={() => setConfirm('publish')}><Send /> Publish</button>}
          {perms.manage && task.status !== 'cancelled' && task.status !== 'closed' && <button className="btn danger" onClick={() => setConfirm('cancel')}><XCircle /> Cancel task</button>}
        </>}
      />
      {task.status === 'cancelled' && <div className="notice danger" style={{ marginBottom: 16 }}>This task was cancelled. Reason: {task.cancel_reason}</div>}
      {publish.error && <div style={{ marginBottom: 16 }}><ErrorList error={publish.error} /></div>}

      {tabs.length > 1 && (
        <nav className="tabs" aria-label="Task sections">
          {tabs.map((t) => <Link key={t.key} to={t.key === 'overview' ? `/tasks/${id}` : `/tasks/${id}/${t.key}`} className={active === t.key ? 'active' : ''} aria-current={active === t.key ? 'page' : undefined}>{t.label}</Link>)}
        </nav>
      )}

      {active === 'overview' && <Overview detail={q.data} />}
      {active === 'allocation' && <AllocationTab detail={q.data} />}
      {active === 'submissions' && <SubmissionsTab detail={q.data} />}
      {active === 'collection' && <CollectionTab detail={q.data} />}
      {active === 'marks' && <MarksTab detail={q.data} />}
      {active === 'deadlines' && <DeadlinesTab detail={q.data} />}
      {active === 'activity' && <ActivityTab taskId={id} />}

      <ConfirmDialog open={confirm === 'publish'} onClose={() => setConfirm(null)} title="Publish task" confirmLabel="Publish" busy={publish.isPending}
        body="Students and CRs of this class will see the task and be notified. Deadlines and the late policy are locked after publication; later changes use the audited extension workflow."
        onConfirm={() => publish.mutate(undefined, { onSuccess: () => { setConfirm(null); toast.success('Task published'); }, onError: () => setConfirm(null) })} />
      <ConfirmDialog open={confirm === 'cancel'} onClose={() => setConfirm(null)} title="Cancel task" confirmLabel="Cancel task" danger reason busy={cancel.isPending}
        body="Cancelling hides no data: submissions, collections and marks are kept. Students are notified."
        onConfirm={(reason) => cancel.mutate(reason, { onSuccess: () => { setConfirm(null); toast.success('Task cancelled'); navigate(`/tasks/${id}`); }, onError: (e) => toast.error(e) })} />
      <RemindDialog open={confirm === 'remind'} onClose={() => setConfirm(null)} busy={remind.isPending}
        onSend={(m) => remind.mutate(m, { onSuccess: (r: any) => { setConfirm(null); toast.success(`Sent ${r.sent} reminder(s)${r.alreadyRemindedToday ? `; ${r.alreadyRemindedToday} already reminded today` : ''}`); }, onError: (e) => toast.error(e) })} />
    </>
  );
}

function RemindDialog({ open, onClose, onSend, busy }: { open: boolean; onClose: () => void; onSend: (m: string) => void; busy: boolean }) {
  const [msg, setMsg] = useState('');
  return (
    <ConfirmDialog open={open} onClose={onClose} title="Send reminders" confirmLabel="Send" busy={busy} onConfirm={() => onSend(msg)}
      body="Every student whose work is still outstanding receives an in-app reminder. Each student is reminded at most once per day for this task.">
      <Field label="Message (optional)">{(id) => <textarea id={id} className="textarea" value={msg} onChange={(e) => setMsg(e.target.value)} maxLength={500} />}</Field>
    </ConfirmDialog>
  );
}

function Overview({ detail }: { detail: TaskDetail }) {
  const { task, perms, now } = detail;
  const phase = phaseOf(task, now);
  return (
    <div className="grid split">
      <div className="stack">
        {perms.studentEnrollmentId && <MyWork detail={detail} />}
        <Panel title="Details" pad>
          <div className="stack" style={{ gap: 14 }}>
            {task.description && <p style={{ whiteSpace: 'pre-wrap' }}>{task.description}</p>}
            {task.instructions && <div><h3 style={{ marginBottom: 4 }}>Submission instructions</h3><p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{task.instructions}</p></div>}
            {task.grading_criteria && <div><h3 style={{ marginBottom: 4 }}>Grading criteria</h3><p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{task.grading_criteria}</p></div>}
            <dl className="meta">
              <dt>Maximum marks</dt><dd>{task.max_marks}</dd>
              <dt>Submission</dt><dd>{task.type === 'ppt' ? `Digital upload (${task.allowed_file_types.join(', ').toUpperCase()}, up to ${task.max_file_size_mb} MB, ${task.max_resubmissions} resubmission${task.max_resubmissions === 1 ? '' : 's'})` : 'Physical — hand in to your class representative'}</dd>
              <dt>Late policy</dt><dd>{LATE_POLICY[task.late_policy]?.(task)}</dd>
              <dt>Missing work</dt><dd>{task.missing_policy === 'propose_zero' ? 'A zero mark is proposed after the final cutoff, pending teacher review.' : 'No automatic mark.'}</dd>
            </dl>
          </div>
        </Panel>
        <FilesPanel detail={detail} />
      </div>
      <div className="stack">
        <Panel title="Deadlines" pad>
          <dl className="meta">
            <dt>Published</dt><dd>{task.published_at ? fmtDateTime(task.published_at) : task.publish_at ? `Scheduled ${fmtDateTime(task.publish_at)}` : 'Not yet'}</dd>
            <dt>Original deadline</dt><dd>{fmtDateTime(task.original_deadline)}</dd>
            <dt>Effective deadline</dt><dd><strong>{fmtDateTime(task.effective_deadline)}</strong><div className="small faint">{fmtRelative(task.effective_deadline, new Date(now).getTime())}</div></dd>
            <dt>Final cutoff</dt><dd>{fmtDateTime(task.final_cutoff)}</dd>
            {task.selection_closes_at && <><dt>Topic choice closes</dt><dd>{fmtDateTime(task.selection_closes_at)}</dd></>}
            <dt>Now</dt><dd>{phase === 'open' ? <Badge tone="info" label="Open" /> : phase === 'late_window' ? <Badge tone="warning" label="Late window" /> : <Badge tone="neutral" label="Closed for new work" />}</dd>
          </dl>
          <p className="small faint" style={{ marginTop: 10 }}>Times are in the academic timezone. Work at or before the deadline is on time; after the final cutoff nothing is accepted. The server clock decides.</p>
          {detail.deadlineChanges.length > 0 && (
            <>
              <h3 style={{ margin: '14px 0 6px' }}>Extension history</h3>
              <ul className="timeline">
                {detail.deadlineChanges.map((d) => (
                  <li key={d.id}>
                    <div>{fmtDateTime(d.prev_effective_deadline)} → <strong>{fmtDateTime(d.new_effective_deadline)}</strong></div>
                    <div className="small muted">{d.reason}</div>
                    <div className="when">{d.changed_by_name} · {fmtDateTime(d.changed_at)}</div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>
        {task.type === 'ppt' && detail.topics.length > 0 && !perms.manage && !(perms.studentEnrollmentId && task.selection_mode !== 'auto') && (
          <Panel title={`Topics (${detail.topics.length})`}>
            <div className="table-wrap" style={{ maxHeight: 340 }}>
              <table className="table"><tbody>
                {detail.topics.map((t) => <tr key={t.id}><td>{t.title}</td><td className="num small faint">{t.assigned_count}{t.capacity ? ` / ${t.capacity}` : ''}</td></tr>)}
              </tbody></table>
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}

function FilesPanel({ detail }: { detail: TaskDetail }) {
  const { task, perms, files } = detail;
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<'question_paper' | 'instructions' | 'reference'>(task.type === 'ppt' ? 'reference' : 'question_paper');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const remove = useAction((tfId: string) => api.del(`/tasks/${task.id}/files/${tfId}`), [`/tasks/${task.id}`]);
  const refetch = useApi(`/tasks/${task.id}`).refetch;

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    setProgress(0);
    try {
      await uploadFile(`/tasks/${task.id}/files?kind=${kind}`, f, setProgress);
      toast.success(`${f.name} uploaded`);
      await refetch();
    } catch (err) {
      setError(err);
    } finally {
      setProgress(null);
      if (input.current) input.current.value = '';
    }
  };

  const label: Record<string, string> = { question_paper: 'Question paper', instructions: 'Instructions', reference: 'Reference' };
  return (
    <Panel title="Question papers & files" sub={!perms.manage ? 'Downloads are logged; downloading is not a submission.' : undefined}>
      {files.length === 0 ? <div className="empty"><p>{perms.manage ? (task.type === 'ppt' ? 'Optional: attach reference material.' : 'Upload the question paper or instruction PDF before publishing.') : 'No files attached.'}</p></div> : (
        <div className="table-wrap"><table className="table"><tbody>
          {files.map((f) => (
            <tr key={f.id}>
              <td><Badge tone="neutral" label={label[f.kind]} /></td>
              <td style={{ overflowWrap: 'anywhere' }}>{f.title || f.safe_name}<div className="sub">{f.safe_name} · {fmtBytes(f.size_bytes)} · added {fmtDateTime(f.added_at)}</div></td>
              <td className="tight">
                <div className="row nowrap">
                  <a className="btn sm" href={downloadUrl(f.file_id)}><Download /> Download</a>
                  {perms.manage && <button className="btn sm ghost" aria-label={`Remove ${f.safe_name}`} onClick={() => setRemoving(f.id)}><Trash2 /></button>}
                </div>
              </td>
            </tr>
          ))}
        </tbody></table></div>
      )}
      {perms.manage && task.status !== 'cancelled' && (
        <div className="panel-body" style={{ borderTop: '1px solid var(--border)' }}>
          {error ? <div style={{ marginBottom: 10 }}><ErrorList error={error} /></div> : null}
          <div className="row">
            <select className="select" style={{ width: 'auto' }} value={kind} onChange={(e) => setKind(e.target.value as any)} aria-label="File kind">
              <option value="question_paper">Question paper (PDF, replaces current)</option>
              <option value="instructions">Instruction PDF (replaces current)</option>
              <option value="reference">Reference file</option>
            </select>
            <input ref={input} type="file" hidden onChange={(e) => onFile(e.target.files?.[0])} accept={kind === 'reference' ? undefined : 'application/pdf,.pdf'} />
            <Button busy={progress !== null} onClick={() => input.current?.click()}><Upload /> Upload</Button>
          </div>
          {progress !== null && <div className="upload-bar" aria-label="Upload progress"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
          <p className="small faint" style={{ marginTop: 8 }}>Files are checked by content, stored privately and only served to authorised users. Replaced versions are kept for audit.</p>
        </div>
      )}
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} title="Remove file" confirmLabel="Remove" danger busy={remove.isPending}
        body="Students will no longer see this file. The stored copy is retained for audit and recovery."
        onConfirm={() => remove.mutate(removing!, { onSuccess: () => { setRemoving(null); toast.success('File removed'); }, onError: (e) => { setRemoving(null); toast.error(e); } })} />
    </Panel>
  );
}

function DeadlinesTab({ detail }: { detail: TaskDetail }) {
  const { task, perms } = detail;
  const toast = useToast();
  const [deadline, setDeadline] = useState(toInputValue(task.effective_deadline));
  const [cutoff, setCutoff] = useState(toInputValue(task.final_cutoff));
  const [reason, setReason] = useState('');
  const extend = useAction(() => api.post(`/tasks/${task.id}/deadline`, { effectiveDeadline: fromInputValue(deadline), finalCutoff: fromInputValue(cutoff), reason }), [`/tasks/${task.id}`, '/tasks']);
  const canExtend = perms.manage && (task.status === 'published' || task.status === 'closed');
  return (
    <div className="grid grid-2" style={{ alignItems: 'start' }}>
      <Panel title="Extend deadline" pad>
        {!canExtend ? <p className="muted">{task.status === 'draft' ? 'Draft tasks are edited directly from Edit.' : perms.manage ? 'Cancelled tasks cannot be extended.' : 'Only the subject teacher can change deadlines.'}</p> : (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); extend.mutate(undefined, { onSuccess: () => { setReason(''); toast.success('Deadline extended; students and CRs notified'); } }); }}>
            {extend.error && <ErrorList error={extend.error} />}
            <div className="form-grid">
              <Field label="New effective deadline" hint={`Current: ${fmtDateTime(task.effective_deadline)}`}>{(id) => <input id={id} type="datetime-local" className="input" value={deadline} onChange={(e) => setDeadline(e.target.value)} required />}</Field>
              <Field label="New final cutoff" hint={`Current: ${fmtDateTime(task.final_cutoff)}`}>{(id) => <input id={id} type="datetime-local" className="input" value={cutoff} onChange={(e) => setCutoff(e.target.value)} required />}</Field>
              <Field label="Reason" className="span-2" hint="Shown to students and kept in the extension history.">{(id) => <textarea id={id} className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={1000} />}</Field>
            </div>
            <div><Button className="primary" type="submit" busy={extend.isPending} disabled={reason.trim().length < 3}>Apply extension</Button></div>
            <p className="small faint">Extensions can only move dates later, within the institutional limit. If the cutoff had passed, submissions reopen and unconfirmed proposed zeros are withdrawn.</p>
          </form>
        )}
      </Panel>
      <Panel title="History">
        {detail.deadlineChanges.length === 0 ? <div className="empty"><p>No extensions. Original deadline {fmtDateTime(task.original_deadline)}.</p></div> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>When</th><th>Deadline</th><th>Cutoff</th><th>By</th></tr></thead>
            <tbody>{detail.deadlineChanges.map((d) => (
              <tr key={d.id}>
                <td className="nowrap">{fmtDateTime(d.changed_at)}<div className="sub" style={{ whiteSpace: 'normal' }}>{d.reason}</div></td>
                <td className="nowrap small">{fmtDateTime(d.prev_effective_deadline)}<br />→ {fmtDateTime(d.new_effective_deadline)}</td>
                <td className="nowrap small">{fmtDateTime(d.prev_final_cutoff)}<br />→ {fmtDateTime(d.new_final_cutoff)}</td>
                <td>{d.changed_by_name}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
    </div>
  );
}

function ActivityTab({ taskId }: { taskId: string }) {
  const q = useApi<{ events: any[] }>(`/tasks/${taskId}/activity`);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  return (
    <Panel title="Activity" sub="Immutable audit trail for this task (latest 300 events).">
      {q.data!.events.length === 0 ? <div className="empty"><p>No activity yet.</p></div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th></tr></thead>
          <tbody>{q.data!.events.map((e) => (
            <tr key={e.id}>
              <td className="nowrap small">{fmtDateTime(e.occurred_at)}</td>
              <td className="nowrap">{e.actor_name ?? 'System'}<div className="sub">{e.actor_role.replace('_', ' ')}</div></td>
              <td><code>{e.action}</code></td>
              <td>{e.summary}{e.reason && <div className="sub">Reason: {e.reason}</div>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </Panel>
  );
}

