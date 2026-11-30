import { useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useParams } from 'react-router-dom';
import { api, downloadUrl, useAction, useApi } from '../../api';
import { TYPE_LABEL, WORK, dueText, fmtBytes, fmtShort, plural } from '../../format';
import { Button, ErrorState, Errors, Loading, PageHead, Pill, Section, UploadButton, useToast } from '../../ui';

const lateRule = (t: any) =>
  t.late_policy === 'flat_percent' ? `${t.late_penalty_percent}% is deducted from late work.`
    : t.late_policy === 'percent_per_day' ? `${t.late_penalty_percent}% is deducted per day late (up to ${t.late_penalty_cap_percent}%).`
      : 'Late work is not penalised.';

export function StudentTask() {
  const { id = '' } = useParams();
  const q = useApi<any>(`/tasks/${id}`);
  if (q.isLoading) return <main className="page"><Loading /></main>;
  if (q.error) return <main className="page"><ErrorState error={q.error} retry={q.refetch} /></main>;
  const d = q.data;
  const t = d.task;
  const cutoffLater = new Date(t.final_cutoff).getTime() > new Date(t.effective_deadline).getTime();
  const extended = new Date(t.effective_deadline).getTime() !== new Date(t.original_deadline).getTime();

  return (
    <main className="page">
      <PageHead back={{ to: '/', label: 'To do' }} title={t.title} sub={`${t.subject_code} ${t.subject_name} · ${TYPE_LABEL[t.type]}`} />
      <div className="stack">
        {t.status === 'cancelled' ? <div className="note bad">This task was cancelled by your teacher.{t.cancel_reason ? ` ${t.cancel_reason}` : ''}</div>
          : t.type === 'ppt' ? <PptNext detail={d} /> : <PhysicalNext detail={d} />}

        {d.my?.mark && (
          <div className="next ok">
            <Pill tone="ok">Marks released</Pill>
            <h2>{d.my.mark.finalScore} / {t.max_marks}</h2>
            {Number(d.my.mark.penaltyPercent) > 0 && <p className="small">Includes a {d.my.mark.penaltyPercent}% late deduction (before deduction: {d.my.mark.rawScore}).</p>}
            {d.my.mark.feedback && <p style={{ marginTop: 6 }}>{d.my.mark.feedback}</p>}
          </div>
        )}

        <Section title="Details" body>
          <dl className="kv">
            <dt>Due</dt><dd>{fmtShort(t.effective_deadline)}{extended && <span className="muted"> (extended)</span>}</dd>
            {cutoffLater && <><dt>Last day for late work</dt><dd>{fmtShort(t.final_cutoff)}</dd></>}
            <dt>Marks</dt><dd>Out of {t.max_marks}</dd>
            {cutoffLater && <><dt>Late work</dt><dd>{lateRule(t)}</dd></>}
            {t.type === 'ppt' && <><dt>File</dt><dd>{t.allowed_file_types.map((x: string) => x.toUpperCase()).join(' or ')}, up to {t.max_file_size_mb} MB</dd></>}
          </dl>
          {t.description && <p className="prose">{t.description}</p>}
          {t.instructions && <p className="prose">{t.instructions}</p>}
          {d.deadlineChanges.length > 0 && <p className="small muted">Deadline extended: {d.deadlineChanges[d.deadlineChanges.length - 1].reason}</p>}
        </Section>

        {d.files.length > 0 && (
          <Section title="Files">
            <ul className="list">
              {d.files.map((f: any) => (
                <li key={f.id}>
                  <a className="item" href={downloadUrl(f.file_id)}>
                    <div className="item-main"><div className="item-title">{f.title || f.safe_name}</div><div className="item-meta">{f.kind === 'question_paper' ? 'Question paper' : f.kind === 'instructions' ? 'Instructions' : 'Reference'} · {fmtBytes(f.size_bytes)}</div></div>
                    <div className="item-side"><Download className="chevron" /></div>
                  </a>
                </li>
              ))}
            </ul>
          </Section>
        )}
      </div>
    </main>
  );
}

function PhysicalNext({ detail }: { detail: any }) {
  const t = detail.task;
  const my = detail.my;
  const c = my?.collection;
  const paper = detail.files.find((f: any) => f.kind === 'question_paper') ?? detail.files.find((f: any) => f.kind === 'instructions');
  const to = detail.crs.length ? `your class representative (${detail.crs.join(' or ')})` : 'your class representative';
  const what = t.type === 'record' ? 'record' : 'assignment';
  const w = WORK[my?.status] ?? { label: my?.status, tone: '' };
  const download = paper && <a className="btn primary" href={downloadUrl(paper.file_id)}><Download /> Question paper</a>;

  let tone = '';
  let heading = '';
  let text = '';
  switch (my?.status) {
    case 'pending': tone = 'spot'; heading = 'Hand in your work'; text = `Write your ${what} and give it to ${to}. ${dueText(t.effective_deadline, detail.now)}.`; break;
    case 'overdue': tone = 'warn'; heading = 'The deadline has passed'; text = `Hand it to ${to} as soon as possible. Late work is accepted until ${fmtShort(t.final_cutoff)}. ${lateRule(t)}`; break;
    case 'collected': tone = 'ok'; heading = 'Handed in'; text = `Your CR recorded it on ${fmtShort(c.collectedAt)}${c.isLate ? ' (after the deadline)' : ''}.${t.type === 'record' ? ' Your CR will check it next.' : ''}`; break;
    case 'verified': tone = 'ok'; heading = 'Checked'; text = `Your CR checked it on ${fmtShort(c.checkedAt)}. Your teacher will mark it.`; break;
    case 'correction_required': tone = 'warn'; heading = 'Changes needed'; text = `${c.correctionReason ?? ''} Fix it and hand it to ${to} again.`; break;
    case 'missing': tone = 'bad'; heading = 'Not handed in'; text = `The last day was ${fmtShort(t.final_cutoff)}. Talk to your teacher if you think this is wrong.`; break;
    default: heading = 'Hand in your work'; text = `Give it to ${to}.`;
  }
  return (
    <div className={`next ${tone}`}>
      <Pill tone={w.tone}>{w.label}</Pill>
      <h2>{heading}</h2>
      <p>{text}</p>
      {download && <div className="actions">{download}</div>}
    </div>
  );
}

function PptNext({ detail }: { detail: any }) {
  const t = detail.task;
  const toast = useToast();
  const g = useApi<{ group: any }>(`/tasks/${t.id}/my-group`);
  const choose = useAction((topicId: string) => api.post(`/tasks/${t.id}/topic-selection`, { topicId }), [`/tasks`]);
  const qc = useQueryClient();
  if (g.isLoading) return <div className="next"><Loading /></div>;
  const group = g.data?.group;
  const my = detail.my;
  const w = WORK[my?.status] ?? { label: my?.status, tone: '' };
  const accept = t.allowed_file_types.map((x: string) => `.${x}`).join(',');
  const fileRule = `${t.allowed_file_types.map((x: string) => x.toUpperCase()).join(' or ')}, up to ${t.max_file_size_mb} MB`;
  const afterUpload = () => {
    toast.ok('Uploaded. Your teacher can see it now.');
    qc.invalidateQueries({ predicate: (x) => typeof x.queryKey[0] === 'string' && (x.queryKey[0] as string).startsWith('/tasks') });
  };

  if (!group) {
    return (
      <div className="next">
        <Pill>{w.label}</Pill>
        <h2>Waiting for topics</h2>
        <p>Your teacher hasn’t assigned {t.ppt_mode === 'group' ? 'groups and topics' : 'topics'} yet. You’ll get a notification.</p>
      </div>
    );
  }

  const members = t.ppt_mode === 'group' && (
    <div style={{ marginTop: 14 }}>
      <div className="small muted" style={{ marginBottom: 6 }}>Group {group.label}</div>
      <div className="chips">{group.members.map((m: any) => <span key={m.roll_number} className="chip">{m.full_name}{m.is_me ? ' (you)' : ''}</span>)}</div>
    </div>
  );
  const topicLine = group.topic_title && <p style={{ marginTop: 4 }}><strong>Topic:</strong> {group.topic_title}</p>;
  const selectionOpen = t.selection_mode !== 'auto' && t.status === 'published' && group.status === 'pending'
    && (!t.selection_closes_at || new Date(detail.now) <= new Date(t.selection_closes_at));
  const open = t.status === 'published' && new Date(detail.now) <= new Date(t.final_cutoff);
  const canUpload = group.uploadsRemaining > 0 && (group.status === 'returned' || open);
  const late = new Date(detail.now) > new Date(t.effective_deadline);

  // 1. Choose a topic
  if (!group.topic_id && t.selection_mode !== 'auto') {
    return (
      <div className="next spot">
        <Pill tone="info">Choose a topic</Pill>
        <h2>{selectionOpen ? 'Pick your topic' : 'Topic selection is closed'}</h2>
        <p>{selectionOpen ? `Each topic has limited places — first come, first served.${t.selection_closes_at ? ` Choose before ${fmtShort(t.selection_closes_at)}.` : ''}` : 'Your teacher will assign a topic to you.'}</p>
        {choose.error && <div style={{ marginTop: 10 }}><Errors error={choose.error} /></div>}
        {selectionOpen && <TopicPicker topics={detail.topics} busyId={choose.isPending ? choose.variables : undefined}
          onPick={(id) => choose.mutate(id, { onSuccess: () => { toast.ok('Topic chosen'); g.refetch(); } })} />}
        {members}
      </div>
    );
  }

  // 2. Upload (or re-upload)
  let tone = 'spot';
  let heading = 'Upload your slides';
  let text = `${dueText(t.effective_deadline, detail.now)}. ${fileRule}.`;
  if (group.status === 'returned') { tone = 'warn'; heading = 'Changes requested'; text = `${group.returned_reason} Upload a corrected version by ${fmtShort(group.correction_due_at)}.`; }
  else if (group.status === 'missing') { tone = 'bad'; heading = 'Not submitted'; text = `The last day was ${fmtShort(t.final_cutoff)}.`; }
  else if (group.current_version_no > 0) {
    tone = 'ok';
    const v = group.versions[0];
    heading = group.accepted_at ? 'Submitted and accepted' : 'Submitted';
    text = `${v.safe_name} — uploaded by ${v.uploaded_by_name} on ${fmtShort(v.submitted_at)}${v.is_late ? ' (late)' : ''}.`;
  } else if (late) { tone = 'warn'; heading = 'The deadline has passed'; text = `You can still upload until ${fmtShort(t.final_cutoff)}, but it will count as late. ${lateRule(t)}`; }

  return (
    <div className={`next ${tone}`}>
      <Pill tone={w.tone}>{w.label}</Pill>
      <h2>{heading}</h2>
      <p>{text}</p>
      {topicLine}
      {selectionOpen && group.topic_id && (
        <details className="more" style={{ marginTop: 10 }}>
          <summary>Change topic</summary>
          <TopicPicker topics={detail.topics} current={group.topic_id} busyId={choose.isPending ? choose.variables : undefined}
            onPick={(id) => choose.mutate(id, { onSuccess: () => { toast.ok('Topic changed'); g.refetch(); } })} />
        </details>
      )}
      {canUpload && (
        <div className="actions">
          <UploadButton url={`/tasks/${t.id}/submissions`} accept={accept} maxMb={t.max_file_size_mb} primary={group.current_version_no === 0 || group.status === 'returned'}
            label={group.current_version_no === 0 ? 'Upload file' : group.status === 'returned' ? 'Upload corrected file' : 'Upload a new version'} onDone={afterUpload} />
          {group.current_version_no > 0 && <span className="small muted">{plural(group.uploadsRemaining, 'upload')} left</span>}
        </div>
      )}
      {members}
      {group.versions.length > 0 && (
        <details className="more" style={{ marginTop: 14 }}>
          <summary>Upload history ({group.versions.length})</summary>
          <ul className="list">
            {group.versions.map((v: any) => (
              <li key={v.version_no}>
                <a className="item" href={downloadUrl(v.file_id)}>
                  <div className="item-main"><div className="item-title">Version {v.version_no}: {v.safe_name}</div>
                    <div className="item-meta">{v.uploaded_by_name}{v.on_behalf ? ' (CR, for the group)' : ''} · {fmtShort(v.submitted_at)}{v.is_late ? ' · late' : ''} · {fmtBytes(v.size_bytes)}</div></div>
                  <Download className="chevron" />
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function TopicPicker({ topics, current, onPick, busyId }: { topics: any[]; current?: string; onPick: (id: string) => void; busyId?: string }) {
  return (
    <ul className="list" style={{ marginTop: 14 }}>
      {topics.filter((x) => x.selectable).map((x) => {
        const full = x.capacity !== null && x.assigned_count >= x.capacity && x.id !== current;
        return (
          <li key={x.id} className="item">
            <div className="item-main"><div className="item-title">{x.title}</div><div className="item-meta">{x.capacity ? `${x.assigned_count} of ${x.capacity} places taken` : `${x.assigned_count} taken`}</div></div>
            <div className="item-side">
              {x.id === current ? <Pill tone="ok">Yours</Pill> : <Button className="small" disabled={full} busy={busyId === x.id} onClick={() => onPick(x.id)} aria-label={`${full ? 'Full' : 'Choose'}: ${x.title}`}>{full ? 'Full' : 'Choose'}</Button>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
