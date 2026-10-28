import { FileUp, Plus, RefreshCw, Shuffle, Trash2, Wand2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useAction, useApi } from '../../api';
import { Badge, Button, ConfirmDialog, Dialog, ErrorList, ErrorState, Field, Loading, Panel, useToast } from '../../components/ui';
import { fmtDateTime } from '../../format';
import type { TaskDetail } from '../TaskDetailPage';

interface Member { enrollmentId: string; rollNumber: string; name: string }

export function AllocationTab({ detail }: { detail: TaskDetail }) {
  const { task, perms } = detail;
  const q = useApi<any>(`/tasks/${task.id}/allocation`);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const view = q.data;
  return (
    <div className="stack">
      {perms.manage && !['closed', 'cancelled'].includes(task.status) && <TopicEditor detail={detail} published={view.published} />}
      {view.published ? <Published detail={detail} view={view} /> : perms.manage ? <DraftSection detail={detail} view={view} /> : (
        <Panel pad><p className="muted">The teacher has not published the allocation yet.</p></Panel>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ topics
function TopicEditor({ detail, published }: { detail: TaskDetail; published: boolean }) {
  const { task } = detail;
  const toast = useToast();
  const initial = () => detail.topics.map((t) => ({ id: t.id as string | undefined, title: t.title, capacity: t.capacity === null ? '' : String(t.capacity), selectable: t.selectable }));
  const [rows, setRows] = useState(initial);
  const [open, setOpen] = useState(!detail.topics.length);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => setRows(initial()), [detail.topics]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useAction(() => api.put(`/tasks/${task.id}/topics`, {
    topics: rows.filter((r) => r.title.trim()).map((r) => ({ id: r.id, title: r.title.trim(), capacity: r.capacity ? Number(r.capacity) : null, selectable: r.selectable })),
  }), [`/tasks/${task.id}`]);
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial());

  const importFile = async (f?: File) => {
    if (!f) return;
    const text = await f.text();
    const lines = text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const header = lines[0]?.toLowerCase().startsWith('title');
    const parsed = (header ? lines.slice(1) : lines).map((l) => {
      const m = /^"?(.*?)"?\s*(?:,\s*(\d+))?\s*$/.exec(l);
      return { id: undefined, title: (m?.[1] ?? l).trim(), capacity: m?.[2] ?? '', selectable: true };
    }).filter((r) => r.title);
    const existing = new Set(rows.map((r) => r.title.toLowerCase()));
    setRows([...rows, ...parsed.filter((p) => !existing.has(p.title.toLowerCase()))]);
    setOpen(true);
    toast.success(`Imported ${parsed.length} topic(s). Review and save.`);
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <Panel title={`Topics (${detail.topics.length})`} sub={published ? 'Topics assigned to students cannot be removed. Added topics are available for later changes.' : 'Enter topics manually or import a .txt/.csv file (one topic per line; optional capacity column).'}
      actions={<>
        <input ref={fileRef} type="file" hidden accept=".txt,.csv,text/plain,text/csv" onChange={(e) => importFile(e.target.files?.[0])} />
        <button className="btn sm" onClick={() => fileRef.current?.click()}><FileUp /> Import</button>
        <button className="btn sm" onClick={() => setOpen((o) => !o)}>{open ? 'Hide editor' : 'Edit topics'}</button>
      </>}>
      {open && (
        <div className="panel-body stack" style={{ gap: 10 }}>
          {save.error && <ErrorList error={save.error} />}
          <div className="table-wrap"><table className="table">
            <thead><tr><th>#</th><th>Title</th><th style={{ width: 120 }}>Capacity</th>{task.selection_mode === 'hybrid' && <th>Selectable</th>}<th className="tight" /></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i}>
                <td className="tight faint">{i + 1}</td>
                <td><input className="input sm" value={r.title} aria-label={`Topic ${i + 1} title`} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} /></td>
                <td><input className="input sm" type="number" min={1} placeholder="No limit" value={r.capacity} aria-label={`Topic ${i + 1} capacity`} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, capacity: e.target.value } : x)))} /></td>
                {task.selection_mode === 'hybrid' && <td><input type="checkbox" checked={r.selectable} aria-label="Open for student selection" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, selectable: e.target.checked } : x)))} /></td>}
                <td className="tight"><button className="btn sm ghost" aria-label={`Remove topic ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 /></button></td>
              </tr>
            ))}</tbody>
          </table></div>
          <div className="row between">
            <button className="btn sm" onClick={() => setRows([...rows, { id: undefined, title: '', capacity: '', selectable: true }])}><Plus /> Add topic</button>
            <div className="row">
              {dirty && <button className="btn sm ghost" onClick={() => setRows(initial())}>Discard changes</button>}
              <Button className="primary sm" busy={save.isPending} disabled={!dirty} onClick={() => save.mutate(undefined, { onSuccess: () => toast.success('Topics saved') })}>Save topics</Button>
            </div>
          </div>
          <p className="small faint">Capacity limits how many {task.ppt_mode === 'group' ? 'groups' : 'students'} may take a topic. With no limit, automatic allocation spreads topics as evenly as possible.</p>
        </div>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------ draft
function DraftSection({ detail, view }: { detail: TaskDetail; view: any }) {
  const { task } = detail;
  const toast = useToast();
  const [seed, setSeed] = useState('');
  const [accept, setAccept] = useState(false);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const inv = [`/tasks/${task.id}`, '/tasks'];
  const generate = useAction(() => api.post(`/tasks/${task.id}/allocation/draft`, seed ? { seed } : {}), inv);
  const edit = useAction((op: any) => api.patch(`/tasks/${task.id}/allocation/draft`, op), inv);
  const discard = useAction(() => api.del(`/tasks/${task.id}/allocation/draft`), inv);
  const publish = useAction(() => api.post(`/tasks/${task.id}/allocation/publish`, { acceptExceptions: accept }), inv);
  const draft = view.draft;
  const topicTitle = useMemo(() => new Map<string, string>(view.topics.map((t: any) => [t.id, t.title])), [view.topics]);
  const group = view.config.mode === 'group';
  const err = generate.error ?? edit.error ?? publish.error;

  return (
    <>
      <Panel title="Allocation settings" pad actions={<span className="small muted">{view.rosterSize} eligible students · {view.topics.length} topics</span>}>
        <dl className="meta">
          <dt>Mode</dt><dd>{group ? `Group presentation — size ${view.config.groupMin}–${view.config.groupMax} (target ${view.config.groupTarget})` : 'Individual presentation — one topic per student'}</dd>
          <dt>Topics</dt><dd>{view.selectionMode === 'auto' ? `Assigned automatically (${view.config.balancePolicy === 'even' ? 'as evenly as possible' : 'uniformly at random'})` : view.selectionMode === 'hybrid' ? 'Students choose from the selectable pool; the rest are auto-assigned afterwards' : 'Students choose; the teacher can auto-assign any left over'}</dd>
          {group && <><dt>Remainder policy</dt><dd>{view.config.remainderPolicy.replace('_', ' ')}</dd></>}
        </dl>
        {view.policyAnalysis && (
          <>
            <h3 style={{ margin: '14px 0 6px' }}>What each remainder policy would do with {view.rosterSize} students</h3>
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Policy</th><th>Result</th><th>Consequence</th></tr></thead>
              <tbody>{view.policyAnalysis.map((p: any) => (
                <tr key={p.policy} className={p.policy === view.config.remainderPolicy ? 'selected' : ''}>
                  <td className="nowrap">{p.policy.replace('_', ' ')}{p.policy === view.config.remainderPolicy && <div className="sub">current</div>}</td>
                  <td>{p.feasible ? p.summary : <Badge tone="danger" label="Not possible" />}</td>
                  <td className="small">{p.explanation}</td>
                </tr>
              ))}</tbody>
            </table></div>
            <p className="small faint" style={{ marginTop: 6 }}>Change the policy or sizes from Edit. Invalid groups are never created to force an exact size.</p>
          </>
        )}
        <div className="row" style={{ marginTop: 14 }}>
          <Button className={draft ? '' : 'primary'} busy={generate.isPending} disabled={!view.topics.length && view.selectionMode === 'auto'}
            onClick={() => generate.mutate(undefined, { onSuccess: () => toast.success(draft ? 'Allocation regenerated' : 'Draft allocation generated') })}>
            {draft ? <><RefreshCw /> Regenerate</> : <><Shuffle /> Generate allocation</>}
          </Button>
          <input className="input sm" style={{ width: 180 }} placeholder="Seed (optional)" value={seed} onChange={(e) => setSeed(e.target.value)} aria-label="Random seed" />
          <span className="small faint">The same seed reproduces the same allocation.</span>
        </div>
      </Panel>

      {err && <ErrorList error={err} />}

      {draft && (
        <Panel title="Draft preview" sub={<>Seed <code>{draft.seed}</code> · generated by {draft.generatedBy} {fmtDateTime(draft.generatedAt)} · not visible to students</>}
          actions={<button className="btn sm danger" onClick={() => discard.mutate(undefined, { onSuccess: () => toast.success('Draft discarded') })}>Discard draft</button>}>
          <div className="panel-body stack" style={{ gap: 12 }}>
            {draft.stale && <div className="notice warning">The class roster changed after this draft was generated. Regenerate it so no student is omitted.</div>}
            <div className="figures">
              <div className="figure"><div className="label">{group ? 'Groups' : 'Allocations'}</div><div className="value">{draft.groups.length}</div></div>
              <div className="figure"><div className="label">Students placed</div><div className="value">{draft.groups.reduce((n: number, g: any) => n + g.members.length, 0)} / {view.rosterSize}</div></div>
              <div className="figure"><div className="label">Unassigned</div><div className={`value ${draft.unassigned.length ? 'danger-text' : ''}`}>{draft.unassigned.length}</div></div>
              <div className="figure"><div className="label">Unused topics</div><div className="value">{draft.validation.unusedTopicIds.length}</div></div>
              <div className="figure"><div className="label">Size exceptions</div><div className={`value ${draft.validation.exceptions.length ? 'warning-text' : ''}`}>{draft.validation.exceptions.length}</div></div>
            </div>
            {draft.blockers.length > 0 && <div className="notice danger"><strong>Before publishing:</strong><ul>{draft.blockers.map((b: string) => <li key={b}>{b}</li>)}</ul></div>}
            {draft.validation.unusedTopicIds.length > 0 && view.selectionMode === 'auto' && (
              <div className="notice info">Unused topics: {draft.validation.unusedTopicIds.map((id: string) => topicTitle.get(id)).join('; ')}</div>
            )}
            {view.selectionMode === 'auto' && (
              <details>
                <summary className="small muted" style={{ cursor: 'pointer' }}>Topic distribution</summary>
                <div className="table-wrap" style={{ maxHeight: 260, marginTop: 8 }}><table className="table"><tbody>
                  {view.topics.map((t: any) => <tr key={t.id}><td>{t.title}</td><td className="num">{draft.validation.topicCounts[t.id] ?? 0}</td></tr>)}
                </tbody></table></div>
              </details>
            )}
          </div>
          <DraftGroups draft={draft} group={group} topics={view.topics} task={task} onOp={(op) => edit.mutate(op)} busy={edit.isPending} exceptions={draft.validation.exceptions} />
          <div className="panel-body row between" style={{ borderTop: '1px solid var(--border)' }}>
            {draft.validation.exceptions.length > 0 ? (
              <label className="check"><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /> I have reviewed and accept {draft.validation.exceptions.length} group size exception(s)</label>
            ) : <span />}
            <div className="row">
              {task.status !== 'published' && <span className="small warning-text">Publish the task first.</span>}
              <Button className="primary" disabled={task.status !== 'published' || draft.blockers.some((b: string) => !b.includes('size range')) || (draft.validation.exceptions.length > 0 && !accept)} onClick={() => setConfirmPublish(true)}>Publish allocation</Button>
            </div>
          </div>
        </Panel>
      )}
      <ConfirmDialog open={confirmPublish} onClose={() => setConfirmPublish(false)} title="Publish allocation" confirmLabel="Publish" busy={publish.isPending}
        body={`Students will see their ${group ? 'groups and ' : ''}${view.selectionMode === 'auto' ? 'topics' : 'groups and can start choosing topics'} with status PENDING, and will be notified. Afterwards, changes need a reason and are versioned.`}
        onConfirm={() => publish.mutate(undefined, { onSuccess: () => { setConfirmPublish(false); toast.success('Allocation published'); }, onError: () => setConfirmPublish(false) })} />
    </>
  );
}

function DraftGroups({ draft, group, topics, task, onOp, busy, exceptions }: { draft: any; group: boolean; topics: any[]; task: any; onOp: (op: any) => void; busy: boolean; exceptions: any[] }) {
  const exByKey = new Map(exceptions.map((e: any) => [e.groupKey, e]));
  const topicSelect = (g: any) => (
    <select className="select sm" value={g.topicId ?? ''} disabled={busy} aria-label={`Topic for ${g.label}`} onChange={(e) => onOp({ op: 'setTopic', groupKey: g.key, topicId: e.target.value || null })}>
      <option value="">{task.selection_mode === 'auto' ? '— choose topic —' : 'Students will choose'}</option>
      {topics.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
    </select>
  );
  const moveSelect = (m: Member, current: string | null) => (
    <select className="select sm" style={{ width: 'auto' }} value="" disabled={busy} aria-label={`Move ${m.rollNumber}`} onChange={(e) => e.target.value && onOp({ op: 'move', enrollmentId: m.enrollmentId, toGroupKey: e.target.value === '__none' ? null : e.target.value })}>
      <option value="">Move…</option>
      {draft.groups.filter((g: any) => g.key !== current).map((g: any) => <option key={g.key} value={g.key}>{g.label} ({g.members.length})</option>)}
      {current && <option value="__none">Unassigned</option>}
    </select>
  );

  if (!group) {
    return (
      <div className="table-wrap" style={{ maxHeight: 560 }}><table className="table">
        <thead><tr><th>Roll number</th><th>Student</th><th>Topic</th><th>Deadline</th></tr></thead>
        <tbody>{draft.groups.map((g: any) => (
          <tr key={g.key}><td className="nowrap">{g.members[0]?.rollNumber}</td><td>{g.members[0]?.name}</td><td style={{ minWidth: 220 }}>{topicSelect(g)}</td><td className="nowrap small">{fmtDateTime(task.effective_deadline)}</td></tr>
        ))}</tbody>
      </table></div>
    );
  }
  return (
    <div className="panel-body stack" style={{ gap: 12, paddingTop: 0 }}>
      {draft.unassigned.length > 0 && (
        <div className="notice danger">
          <strong>{draft.unassigned.length} unassigned student(s)</strong> — place each in a group before publishing.
          <div className="row" style={{ marginTop: 8 }}>{draft.unassigned.map((m: Member) => <span key={m.enrollmentId} className="row badge plain" style={{ height: 'auto', padding: 4 }}>{m.rollNumber} {m.name} {moveSelect(m, null)}</span>)}</div>
        </div>
      )}
      <div className="group-cards">
        {draft.groups.map((g: any) => {
          const ex = exByKey.get(g.key);
          return (
            <div key={g.key} className="group-card">
              <div className="gh"><strong>{g.label}</strong><span className="row" style={{ gap: 6 }}>{ex ? <Badge tone="warning" label={`${g.members.length} · ${ex.reason}`} /> : <span className="small muted">{g.members.length} members</span>}
                {g.members.length === 0 && <button className="btn sm ghost" aria-label={`Remove ${g.label}`} onClick={() => onOp({ op: 'removeGroup', groupKey: g.key })}><Trash2 /></button>}</span></div>
              <div style={{ marginBottom: 6 }}>{topicSelect(g)}</div>
              <ul>{g.members.map((m: Member) => <li key={m.enrollmentId}><span>{m.rollNumber} · {m.name}</span>{moveSelect(m, g.key)}</li>)}</ul>
            </div>
          );
        })}
      </div>
      <div><button className="btn sm" disabled={busy} onClick={() => onOp({ op: 'addGroup' })}><Plus /> Add empty group</button></div>
    </div>
  );
}

// ------------------------------------------------------------------ published
function Published({ detail, view }: { detail: TaskDetail; view: any }) {
  const { task, perms } = detail;
  const toast = useToast();
  const [change, setChange] = useState<null | { kind: 'topic'; group: any } | { kind: 'move'; enrollmentId?: string }>(null);
  const autoFill = useAction(() => api.post(`/tasks/${task.id}/allocation/auto-fill`), [`/tasks/${task.id}`, '/tasks']);
  const [snapshot, setSnapshot] = useState<number | null>(null);
  const group = view.config.mode === 'group';
  const withoutTopic = view.groups.filter((g: any) => !g.topic_id).length;
  const submitted = view.groups.filter((g: any) => ['submitted', 'submitted_late', 'returned'].includes(g.submission_status)).length;
  const canChange = perms.manage && task.status === 'published';

  return (
    <>
      <div className="figures">
        <div className="figure"><div className="label">{group ? 'Groups' : 'Students allocated'}</div><div className="value">{view.groups.length}</div></div>
        <div className="figure"><div className="label">Without topic</div><div className={`value ${withoutTopic ? 'warning-text' : ''}`}>{withoutTopic}</div></div>
        <div className="figure"><div className="label">Uploaded</div><div className="value">{submitted} / {view.groups.length}</div></div>
        <div className="figure"><div className="label">Unallocated students</div><div className={`value ${view.unallocated.length ? 'danger-text' : ''}`}>{view.unallocated.length}</div></div>
        <div className="figure"><div className="label">Version</div><div className="value">v{view.versions[0]?.version_no ?? 1}</div></div>
      </div>
      {view.unallocated.length > 0 && (
        <div className="notice danger">
          <strong>{view.unallocated.length} enrolled student(s) have no allocation</strong> (joined after publication).
          <div className="row" style={{ marginTop: 6 }}>{view.unallocated.map((s: Member) => (
            <span key={s.enrollmentId} className="badge plain">{s.rollNumber} {s.name}{canChange && <button className="btn sm ghost" onClick={() => setChange({ kind: 'move', enrollmentId: s.enrollmentId })}>Allocate</button>}</span>
          ))}</div>
        </div>
      )}
      {withoutTopic > 0 && task.selection_mode !== 'auto' && (
        <div className="notice info row between">
          <span>{withoutTopic} {group ? 'group(s) have' : 'student(s) have'} not chosen a topic{task.selection_closes_at ? `; selection closes ${fmtDateTime(task.selection_closes_at)}` : ''}.</span>
          {canChange && <Button className="sm" busy={autoFill.isPending} onClick={() => autoFill.mutate(undefined, { onSuccess: (r: any) => toast.success(`Assigned topics to ${r.assigned} ${group ? 'group(s)' : 'student(s)'}`), onError: (e) => toast.error(e) })}><Wand2 /> Auto-assign remaining topics</Button>}
        </div>
      )}
      <Panel title={group ? 'Groups' : 'Allocations'} actions={canChange && group && <button className="btn sm" onClick={() => setChange({ kind: 'move' })}>Move a student</button>}>
        <div className="table-wrap" style={{ maxHeight: 620 }}><table className="table">
          <thead><tr>{group ? <><th>Group</th><th>Members</th></> : <><th>Roll number</th><th>Student</th></>}<th>Topic</th><th>Submission</th>{canChange && <th className="tight" />}</tr></thead>
          <tbody>{view.groups.map((g: any) => (
            <tr key={g.id}>
              {group ? <><td className="nowrap"><strong>{g.label}</strong>{g.created_in_version > 1 && <div className="sub">added v{g.created_in_version}</div>}</td>
                <td className="small" style={{ minWidth: 220 }}>{g.members.map((m: any) => `${m.name} (${m.rollNumber})`).join(', ')}</td></>
                : <><td className="nowrap">{g.members[0]?.rollNumber}</td><td>{g.members[0]?.name}</td></>}
              <td>{g.topic_title ?? <span className="faint">Not chosen</span>}</td>
              <td><Badge status={g.submission_status === 'pending' ? 'pending' : g.submission_status} />{g.current_version_no > 0 && <div className="sub">v{g.current_version_no} · {fmtDateTime(g.last_submitted_at)}</div>}</td>
              {canChange && <td className="tight"><button className="btn sm" onClick={() => setChange({ kind: 'topic', group: g })}>Change topic</button></td>}
            </tr>
          ))}</tbody>
        </table></div>
      </Panel>
      <Panel title="Allocation history" sub="Each publication or change after publication creates an immutable snapshot.">
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Version</th><th>Change</th><th>Reason</th><th>By</th><th>When</th><th className="tight" /></tr></thead>
          <tbody>{view.versions.map((v: any) => (
            <tr key={v.version_no}><td>v{v.version_no}</td><td>{v.kind.replace('_', ' ')}</td><td className="small">{v.reason ?? '—'}</td><td>{v.created_by_name ?? 'System'}</td><td className="nowrap small">{fmtDateTime(v.created_at)}</td>
              <td className="tight"><button className="btn sm ghost" onClick={() => setSnapshot(v.version_no)}>View</button></td></tr>
          ))}</tbody>
        </table></div>
      </Panel>
      {change && <ChangeDialog task={task} view={view} change={change} onClose={() => setChange(null)} />}
      {snapshot !== null && <SnapshotDialog taskId={task.id} version={snapshot} onClose={() => setSnapshot(null)} />}
    </>
  );
}

function ChangeDialog({ task, view, change, onClose }: { task: any; view: any; change: any; onClose: () => void }) {
  const toast = useToast();
  const group = view.config.mode === 'group';
  const allStudents: Member[] = [...view.groups.flatMap((g: any) => g.members), ...view.unallocated];
  const [enrollmentId, setEnrollmentId] = useState<string>(change.enrollmentId ?? '');
  const [target, setTarget] = useState<string>(group ? '' : 'new');
  const [topicId, setTopicId] = useState<string>(change.group?.topic_id ?? '');
  const [reason, setReason] = useState('');
  const mutate = useAction((body: any) => api.post(`/tasks/${task.id}/allocation/changes`, body), [`/tasks/${task.id}`, '/tasks']);
  const submit = () => {
    const body = change.kind === 'topic'
      ? { change: { op: 'setTopic', groupId: change.group.id, topicId: topicId || null }, reason }
      : { change: { op: 'move', enrollmentId, toGroupId: target }, reason };
    mutate.mutate(body, { onSuccess: (r: any) => { toast.success(`Saved as allocation v${r.version}`); r.warnings?.forEach((w: string) => toast.error(w)); onClose(); } });
  };
  return (
    <Dialog open onClose={onClose} title={change.kind === 'topic' ? `Change topic — ${change.group.label}` : 'Move or allocate a student'} footer={
      <><button className="btn" onClick={onClose}>Cancel</button><Button className="primary" busy={mutate.isPending} disabled={reason.trim().length < 3 || (change.kind === 'move' && (!enrollmentId || !target))} onClick={submit}>Save change</Button></>
    }>
      {mutate.error && <ErrorList error={mutate.error} />}
      <div className="notice info">The allocation is published. This change is versioned, recorded with your reason, and affected students are notified.</div>
      {change.kind === 'topic' ? (
        <Field label="Topic">{(id) => (
          <select id={id} className="select" value={topicId} onChange={(e) => setTopicId(e.target.value)}>
            <option value="">No topic</option>
            {view.topics.map((t: any) => <option key={t.id} value={t.id}>{t.title} ({t.assignedCount}{t.capacity ? `/${t.capacity}` : ''})</option>)}
          </select>
        )}</Field>
      ) : (
        <>
          <Field label="Student">{(id) => (
            <select id={id} className="select" value={enrollmentId} onChange={(e) => setEnrollmentId(e.target.value)} disabled={!!change.enrollmentId}>
              <option value="">Select a student</option>
              {allStudents.map((s) => <option key={s.enrollmentId} value={s.enrollmentId}>{s.rollNumber} — {s.name}</option>)}
            </select>
          )}</Field>
          {group ? (
            <Field label="Move to">{(id) => (
              <select id={id} className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Select a group</option>
                {view.groups.map((g: any) => <option key={g.id} value={g.id}>{g.label} ({g.members.length} members){g.topic_title ? ` — ${g.topic_title}` : ''}</option>)}
                <option value="new">New group</option>
              </select>
            )}</Field>
          ) : <p className="small muted">The student receives their own allocation; assign a topic afterwards with “Change topic”.</p>}
        </>
      )}
      <Field label="Reason" hint="Required. Recorded in the allocation history and audit log.">{(id) => <textarea id={id} className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />}</Field>
    </Dialog>
  );
}

function SnapshotDialog({ taskId, version, onClose }: { taskId: string; version: number; onClose: () => void }) {
  const q = useApi<any>(`/tasks/${taskId}/allocation/versions/${version}`);
  return (
    <Dialog open wide onClose={onClose} title={`Allocation snapshot v${version}`}>
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} /> : (
        <>
          <p className="small muted">{q.data.kind.replace('_', ' ')} · {fmtDateTime(q.data.created_at)}{q.data.reason ? ` · ${q.data.reason}` : ''}</p>
          <div className="table-wrap" style={{ maxHeight: 460 }}><table className="table">
            <thead><tr><th>Group</th><th>Topic</th><th>Members</th></tr></thead>
            <tbody>{q.data.snapshot.groups.map((g: any) => <tr key={g.id}><td>{g.label}</td><td>{g.topic_title ?? '—'}</td><td className="small">{g.members.map((m: any) => m.rollNumber).join(', ')}</td></tr>)}</tbody>
          </table></div>
        </>
      )}
    </Dialog>
  );
}
