import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useAction, useApi } from '../../api';
import { WORK, fmtShort, plural } from '../../format';
import { Button, Confirm, Dialog, Empty, ErrorState, Errors, Field, Loading, Pill, Section, useToast } from '../../ui';

interface Member { enrollmentId: string; rollNumber: string; name: string }

export function TopicsStep({ detail }: { detail: any }) {
  const t = detail.task;
  const q = useApi<any>(`/tasks/${t.id}/allocation`);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const v = q.data;
  if (v.published) return <Published detail={detail} view={v} />;
  if (!detail.perms.manage) return <Section><Empty title="Topics haven’t been assigned yet" /></Section>;
  return v.draft ? <Draft detail={detail} view={v} /> : <Start detail={detail} view={v} />;
}

function summary(view: any, t: any) {
  const n = view.rosterSize;
  const topics = plural(view.topics.length, 'topic');
  if (view.config.mode === 'individual') {
    return view.selectionMode === 'auto' ? `${n} students, ${topics}. Each student gets one topic at random, spread evenly.` : `${n} students, ${topics}. Each student picks a topic.`;
  }
  const plan = view.policyAnalysis?.find((p: any) => p.policy === view.config.remainderPolicy);
  const groups = plan?.feasible ? `${plan.summary}` : '';
  return `${n} students in groups of about ${t.group_target_size} → ${groups}. ${view.selectionMode === 'auto' ? 'Topics are assigned at random.' : 'Each group then picks a topic.'}`;
}

function Start({ detail, view }: { detail: any; view: any }) {
  const t = detail.task;
  const toast = useToast();
  const create = useAction(() => api.post(`/tasks/${t.id}/allocation/draft`, {}), ['/tasks']);
  const plan = view.policyAnalysis?.find((p: any) => p.policy === view.config.remainderPolicy);
  const blocked = (plan && !plan.feasible) || (view.selectionMode === 'auto' && view.topics.length === 0);
  return (
    <div className="next">
      <h2>{view.config.mode === 'group' ? 'Make groups' : 'Assign topics'}</h2>
      <p>{summary(view, t)}</p>
      {plan && !plan.feasible && <div className="note warn" style={{ marginTop: 10 }}>{plan.explanation} <Link to={`/manage/${t.id}/edit`}>Change group sizes</Link></div>}
      {view.selectionMode === 'auto' && view.topics.length === 0 && <div className="note warn" style={{ marginTop: 10 }}>Add topics first. <Link to={`/manage/${t.id}/setup`}>Go to Set up</Link></div>}
      <Errors error={create.error} />
      <div className="actions">
        <Button className="primary" disabled={blocked} busy={create.isPending} onClick={() => create.mutate(undefined, { onSuccess: () => toast.ok('Preview ready') })}>Create preview</Button>
      </div>
      <p className="small muted" style={{ marginTop: 10 }}>Students won’t see anything until you publish the preview.</p>
    </div>
  );
}

function Draft({ detail, view }: { detail: any; view: any }) {
  const t = detail.task;
  const toast = useToast();
  const inv = ['/tasks'];
  const regen = useAction(() => api.post(`/tasks/${t.id}/allocation/draft`, {}), inv);
  const discard = useAction(() => api.del(`/tasks/${t.id}/allocation/draft`), inv);
  const edit = useAction((op: any) => api.patch(`/tasks/${t.id}/allocation/draft`, op), inv);
  const [accept, setAccept] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [moving, setMoving] = useState<{ member: Member; from: string | null } | null>(null);
  const publish = useAction(() => api.post(`/tasks/${t.id}/allocation/publish`, { acceptExceptions: accept }), inv);
  const d = view.draft;
  const group = view.config.mode === 'group';
  const placed = d.groups.reduce((n: number, g: any) => n + g.members.length, 0);
  const exceptions: any[] = d.validation.exceptions;
  const blockers: string[] = d.blockers.filter((b: string) => !b.includes('size range'));
  const exByKey = new Map(exceptions.map((e) => [e.groupKey, e]));
  const topicTitle = new Map(view.topics.map((x: any) => [x.id, x.title]));
  const unused = d.validation.unusedTopicIds.length;

  const topicSelect = (g: any) => (
    <select className="select" style={{ minHeight: 34, padding: '4px 8px' }} value={g.topicId ?? ''} disabled={edit.isPending} aria-label={`Topic for ${g.label}`}
      onChange={(e) => edit.mutate({ op: 'setTopic', groupKey: g.key, topicId: e.target.value || null })}>
      <option value="">{t.selection_mode === 'auto' ? 'Choose a topic' : 'Students will pick'}</option>
      {view.topics.map((x: any) => <option key={x.id} value={x.id}>{x.title}</option>)}
    </select>
  );

  return (
    <div className="stack">
      <div className="next">
        <Pill>Preview — students can’t see this</Pill>
        <h2>{group ? plural(d.groups.length, 'group') : plural(d.groups.length, 'student')}, {placed} of {view.rosterSize} students placed</h2>
        <p>{unused > 0 && view.selectionMode === 'auto' ? `${plural(unused, 'topic')} not used (more topics than ${group ? 'groups' : 'students'}). ` : ''}Change anything below, then publish.</p>
        {d.stale && <div className="note warn" style={{ marginTop: 10 }}>The class list changed since this preview was made. Shuffle again so nobody is left out.</div>}
        {blockers.length > 0 && <div className="note bad" style={{ marginTop: 10 }}><strong>Fix before publishing:</strong><ul>{blockers.map((b) => <li key={b}>{b}</li>)}</ul></div>}
        {exceptions.length > 0 && (
          <label className="check" style={{ marginTop: 12 }}>
            <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
            <span>{plural(exceptions.length, 'group')} outside the size you set ({exceptions.map((e) => e.label).join(', ')}). Publish anyway.</span>
          </label>
        )}
        <Errors error={regen.error ?? edit.error ?? publish.error} />
        {t.status === 'draft' && <div className="note" style={{ marginTop: 10 }}>The task itself is still a draft. <Link to={`/manage/${t.id}/setup`}>Publish it in Set up</Link>, then publish these topics.</div>}
        <div className="actions">
          <Button className="primary" disabled={t.status !== 'published' || blockers.length > 0 || (exceptions.length > 0 && !accept)} onClick={() => setConfirm(true)}>Publish to students</Button>
          <Button busy={regen.isPending} onClick={() => regen.mutate(undefined, { onSuccess: () => toast.ok('Shuffled') })}>Shuffle again</Button>
          <button className="btn quiet" onClick={() => discard.mutate(undefined, { onSuccess: () => toast.ok('Preview discarded') })}>Discard</button>
        </div>
      </div>

      {d.unassigned.length > 0 && (
        <Section title="Not in a group yet" count={d.unassigned.length}>
          <div className="section-body chips">
            {d.unassigned.map((m: Member) => <button key={m.enrollmentId} className="chip" style={{ border: 0, cursor: 'pointer' }} onClick={() => setMoving({ member: m, from: null })}>{m.name} · {m.rollNumber}</button>)}
          </div>
        </Section>
      )}

      <Section title={group ? 'Groups' : 'Topics'}>
        <ul className="list">
          {d.groups.map((g: any) => (
            <li key={g.key} className="item wrap" style={{ alignItems: 'flex-start' }}>
              <div className="item-main">
                {group ? (
                  <>
                    <div className="item-title">{g.label}{exByKey.get(g.key) && <span className="pill warn" style={{ marginLeft: 8 }}>{g.members.length} students</span>}</div>
                    <div className="chips" style={{ marginTop: 6 }}>
                      {g.members.map((m: Member) => <button key={m.enrollmentId} className="chip" style={{ border: 0, cursor: 'pointer' }} title="Move to another group" onClick={() => setMoving({ member: m, from: g.key })}>{m.name}</button>)}
                      {g.members.length === 0 && <button className="btn small quiet" onClick={() => edit.mutate({ op: 'removeGroup', groupKey: g.key })}>Remove empty group</button>}
                    </div>
                  </>
                ) : (
                  <><div className="item-title">{g.members[0]?.name}</div><div className="item-meta">{g.members[0]?.rollNumber}</div></>
                )}
              </div>
              <div className="item-side" style={{ minWidth: 200 }}>{topicSelect(g)}</div>
            </li>
          ))}
        </ul>
        {group && <div style={{ marginTop: 12 }}><button className="btn small" onClick={() => edit.mutate({ op: 'addGroup' })}>Add an empty group</button></div>}
      </Section>

      {moving && (
        <Dialog open onClose={() => setMoving(null)} title={`Move ${moving.member.name}`}>
          <ul className="list">
            {d.groups.filter((g: any) => g.key !== moving.from).map((g: any) => (
              <li key={g.key}>
                <button className="item" onClick={() => { edit.mutate({ op: 'move', enrollmentId: moving.member.enrollmentId, toGroupKey: g.key }); setMoving(null); }}>
                  <div className="item-main"><div className="item-title">{g.label}</div><div className="item-meta">{plural(g.members.length, 'student')}{g.topicId ? ` · ${topicTitle.get(g.topicId)}` : ''}</div></div>
                </button>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
      <Confirm open={confirm} onClose={() => setConfirm(false)} title="Publish to students?" confirm="Publish" busy={publish.isPending}
        text={`Every student will see their ${group ? 'group and ' : ''}${view.selectionMode === 'auto' ? 'topic' : 'group, and can start picking a topic'}. After this, any change needs a reason and students are told about it.`}
        onConfirm={() => publish.mutate(undefined, { onSuccess: () => { setConfirm(false); toast.ok('Published'); }, onError: () => setConfirm(false) })} />
    </div>
  );
}

function Published({ detail, view }: { detail: any; view: any }) {
  const t = detail.task;
  const toast = useToast();
  const manage = detail.perms.manage && t.status === 'published';
  const autoFill = useAction(() => api.post(`/tasks/${t.id}/allocation/auto-fill`), ['/tasks']);
  const [change, setChange] = useState<null | { kind: 'topic'; group: any } | { kind: 'move'; member?: Member }>(null);
  const group = view.config.mode === 'group';
  const noTopic = view.groups.filter((g: any) => !g.topic_id).length;

  return (
    <div className="stack">
      <div className="next ok">
        <Pill tone="ok">Published</Pill>
        <h2>{group ? plural(view.groups.length, 'group') : plural(view.groups.length, 'student')}{noTopic ? `, ${noTopic} still without a topic` : ', everyone has a topic'}</h2>
        {t.selection_mode !== 'auto' && noTopic > 0 && <p>{t.selection_closes_at ? `Picking closes ${fmtShort(t.selection_closes_at)}. ` : ''}You can assign the rest at random at any time.</p>}
        {manage && (
          <div className="actions">
            {noTopic > 0 && <Button className="primary" busy={autoFill.isPending} onClick={() => autoFill.mutate(undefined, { onSuccess: (r: any) => toast.ok(`Assigned ${plural(r.assigned, 'topic')}`), onError: toast.error })}>Assign remaining topics</Button>}
            {group && <button className="btn" onClick={() => setChange({ kind: 'move' })}>Move a student</button>}
          </div>
        )}
      </div>
      {view.unallocated.length > 0 && (
        <div className="note warn">
          <strong>{plural(view.unallocated.length, 'student')} joined later and {view.unallocated.length === 1 ? 'has' : 'have'} no topic:</strong>{' '}
          {view.unallocated.map((s: Member) => s.name).join(', ')}
          {manage && <div style={{ marginTop: 8 }}>{view.unallocated.map((s: Member) => <button key={s.enrollmentId} className="btn small" style={{ marginRight: 6 }} onClick={() => setChange({ kind: 'move', member: s })}>Place {s.name.split(' ')[0]}</button>)}</div>}
        </div>
      )}
      <Section title={group ? 'Groups' : 'Students'}>
        <ul className="list">
          {view.groups.map((g: any) => {
            const w = WORK[g.submission_status === 'pending' ? 'pending' : g.submission_status] ?? { label: g.submission_status, tone: '' };
            return (
              <li key={g.id} className="item wrap">
                <div className="item-main">
                  <div className="item-title">{group ? `${g.label} · ` : ''}{g.topic_title ?? <span className="muted">No topic yet</span>}</div>
                  <div className="item-meta">{g.members.map((m: any) => m.name).join(', ')}</div>
                </div>
                <div className="item-side">
                  <Pill tone={w.tone}>{g.submission_status === 'pending' ? 'Not uploaded' : w.label}</Pill>
                  {manage && <button className="btn small" onClick={() => setChange({ kind: 'topic', group: g })}>Change topic</button>}
                </div>
              </li>
            );
          })}
        </ul>
      </Section>
      {view.versions.length > 1 && (
        <Section title="Changes after publishing" body>
          {view.versions.filter((v: any) => v.kind !== 'initial').map((v: any) => (
            <div key={v.version_no} className="small"><strong>{fmtShort(v.created_at)}</strong> · {v.created_by_name ?? 'System'}: {v.reason}</div>
          ))}
        </Section>
      )}
      {change && <ChangeDialog task={t} view={view} change={change} onClose={() => setChange(null)} />}
    </div>
  );
}

function ChangeDialog({ task, view, change, onClose }: { task: any; view: any; change: any; onClose: () => void }) {
  const toast = useToast();
  const group = view.config.mode === 'group';
  const everyone: Member[] = [...view.groups.flatMap((g: any) => g.members), ...view.unallocated];
  const [student, setStudent] = useState<string>(change.member?.enrollmentId ?? '');
  const [target, setTarget] = useState<string>(group ? '' : 'new');
  const [topic, setTopic] = useState<string>(change.group?.topic_id ?? '');
  const [reason, setReason] = useState('');
  const save = useAction((body: any) => api.post(`/tasks/${task.id}/allocation/changes`, body), ['/tasks']);
  const body = change.kind === 'topic'
    ? { change: { op: 'setTopic', groupId: change.group.id, topicId: topic || null }, reason }
    : { change: { op: 'move', enrollmentId: student, toGroupId: target }, reason };
  const ok = reason.trim().length >= 3 && (change.kind === 'topic' || (student && target));
  return (
    <Dialog open onClose={onClose} title={change.kind === 'topic' ? 'Change topic' : 'Move a student'} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <Button className="primary" busy={save.isPending} disabled={!ok} onClick={() => save.mutate(body, { onSuccess: (r: any) => { toast.ok('Saved. The students were told.'); r.warnings?.forEach((w: string) => toast.error(w)); onClose(); } })}>Save</Button>
    </>}>
      <Errors error={save.error} />
      {change.kind === 'topic' ? (
        <Field label={group ? `Topic for ${change.group.label}` : `Topic for ${change.group.members[0]?.name}`}>{(id) => (
          <select id={id} className="select" value={topic} onChange={(e) => setTopic(e.target.value)}>
            <option value="">No topic</option>
            {view.topics.map((x: any) => <option key={x.id} value={x.id}>{x.title}{x.capacity ? ` (${x.assignedCount}/${x.capacity})` : ''}</option>)}
          </select>
        )}</Field>
      ) : (
        <>
          <Field label="Student">{(id) => (
            <select id={id} className="select" value={student} disabled={!!change.member} onChange={(e) => setStudent(e.target.value)}>
              <option value="">Choose a student</option>
              {everyone.map((s) => <option key={s.enrollmentId} value={s.enrollmentId}>{s.name} · {s.rollNumber}</option>)}
            </select>
          )}</Field>
          {group && (
            <Field label="Move to">{(id) => (
              <select id={id} className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Choose a group</option>
                {view.groups.map((g: any) => <option key={g.id} value={g.id}>{g.label} ({g.members.length}){g.topic_title ? ` — ${g.topic_title}` : ''}</option>)}
                <option value="new">A new group</option>
              </select>
            )}</Field>
          )}
        </>
      )}
      <Field label="Reason" hint="Kept in the history; the students are notified.">{(id) => <textarea id={id} className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
    </Dialog>
  );
}
