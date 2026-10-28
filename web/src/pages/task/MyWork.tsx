import { CheckCircle2, Download, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, downloadUrl, uploadFile, useAction, useApi } from '../../api';
import { Badge, Button, ErrorList, Loading, Panel, useToast } from '../../components/ui';
import { fmtBytes, fmtDateTime, fmtDuration } from '../../format';
import { type TaskDetail, phaseOf } from '../TaskDetailPage';

/** The student's own status, topic, group and (for PPT tasks) the shared group upload. */
export function MyWork({ detail }: { detail: TaskDetail }) {
  const { task, my } = detail;
  if (task.type !== 'ppt') return <PhysicalWork detail={detail} />;
  return <PptWork detail={detail} myStatus={my?.status} />;
}

function MarkBlock({ mark, max }: { mark: any; max: number }) {
  if (!mark) return null;
  return (
    <div className="notice success">
      <strong>Marks: {mark.finalScore} / {max}</strong>
      {Number(mark.penaltyPercent) > 0 && <span className="muted"> (raw {mark.rawScore}, {mark.penaltyPercent}% late penalty)</span>}
      {mark.feedback && <div className="muted" style={{ marginTop: 4 }}>{mark.feedback}</div>}
      <div className="small faint">Finalized {fmtDateTime(mark.finalizedAt)}</div>
    </div>
  );
}

function PhysicalWork({ detail }: { detail: TaskDetail }) {
  const { task, my } = detail;
  const c = my?.collection;
  return (
    <Panel title="My work" actions={my && <Badge status={my.status} />} pad>
      <div className="stack" style={{ gap: 12 }}>
        <p className="muted">This {task.type === 'record' ? 'observation record' : 'assignment'} is submitted physically. Hand it to your class representative; it counts as submitted only when the CR records the collection.</p>
        <dl className="meta">
          <dt>Collection</dt><dd>{c?.collectedAt ? <>Collected {fmtDateTime(c.collectedAt)}{c.isLate && <> · <Badge tone="warning" label="Late" /></>}</> : 'Not yet collected'}</dd>
          {task.type === 'record' && <><dt>CR check</dt><dd>{my?.status === 'verified' ? `Checked ${fmtDateTime(c.checkedAt)} — sent for teacher review` : my?.status === 'correction_required' ? 'Returned for correction' : '—'}</dd></>}
        </dl>
        {my?.status === 'correction_required' && <div className="notice warning"><strong>Correction needed:</strong> {c?.correctionReason}</div>}
        {my?.status === 'missing' && <div className="notice danger">The final cutoff has passed and no submission was recorded for you.</div>}
        <MarkBlock mark={my?.mark} max={task.max_marks} />
      </div>
    </Panel>
  );
}

function PptWork({ detail, myStatus }: { detail: TaskDetail; myStatus?: string }) {
  const { task, now, topics } = detail;
  const toast = useToast();
  const q = useApi<{ group: any }>(`/tasks/${task.id}/my-group`);
  const select = useAction((topicId: string) => api.post(`/tasks/${task.id}/topic-selection`, { topicId }), [`/tasks/${task.id}`, '/tasks']);
  const fileInput = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [receipt, setReceipt] = useState<any>(null);

  if (q.isLoading) return <Panel title="My work" pad><Loading /></Panel>;
  const g = q.data?.group;
  if (!g) {
    return (
      <Panel title="My work" actions={<Badge status="awaiting_allocation" />} pad>
        <p className="muted">Your teacher has not published the {task.ppt_mode === 'group' ? 'groups' : 'topic allocation'} yet. You will be notified when it is published. Nothing is due from you until then.</p>
      </Panel>
    );
  }
  const phase = phaseOf(task, now);
  const choice = task.selection_mode !== 'auto';
  const selectionOpen = choice && task.status === 'published' && (!task.selection_closes_at || new Date(now) <= new Date(task.selection_closes_at)) && g.status === 'pending';
  const returned = g.status === 'returned';
  const canUpload = task.status !== 'cancelled' && g.uploadsRemaining > 0 && (returned || (task.status === 'published' && phase !== 'closed'));
  const allowedExt = task.allowed_file_types.map((t: string) => `.${t}`).join(',');

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    setReceipt(null);
    if (f.size > task.max_file_size_mb * 1024 * 1024) { setError(new Error(`File is larger than ${task.max_file_size_mb} MB`)); return; }
    setProgress(0);
    try {
      const r = await uploadFile(`/tasks/${task.id}/submissions`, f, setProgress);
      setReceipt(r);
      toast.success('Submission received');
      await q.refetch();
    } catch (err) {
      setError(err);
    } finally {
      setProgress(null);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  return (
    <Panel title="My work" actions={<Badge status={myStatus ?? g.status} />}>
      <div className="panel-body stack" style={{ gap: 14 }}>
        <dl className="meta">
          <dt>Topic</dt>
          <dd>{g.topic_title ? <strong>{g.topic_title}</strong> : <span className="warning-text">Not chosen yet</span>}{g.topic_description && <div className="small muted">{g.topic_description}</div>}</dd>
          {task.ppt_mode === 'group' && <><dt>Group</dt><dd>{g.label} · {g.members.length} members</dd></>}
          <dt>Submission</dt><dd>{g.current_version_no ? `Version ${g.current_version_no} uploaded ${fmtDateTime(g.last_submitted_at)}` : 'Nothing uploaded yet'}{g.is_late && <> · <Badge tone="warning" label={`Late by ${fmtDuration(g.late_seconds)}`} /></>}</dd>
          <dt>Uploads</dt><dd>{g.uploadsRemaining} of {g.uploadsAllowed} remaining</dd>
          {g.accepted_at && <><dt>Review</dt><dd className="success-text"><CheckCircle2 style={{ width: 14, height: 14, verticalAlign: -2 }} /> Accepted {fmtDateTime(g.accepted_at)}</dd></>}
        </dl>
        {task.ppt_mode === 'group' && (
          <div>
            <h3 style={{ marginBottom: 6 }}>Group members</h3>
            <div className="row" style={{ gap: 6 }}>{g.members.map((m: any) => <span key={m.roll_number} className="badge plain">{m.roll_number} · {m.full_name}{m.is_me ? ' (you)' : ''}</span>)}</div>
            <p className="small faint" style={{ marginTop: 6 }}>Any member may upload; one upload is the whole group's submission and everyone sees the same status.</p>
          </div>
        )}
        {returned && <div className="notice warning"><strong>Returned for correction:</strong> {g.returned_reason}<div className="small">Upload a corrected version by {fmtDateTime(g.correction_due_at)}.</div></div>}
        {g.status === 'missing' && <div className="notice danger">The final cutoff passed without a submission. This has been recorded.</div>}

        {selectionOpen && (
          <div>
            <h3 style={{ marginBottom: 6 }}>{g.topic_title ? 'Change topic' : 'Choose a topic'}</h3>
            {select.error && <div style={{ marginBottom: 8 }}><ErrorList error={select.error} /></div>}
            <div className="table-wrap" style={{ maxHeight: 300, border: '1px solid var(--border)', borderRadius: 6 }}>
              <table className="table"><tbody>
                {topics.filter((t) => t.selectable).map((t) => {
                  const full = t.capacity !== null && t.assigned_count >= t.capacity && g.topic_id !== t.id;
                  return (
                    <tr key={t.id} className={g.topic_id === t.id ? 'selected' : ''}>
                      <td>{t.title}{t.description && <div className="sub">{t.description}</div>}</td>
                      <td className="nowrap small faint">{t.assigned_count}{t.capacity ? ` / ${t.capacity}` : ''} taken</td>
                      <td className="tight">{g.topic_id === t.id ? <Badge tone="success" label="Selected" /> :
                        <Button className="sm" disabled={full} busy={select.isPending && select.variables === t.id} aria-label={`${full ? 'Full' : 'Choose'}: ${t.title}`}
                          onClick={() => select.mutate(t.id, { onSuccess: () => { toast.success(`Selected "${t.title}"`); q.refetch(); } })}>{full ? 'Full' : 'Choose'}</Button>}</td>
                    </tr>
                  );
                })}
              </tbody></table>
            </div>
            <p className="small faint" style={{ marginTop: 6 }}>Capacity is enforced on the server; if two groups pick the last place at once, only one succeeds. {task.selection_closes_at && `Selection closes ${fmtDateTime(task.selection_closes_at)}.`}</p>
          </div>
        )}

        {canUpload ? (
          <div>
            <h3 style={{ marginBottom: 6 }}>{g.current_version_no ? 'Upload a new version' : 'Upload presentation'}</h3>
            {!returned && phase === 'late_window' && <div className="notice warning" style={{ marginBottom: 8 }}>The deadline has passed. An upload now is marked late{task.late_policy !== 'no_penalty' ? ' and the late penalty applies' : ''}. Final cutoff: {fmtDateTime(task.final_cutoff)}.</div>}
            {!returned && phase === 'open' && g.current_version_no > 0 && <p className="small muted" style={{ marginBottom: 8 }}>Uploading again replaces the version your teacher sees; earlier versions are kept.</p>}
            {error ? <div style={{ marginBottom: 8 }}><ErrorList error={error} /></div> : null}
            <div className="dropzone">
              <input ref={fileInput} type="file" hidden accept={allowedExt} onChange={(e) => onFile(e.target.files?.[0])} />
              <Button className="primary" busy={progress !== null} onClick={() => fileInput.current?.click()}><Upload /> Choose file</Button>
              <div className="small" style={{ marginTop: 8 }}>{task.allowed_file_types.join(', ').toUpperCase()} · up to {task.max_file_size_mb} MB</div>
              {progress !== null && <div className="upload-bar"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
            </div>
          </div>
        ) : g.uploadsRemaining === 0 && g.status !== 'missing' ? (
          <p className="small muted">No uploads remain. Ask your teacher to return the submission if a correction is needed.</p>
        ) : null}

        {receipt && (
          <div className="notice success" role="status">
            <strong>Receipt:</strong> version {receipt.versionNo} of “{receipt.fileName}” ({fmtBytes(receipt.size)}) received {fmtDateTime(receipt.submittedAt, true)}{receipt.isLate ? ' — late' : ''}.
            <div className="mono small" style={{ overflowWrap: 'anywhere' }}>SHA-256 {receipt.sha256}</div>
          </div>
        )}

        {g.versions.length > 0 && (
          <div>
            <h3 style={{ marginBottom: 6 }}>Submission history</h3>
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Version</th><th>Uploaded</th><th>By</th><th>File</th><th className="tight" /></tr></thead>
              <tbody>{g.versions.map((v: any) => (
                <tr key={v.version_no}>
                  <td>v{v.version_no}{v.is_correction && <div className="sub">correction</div>}</td>
                  <td className="nowrap">{fmtDateTime(v.submitted_at)}{v.is_late && <div><Badge tone="warning" label="Late" /></div>}</td>
                  <td>{v.uploaded_by_name}{v.on_behalf && <div className="sub">CR, on behalf</div>}</td>
                  <td style={{ overflowWrap: 'anywhere' }}>{v.safe_name}<div className="sub mono" title={v.sha256}>{fmtBytes(v.size_bytes)} · {v.sha256.slice(0, 12)}…</div></td>
                  <td className="tight"><a className="btn sm" href={downloadUrl(v.file_id)} aria-label={`Download version ${v.version_no}`}><Download /></a></td>
                </tr>
              ))}</tbody>
            </table></div>
          </div>
        )}
        <MarkBlock mark={detail.my?.mark} max={task.max_marks} />
      </div>
    </Panel>
  );
}
