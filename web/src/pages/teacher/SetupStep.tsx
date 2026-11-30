import { Check, Download, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, downloadUrl, useAction } from '../../api';
import { className, fmtBytes, fmtShort, fromInputValue, toInputValue } from '../../format';
import { Button, Confirm, Dialog, Errors, Field, Section, UploadButton, useToast } from '../../ui';

const lateRule = (t: any) => {
  if (new Date(t.final_cutoff).getTime() <= new Date(t.effective_deadline).getTime()) return 'Not accepted';
  const until = `until ${fmtShort(t.final_cutoff)}`;
  if (t.late_policy === 'flat_percent') return `Accepted ${until}, minus ${t.late_penalty_percent}%`;
  if (t.late_policy === 'percent_per_day') return `Accepted ${until}, minus ${t.late_penalty_percent}% per day (max ${t.late_penalty_cap_percent}%)`;
  return `Accepted ${until}, no deduction`;
};

const topicRule = (t: any) => (t.selection_mode === 'auto' ? 'Assigned at random' : t.selection_mode === 'hybrid' ? 'Students pick, leftovers assigned' : 'Students pick');

export function SetupStep({ detail }: { detail: any }) {
  const t = detail.task;
  const p = detail.perms;
  const toast = useToast();
  const navigate = useNavigate();
  const inv = ['/tasks'];
  const publish = useAction(() => api.post(`/tasks/${t.id}/publish`), inv);
  const cancel = useAction((reason: string) => api.post(`/tasks/${t.id}/cancel`, { reason }), inv);
  const removeFile = useAction((tfId: string) => api.del(`/tasks/${t.id}/files/${tfId}`), inv);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [extending, setExtending] = useState(false);
  const ppt = t.type === 'ppt';
  const lab = t.type === 'lab';
  const draft = t.status === 'draft';
  const paper = detail.files.some((f: any) => f.kind === 'question_paper' || f.kind === 'instructions');
  const future = new Date(t.final_cutoff) > new Date(detail.now);
  const checklist = [
    ppt ? { ok: detail.topics.length > 0, text: 'Add the topics' } : lab ? { ok: detail.steps.length > 0, text: 'Add the steps' } : { ok: paper, text: 'Upload the question paper (PDF)' },
    { ok: future, text: 'Due date is in the future' },
  ];
  const ready = checklist.every((c) => c.ok);

  return (
    <div className="stack">
      {draft && p.manage && (
        <div className={`next ${ready ? 'ok' : ''}`}>
          <h2>{ready ? 'Ready to publish' : 'Before you publish'}</h2>
          <ul className="list" style={{ marginTop: 8 }}>
            {checklist.map((c) => <li key={c.text} className="small" style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0' }}>{c.ok ? <Check style={{ width: 16, color: 'var(--ok)' }} /> : <X style={{ width: 16, color: 'var(--text-3)' }} />}{c.text}</li>)}
          </ul>
          {t.publish_at && <p className="small" style={{ marginTop: 8 }}>Will publish automatically on {fmtShort(t.publish_at)}.</p>}
          <Errors error={publish.error} />
          <div className="actions"><Button className="primary" disabled={!ready} onClick={() => setConfirmPublish(true)}>Publish to students</Button></div>
        </div>
      )}

      <Section title="Details" action={p.manage && t.status !== 'cancelled' && <button className="btn small" onClick={() => navigate(`/manage/${t.id}/edit`)}>Edit</button>} body>
        <dl className="kv">
          <dt>Due</dt><dd>{fmtShort(t.effective_deadline)}{t.effective_deadline !== t.original_deadline && <span className="muted"> (extended from {fmtShort(t.original_deadline)})</span>}</dd>
          <dt>Late work</dt><dd>{lateRule(t)}</dd>
          <dt>Marks</dt><dd>Out of {t.max_marks} · teachers only</dd>
          {lab && <><dt>Steps</dt><dd>{detail.steps.length ? `${detail.steps.length}, each with a screenshot (up to 3)` : 'None yet'} · <Link to={`/manage/${t.id}/steps`}>{p.manage && t.status !== 'closed' && t.status !== 'cancelled' ? 'Edit steps' : 'See steps'}</Link></dd></>}
          {ppt && <><dt>Presentation</dt><dd>{t.ppt_mode === 'group' ? `Groups of ${t.group_min_size}–${t.group_max_size} (usually ${t.group_target_size})` : 'Each student presents'} · {topicRule(t)}</dd></>}
          {ppt && <><dt>Uploads</dt><dd>{t.allowed_file_types.map((x: string) => x.toUpperCase()).join(', ')}, up to {t.max_file_size_mb} MB, {t.max_resubmissions} extra upload(s)</dd></>}
          {t.missing_policy === 'propose_zero' && <><dt>Nothing handed in</dt><dd>0 marks suggested for you to confirm</dd></>}
        </dl>
        {t.description && <p className="prose">{t.description}</p>}
        {t.instructions && <p className="prose">{t.instructions}</p>}
        {p.manage && !draft && t.status !== 'cancelled' && (
          <div className="actions"><button className="btn small" onClick={() => setExtending(true)}>Extend deadline</button></div>
        )}
        {detail.deadlineChanges.length > 0 && (
          <div className="small muted">
            {detail.deadlineChanges.map((c: any) => <div key={c.id}>Extended to {fmtShort(c.new_effective_deadline)} by {c.changed_by_name}: {c.reason}</div>)}
          </div>
        )}
      </Section>

      <Section title={ppt || lab ? 'Reference files' : 'Question paper and files'}>
        {detail.files.length > 0 && (
          <ul className="list">
            {detail.files.map((f: any) => (
              <li key={f.id} className="item">
                <a className="item-main" href={downloadUrl(f.file_id)} style={{ color: 'inherit' }}>
                  <div className="item-title">{f.title || f.safe_name}</div>
                  <div className="item-meta">{f.kind === 'question_paper' ? 'Question paper' : f.kind === 'instructions' ? 'Instructions' : 'Reference'} · {fmtBytes(f.size_bytes)}</div>
                </a>
                <div className="item-side">
                  <a className="icon-btn" href={downloadUrl(f.file_id)} aria-label={`Download ${f.safe_name}`}><Download /></a>
                  {p.manage && <button className="icon-btn" aria-label={`Remove ${f.safe_name}`} onClick={() => removeFile.mutate(f.id, { onSuccess: () => toast.ok('Removed'), onError: toast.error })}><Trash2 /></button>}
                </div>
              </li>
            ))}
          </ul>
        )}
        {p.manage && t.status !== 'cancelled' && (
          <div className="actions" style={{ marginTop: detail.files.length ? 14 : 0 }}>
            {!ppt && !lab && <UploadButton url={`/tasks/${t.id}/files?kind=question_paper`} accept=".pdf,application/pdf" primary={!paper}
              label={paper ? 'Replace question paper' : 'Upload question paper (PDF)'} onDone={() => toast.ok('Question paper uploaded')} />}
            <UploadButton url={`/tasks/${t.id}/files?kind=reference`} label="Add a reference file" onDone={() => toast.ok('File added')} />
          </div>
        )}
        {!p.manage && detail.files.length === 0 && <div className="empty">No files.</div>}
      </Section>

      {ppt && <TopicList detail={detail} />}

      {p.manage && t.status !== 'cancelled' && t.status !== 'closed' && (
        <div><button className="btn quiet danger" onClick={() => setConfirmCancel(true)}>Cancel this task</button></div>
      )}

      <Confirm open={confirmPublish} onClose={() => setConfirmPublish(false)} title="Publish to students?" confirm="Publish" busy={publish.isPending}
        text={`Students in ${className(t.department_code, t.class_name)} and their class representatives will be notified. After this, the due date can only be extended.`}
        onConfirm={() => publish.mutate(undefined, { onSuccess: () => { setConfirmPublish(false); toast.ok('Published'); navigate(`/manage/${t.id}/${ppt ? 'topics' : 'work'}`); }, onError: () => setConfirmPublish(false) })} />
      <Confirm open={confirmCancel} onClose={() => setConfirmCancel(false)} title="Cancel this task?" confirm="Cancel task" danger reason reasonLabel="Why? (students will see this)"
        text="Nothing is deleted. Students are told it’s cancelled." busy={cancel.isPending}
        onConfirm={(reason) => cancel.mutate(reason, { onSuccess: () => { setConfirmCancel(false); toast.ok('Task cancelled'); }, onError: toast.error })} />
      {extending && <ExtendDialog task={t} onClose={() => setExtending(false)} />}
    </div>
  );
}

function ExtendDialog({ task, onClose }: { task: any; onClose: () => void }) {
  const toast = useToast();
  const [due, setDue] = useState(toInputValue(task.effective_deadline));
  const [cutoff, setCutoff] = useState(toInputValue(task.final_cutoff));
  const [reason, setReason] = useState('');
  const extend = useAction(() => api.post(`/tasks/${task.id}/deadline`, { effectiveDeadline: fromInputValue(due), finalCutoff: fromInputValue(cutoff), reason }), ['/tasks']);
  return (
    <Dialog open onClose={onClose} title="Extend deadline" footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <Button className="primary" busy={extend.isPending} disabled={reason.trim().length < 3} onClick={() => extend.mutate(undefined, { onSuccess: () => { toast.ok('Deadline extended. Students were notified.'); onClose(); } })}>Extend</Button>
    </>}>
      <Errors error={extend.error} />
      <Field label="New due date">{(id) => <input id={id} className="input" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />}</Field>
      <Field label="Late work accepted until" hint="Must be the same as or after the due date.">{(id) => <input id={id} className="input" type="datetime-local" value={cutoff} onChange={(e) => setCutoff(e.target.value)} />}</Field>
      <Field label="Reason (students will see this)">{(id) => <textarea id={id} className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      <p className="small muted">Work already handed in before the new date stops counting as late.</p>
    </Dialog>
  );
}

/** Topic list for presentations: edit inline, or paste a list (one topic per line). */
function TopicList({ detail }: { detail: any }) {
  const t = detail.task;
  const toast = useToast();
  const editable = detail.perms.manage && t.status !== 'cancelled' && t.status !== 'closed';
  const choice = t.selection_mode !== 'auto';
  const initial = () => detail.topics.map((x: any) => ({ id: x.id as string | undefined, title: x.title, capacity: x.capacity === null ? '' : String(x.capacity), selectable: x.selectable }));
  const [rows, setRows] = useState(initial);
  const [pasting, setPasting] = useState(false);
  const [paste, setPaste] = useState('');
  useEffect(() => setRows(initial()), [detail.topics]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useAction(() => api.put(`/tasks/${t.id}/topics`, {
    topics: rows.filter((r: any) => r.title.trim()).map((r: any) => ({ id: r.id, title: r.title.trim(), capacity: r.capacity ? Number(r.capacity) : null, selectable: r.selectable })),
  }), ['/tasks']);
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial());
  const update = (i: number, patch: object) => setRows(rows.map((r: any, j: number) => (j === i ? { ...r, ...patch } : r)));

  return (
    <Section title="Topics" count={detail.topics.length} action={editable && <button className="btn small" onClick={() => setPasting(true)}>Paste a list</button>}>
      <div className="section-body">
        {rows.length === 0 && <p className="muted">No topics yet. Add them one by one or paste a list.</p>}
        {rows.map((r: any, i: number) => (
          <div key={r.id ?? `new${i}`} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className="muted small" style={{ width: 22, textAlign: 'right' }}>{i + 1}</span>
            <input className="input compact" value={r.title} readOnly={!editable} aria-label={`Topic ${i + 1}`} onChange={(e) => update(i, { title: e.target.value })} />
            {choice && <input className="input compact" style={{ width: 84 }} type="number" min={1} placeholder="Places" value={r.capacity} readOnly={!editable} aria-label={`Places for topic ${i + 1}`} onChange={(e) => update(i, { capacity: e.target.value })} />}
            {editable && <button className="icon-btn" aria-label={`Remove topic ${i + 1}`} onClick={() => setRows(rows.filter((_: unknown, j: number) => j !== i))}><X /></button>}
          </div>
        ))}
        <Errors error={save.error} />
        {editable && (
          <div className="actions">
            <button className="btn small" onClick={() => setRows([...rows, { id: undefined, title: '', capacity: '', selectable: true }])}>Add topic</button>
            {dirty && <Button className="small primary" busy={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => toast.ok('Topics saved') })}>Save topics</Button>}
            {dirty && <button className="btn small quiet" onClick={() => setRows(initial())}>Undo changes</button>}
          </div>
        )}
        {choice && editable && <p className="small muted">“Places” is how many {t.ppt_mode === 'group' ? 'groups' : 'students'} can pick a topic. Leave it empty to share places evenly.</p>}
      </div>
      <Dialog open={pasting} onClose={() => setPasting(false)} title="Paste topics" footer={<>
        <button className="btn" onClick={() => setPasting(false)}>Cancel</button>
        <button className="btn primary" onClick={() => {
          const have = new Set(rows.map((r: any) => r.title.trim().toLowerCase()));
          const added = paste.split(/\r?\n/).map((l) => l.replace(/^\s*\d+[.)]\s*/, '').trim()).filter((l) => l && !have.has(l.toLowerCase()));
          setRows([...rows, ...added.map((title) => ({ id: undefined, title, capacity: '', selectable: true }))]);
          setPaste('');
          setPasting(false);
          toast.ok(`${added.length} topic(s) added — remember to save`);
        }}>Add</button>
      </>}>
        <Field label="One topic per line">{(id) => <textarea id={id} className="textarea" style={{ minHeight: 200 }} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'TCP congestion control\nBGP routing\nIPv6 transition'} />}</Field>
      </Dialog>
    </Section>
  );
}
