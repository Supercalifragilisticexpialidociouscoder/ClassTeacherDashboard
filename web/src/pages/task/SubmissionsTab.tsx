import { Check, Download, RotateCcw, Upload } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { api, downloadUrl, uploadFile, useAction, useApi } from '../../api';
import { Badge, Button, Dialog, ErrorList, ErrorState, Field, Loading, Panel, useToast } from '../../components/ui';
import { fmtBytes, fmtDateTime, fmtDuration, fromInputValue, toInputValue } from '../../format';
import type { TaskDetail } from '../TaskDetailPage';

export function SubmissionsTab({ detail }: { detail: TaskDetail }) {
  const { task, perms } = detail;
  const toast = useToast();
  const q = useApi<{ groups: any[]; canViewFiles: boolean }>(`/tasks/${task.id}/submissions`);
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [versionsOf, setVersionsOf] = useState<any>(null);
  const [returning, setReturning] = useState<any>(null);
  const [onBehalf, setOnBehalf] = useState<any>(null);
  const accept = useAction((id: string) => api.post(`/submissions/${id}/accept`), [`/tasks/${task.id}`]);
  const groups = useMemo(() => (q.data?.groups ?? []).filter((g) => (!filter || g.display_status === filter) &&
    (!search || `${g.label} ${g.topic_title ?? ''} ${g.members.map((m: any) => `${m.rollNumber} ${m.name}`).join(' ')}`.toLowerCase().includes(search.toLowerCase()))), [q.data, filter, search]);

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  if (!q.data!.groups.length) return <Panel pad><p className="muted">The allocation has not been published yet, so there are no submission records.</p></Panel>;
  const counts = q.data!.groups.reduce<Record<string, number>>((m, g) => ({ ...m, [g.display_status]: (m[g.display_status] ?? 0) + 1 }), {});
  const group = task.ppt_mode === 'group';

  return (
    <>
      <Panel title={group ? 'Group submissions' : 'Submissions'} sub={group ? 'One submission record per group; members share its status.' : undefined}>
        <div className="toolbar">
          <select className="select" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by status">
            <option value="">All ({q.data!.groups.length})</option>
            {['pending', 'overdue', 'missing', 'submitted', 'late', 'returned'].filter((s) => counts[s]).map((s) => <option key={s} value={s}>{s} ({counts[s]})</option>)}
          </select>
          <input className="input grow" type="search" placeholder="Search group, topic, student" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        </div>
        <div className="table-wrap" style={{ maxHeight: 640 }}><table className="table">
          <thead><tr><th>{group ? 'Group' : 'Student'}</th><th>Topic</th><th>Status</th><th>Latest upload</th><th>Review</th><th className="tight" /></tr></thead>
          <tbody>{groups.map((g) => (
            <tr key={g.id}>
              <td style={{ minWidth: 220 }}>{group ? <><strong>{g.label}</strong><div className="sub">{g.members.map((m: any) => `${m.name} (${m.rollNumber})`).join(', ')}</div></> : <>{g.members[0]?.name}<div className="sub">{g.members[0]?.rollNumber}</div></>}</td>
              <td className="small">{g.topic_title ?? <span className="faint">—</span>}</td>
              <td><Badge status={g.display_status} /></td>
              <td className="nowrap small">{g.current_version_no ? <>v{g.current_version_no} · {fmtDateTime(g.last_submitted_at)}</> : '—'}</td>
              <td>{g.accepted_at ? <Badge tone="success" label="Accepted" /> : <span className="faint small">—</span>}</td>
              <td className="tight"><div className="stack" style={{ gap: 4, alignItems: 'stretch' }}>
                {q.data!.canViewFiles && g.current_version_no > 0 && <button className="btn sm" onClick={() => setVersionsOf(g)}>Versions</button>}
                {perms.manage && ['submitted', 'late'].includes(g.display_status) && !g.accepted_at && <Button className="sm" busy={accept.isPending && accept.variables === g.submission_id} onClick={() => accept.mutate(g.submission_id, { onSuccess: () => toast.success(`${g.label} accepted`) })}><Check /> Accept</Button>}
                {perms.manage && ['submitted', 'late'].includes(g.display_status) && <button className="btn sm" onClick={() => setReturning(g)}><RotateCcw /> Return</button>}
                {perms.submitOnBehalf && task.status === 'published' && <button className="btn sm ghost" onClick={() => setOnBehalf(g)}><Upload /> On behalf</button>}
              </div></td>
            </tr>
          ))}</tbody>
        </table></div>
      </Panel>
      {versionsOf && <VersionsDialog group={versionsOf} onClose={() => setVersionsOf(null)} />}
      {returning && <ReturnDialog task={task} group={returning} onClose={() => setReturning(null)} />}
      {onBehalf && <OnBehalfDialog task={task} group={onBehalf} onClose={() => { setOnBehalf(null); q.refetch(); }} />}
    </>
  );
}

function VersionsDialog({ group, onClose }: { group: any; onClose: () => void }) {
  const q = useApi<{ versions: any[] }>(`/submissions/${group.submission_id}/versions`);
  return (
    <Dialog open wide onClose={onClose} title={`Submission versions — ${group.label}`}>
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} /> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Version</th><th>Submitted</th><th>Uploaded by</th><th>File</th><th className="tight" /></tr></thead>
          <tbody>{q.data!.versions.map((v) => (
            <tr key={v.version_no}>
              <td>v{v.version_no}{v.is_correction && <div className="sub">correction</div>}</td>
              <td className="nowrap">{fmtDateTime(v.submitted_at)}{v.is_late && <div><Badge tone="warning" label={`Late ${fmtDuration(v.late_seconds)}`} /></div>}</td>
              <td>{v.uploaded_by_name}<div className="sub">{v.on_behalf ? 'CR on behalf' : v.uploaded_by_role}</div></td>
              <td style={{ overflowWrap: 'anywhere' }}>{v.safe_name}<div className="sub mono">{fmtBytes(v.size_bytes)} · sha256 {v.sha256.slice(0, 16)}…</div>{v.note && <div className="sub">“{v.note}”</div>}</td>
              <td className="tight"><a className="btn sm" href={downloadUrl(v.file_id)}><Download /> Download</a></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      <p className="small faint">Downloads of student submissions by staff are recorded in the audit log.</p>
    </Dialog>
  );
}

function ReturnDialog({ task, group, onClose }: { task: any; group: any; onClose: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [due, setDue] = useState(toInputValue(new Date(Date.now() + 3 * 86_400_000)));
  const ret = useAction(() => api.post(`/submissions/${group.submission_id}/return`, { reason, correctionDueAt: fromInputValue(due) }), [`/tasks/${task.id}`]);
  return (
    <Dialog open onClose={onClose} title={`Return for correction — ${group.label}`} footer={
      <><button className="btn" onClick={onClose}>Cancel</button><Button className="primary" busy={ret.isPending} disabled={reason.trim().length < 3 || !due} onClick={() => ret.mutate(undefined, { onSuccess: () => { toast.success('Returned; the group was notified'); onClose(); } })}>Return</Button></>
    }>
      {ret.error && <ErrorList error={ret.error} />}
      <p className="muted">The group gets one additional upload, allowed until the correction due date even if the final cutoff has passed. Lateness of the original submission is kept.</p>
      <Field label="What needs correcting">{(id) => <textarea id={id} className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />}</Field>
      <Field label="Correction due">{(id) => <input id={id} type="datetime-local" className="input" value={due} onChange={(e) => setDue(e.target.value)} />}</Field>
    </Dialog>
  );
}

function OnBehalfDialog({ task, group, onClose }: { task: any; group: any; onClose: () => void }) {
  const toast = useToast();
  const ref = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const send = async () => {
    if (!file) return;
    setError(null);
    setProgress(0);
    try {
      const r = await uploadFile(`/tasks/${task.id}/submissions?groupId=${group.id}`, file, setProgress);
      toast.success(`Uploaded v${r.versionNo} for ${group.label}`);
      onClose();
    } catch (err) { setError(err); } finally { setProgress(null); }
  };
  return (
    <Dialog open onClose={onClose} title={`Upload on behalf of ${group.label}`} footer={
      <><button className="btn" onClick={onClose}>Cancel</button><Button className="primary" busy={progress !== null} disabled={!file} onClick={send}>Upload</Button></>
    }>
      {error ? <ErrorList error={error} /> : null}
      <p className="muted">The upload is recorded as made by you on behalf of the group, and every member is notified.</p>
      <input ref={ref} type="file" accept={task.allowed_file_types.map((t: string) => `.${t}`).join(',')} onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="input" style={{ paddingTop: 5 }} />
      {progress !== null && <div className="upload-bar"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
    </Dialog>
  );
}
