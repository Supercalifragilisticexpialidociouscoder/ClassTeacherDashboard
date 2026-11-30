import { Download } from 'lucide-react';
import { useState } from 'react';
import { api, downloadUrl, useAction, useApi } from '../../api';
import { WORK, fmtShort, fromInputValue, toInputValue } from '../../format';
import { Button, Dialog, Empty, Errors, ErrorState, Field, Loading, Pill, ProgressLine, Section, Segment, UploadButton, useToast } from '../../ui';

type Filter = 'not' | 'in' | 'all';

/**
 * Who has uploaded their presentation. CRs see status (and may upload for a group if allowed);
 * the subject teacher can also open files, accept work or send it back.
 */
export function GroupStatus({ task, canManage, canUploadForGroup }: { task: any; canManage: boolean; canUploadForGroup: boolean }) {
  const toast = useToast();
  const q = useApi<{ groups: any[]; canViewFiles: boolean }>(`/tasks/${task.id}/submissions`);
  const accept = useAction((id: string) => api.post(`/submissions/${id}/accept`), [`/tasks`]);
  const [filter, setFilter] = useState<Filter>('not');
  const [open, setOpen] = useState<any>(null);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const groups = q.data!.groups;
  if (!groups.length) return <Section><Empty title="Topics haven’t been assigned yet" /></Section>;
  const uploaded = groups.filter((g) => ['submitted', 'late', 'returned'].includes(g.display_status));
  const notUploaded = groups.filter((g) => !['submitted', 'late', 'returned'].includes(g.display_status));
  const shown = filter === 'not' ? notUploaded : filter === 'in' ? uploaded : groups;
  const group = task.ppt_mode === 'group';
  const name = (g: any) => (group ? `Group ${g.label}` : g.members[0]?.name);

  return (
    <>
      <div style={{ paddingBottom: 16 }}><ProgressLine done={uploaded.length} total={groups.length} label={group ? 'groups uploaded' : 'uploaded'} /></div>
      <Section>
        <div className="toolbar">
          <Segment<Filter> label="Show" value={filter} onChange={setFilter} options={[['not', `Not uploaded (${notUploaded.length})`], ['in', `Uploaded (${uploaded.length})`], ['all', 'All']]} />
        </div>
        {shown.length === 0 ? <Empty title={filter === 'not' ? 'Everyone has uploaded' : 'Nothing here yet'} /> : (
          <ul className="list">
            {shown.map((g) => {
              const w = WORK[g.display_status] ?? { label: g.display_status, tone: '' };
              return (
                <li key={g.id}>
                  <button className="item" onClick={() => setOpen(g)}>
                    <div className="item-main">
                      <div className="item-title">{name(g)}</div>
                      <div className="item-meta">{g.topic_title ?? 'No topic yet'}{group ? ` · ${g.members.map((m: any) => m.name).join(', ')}` : ` · ${g.members[0]?.rollNumber}`}</div>
                    </div>
                    <div className="item-side stack-sm">
                      <Pill tone={w.tone}>{w.label}</Pill>
                      {g.accepted_at && <span className="small muted">Accepted</span>}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      {open && (
        <GroupSheet task={task} g={open} canManage={canManage} canViewFiles={q.data!.canViewFiles} canUploadForGroup={canUploadForGroup} onClose={() => setOpen(null)}
          onAccept={() => accept.mutate(open.submission_id, { onSuccess: () => { toast.ok('Accepted'); setOpen(null); }, onError: toast.error })} accepting={accept.isPending} />
      )}
    </>
  );
}

function GroupSheet({ task, g, canManage, canViewFiles, canUploadForGroup, onClose, onAccept, accepting }: {
  task: any; g: any; canManage: boolean; canViewFiles: boolean; canUploadForGroup: boolean; onClose: () => void; onAccept: () => void; accepting: boolean;
}) {
  const toast = useToast();
  const versions = useApi<{ versions: any[] }>(canViewFiles && g.current_version_no > 0 ? `/submissions/${g.submission_id}/versions` : null);
  const [returning, setReturning] = useState(false);
  const received = ['submitted', 'late'].includes(g.display_status);
  const group = task.ppt_mode === 'group';
  return (
    <Dialog open onClose={onClose} title={group ? `Group ${g.label}` : g.members[0]?.name ?? 'Submission'}>
      <p><strong>Topic:</strong> {g.topic_title ?? 'Not chosen yet'}</p>
      <div className="chips">{g.members.map((m: any) => <span key={m.enrollmentId} className="chip">{m.name} · {m.rollNumber}</span>)}</div>
      {g.current_version_no > 0 ? <p className="muted">Latest upload: version {g.current_version_no}, {fmtShort(g.last_submitted_at)}{g.is_late ? ' (late)' : ''}.</p> : <p className="muted">Nothing uploaded yet.</p>}
      {versions.data && (
        <ul className="list">
          {versions.data.versions.map((v) => (
            <li key={v.version_no}>
              <a className="item" href={downloadUrl(v.file_id)}>
                <div className="item-main"><div className="item-title">v{v.version_no} · {v.safe_name}</div><div className="item-meta">{v.uploaded_by_name} · {fmtShort(v.submitted_at)}{v.is_late ? ' · late' : ''}</div></div>
                <Download className="chevron" />
              </a>
            </li>
          ))}
        </ul>
      )}
      {returning ? <ReturnForm submissionId={g.submission_id} onDone={() => { toast.ok('Sent back to the group'); onClose(); }} /> : (
        <div className="actions" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          {canManage && received && !g.accepted_at && <Button className="primary" busy={accepting} onClick={onAccept}>Accept</Button>}
          {canManage && received && <button className="btn" onClick={() => setReturning(true)}>Ask for changes…</button>}
          {canUploadForGroup && task.status === 'published' && (
            <UploadButton block url={`/tasks/${task.id}/submissions?groupId=${g.id}`} accept={task.allowed_file_types.map((x: string) => `.${x}`).join(',')}
              label="Upload for this group" onDone={() => { toast.ok('Uploaded for the group'); onClose(); }} />
          )}
        </div>
      )}
    </Dialog>
  );
}

function ReturnForm({ submissionId, onDone }: { submissionId: string; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [due, setDue] = useState(toInputValue(new Date(Date.now() + 3 * 86_400_000)));
  const ret = useAction(() => api.post(`/submissions/${submissionId}/return`, { reason, correctionDueAt: fromInputValue(due) }), [`/tasks`]);
  return (
    <div className="form">
      <Errors error={ret.error} />
      <Field label="What needs to change?">{(id) => <textarea id={id} className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      <Field label="New upload due by">{(id) => <input id={id} className="input" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />}</Field>
      <Button className="primary block" busy={ret.isPending} disabled={reason.trim().length < 3} onClick={() => ret.mutate(undefined, { onSuccess: onDone })}>Send back</Button>
    </div>
  );
}
