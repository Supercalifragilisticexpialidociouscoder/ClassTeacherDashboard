import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, useApi } from '../../api';
import { useAuth } from '../../auth';
import { classShort, fromInputValue, toInputValue } from '../../format';
import { Button, ErrorState, Errors, Field, Loading, PageHead, Section, Segment, useToast } from '../../ui';

type Type = 'ppt' | 'assignment' | 'record' | 'lab';
const KINDS = ['pdf', 'pptx', 'ppt', 'docx', 'doc', 'png', 'jpg'];

interface Form {
  type: Type; classSubjectId: string; title: string; description: string; instructions: string; gradingCriteria: string; maxMarks: string;
  deadline: string; acceptLate: boolean; cutoff: string; latePolicy: string; latePct: string; lateCap: string; publishAt: string; missingPolicy: string;
  fileTypes: string[]; maxMb: string; resubmissions: string;
  mode: 'individual' | 'group'; min: string; target: string; max: string; selection: string; selectionCloses: string; remainder: string; balance: string;
}

const at = (days: number, h = 23, m = 59) => `${toInputValue(new Date(Date.now() + days * 86_400_000)).slice(0, 11)}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

function blank(type: Type, classSubjectId: string): Form {
  return {
    type, classSubjectId, title: '', description: '', instructions: '', gradingCriteria: '', maxMarks: type === 'ppt' ? '20' : '10',
    deadline: at(7), acceptLate: true, cutoff: at(9), latePolicy: 'percent_per_day', latePct: '10', lateCap: '50', publishAt: '', missingPolicy: 'none',
    fileTypes: ['pdf', 'pptx'], maxMb: '25', resubmissions: '1',
    mode: 'individual', min: '3', target: '4', max: '5', selection: 'auto', selectionCloses: '', remainder: 'distribute', balance: 'even',
  };
}

function fromTask(t: any): Form {
  return {
    type: t.type, classSubjectId: t.class_subject_id, title: t.title, description: t.description, instructions: t.instructions, gradingCriteria: t.grading_criteria,
    maxMarks: String(t.max_marks), deadline: toInputValue(t.original_deadline), acceptLate: new Date(t.final_cutoff).getTime() > new Date(t.original_deadline).getTime(),
    cutoff: toInputValue(t.final_cutoff), latePolicy: t.late_policy, latePct: String(t.late_penalty_percent), lateCap: String(t.late_penalty_cap_percent),
    publishAt: toInputValue(t.publish_at), missingPolicy: t.missing_policy, fileTypes: t.allowed_file_types.length ? t.allowed_file_types : ['pdf', 'pptx'],
    maxMb: String(t.max_file_size_mb), resubmissions: String(t.max_resubmissions), mode: t.ppt_mode ?? 'individual', min: String(t.group_min_size ?? 3),
    target: String(t.group_target_size ?? 4), max: String(t.group_max_size ?? 5), selection: t.selection_mode ?? 'auto', selectionCloses: toInputValue(t.selection_closes_at),
    remainder: t.remainder_policy ?? 'distribute', balance: t.balance_policy ?? 'even',
  };
}

export function TaskEditor() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { me } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const teaching = me?.scopes.teaching ?? [];
  const existing = useApi<any>(id ? `/tasks/${id}` : null);
  const [f, setF] = useState<Form | null>(id ? null : blank((params.get('type') as Type) || 'assignment', params.get('classSubjectId') ?? teaching[0]?.classSubjectId ?? ''));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (existing.data && !f) setF(fromTask(existing.data.task)); }, [existing.data, f]);

  if (id && existing.error) return <main className="page"><ErrorState error={existing.error} /></main>;
  if (!f) return <main className="page"><Loading /></main>;
  if (!id && !teaching.length) return <main className="page"><ErrorState error={{ status: 403 }} /></main>;
  const task = existing.data?.task;
  const published = !!task && task.status !== 'draft';
  const allocationLocked = !!existing.data?.allocationPublished;
  const set = (patch: Partial<Form>) => setF({ ...f, ...patch });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const deadline = fromInputValue(f.deadline);
    const finalCutoff = f.acceptLate ? fromInputValue(f.cutoff) : deadline;
    if (!deadline || !finalCutoff) { setError(new Error('Choose a valid due date')); return; }
    // After publication the server locks deadlines and late rules; resend the stored values exactly.
    const dates = published
      ? { publishAt: task.publish_at, deadline: task.original_deadline, finalCutoff: task.final_cutoff, latePolicy: task.late_policy,
          latePenaltyPercent: Number(task.late_penalty_percent), latePenaltyCapPercent: Number(task.late_penalty_cap_percent), missingPolicy: task.missing_policy }
      : { publishAt: f.publishAt ? fromInputValue(f.publishAt) : null, deadline, finalCutoff, latePolicy: f.acceptLate ? f.latePolicy : 'no_penalty',
          latePenaltyPercent: Number(f.latePct) || 0, latePenaltyCapPercent: Number(f.lateCap) || 100, missingPolicy: f.missingPolicy };
    const body: any = {
      title: f.title.trim(), description: f.description, instructions: f.instructions, gradingCriteria: f.gradingCriteria, maxMarks: Number(f.maxMarks), ...dates,
      allowedFileTypes: f.fileTypes, maxFileSizeMb: Number(f.maxMb), maxResubmissions: Number(f.resubmissions),
    };
    if (f.type === 'ppt') {
      body.ppt = {
        mode: f.mode, selectionMode: f.selection, remainderPolicy: f.remainder, balancePolicy: f.balance,
        ...(f.mode === 'group' ? { groupMinSize: Number(f.min), groupTargetSize: Number(f.target), groupMaxSize: Number(f.max) } : {}),
        selectionClosesAt: f.selection !== 'auto' && f.selectionCloses ? fromInputValue(f.selectionCloses) : null,
      };
    }
    setBusy(true);
    try {
      if (id) {
        await api.put(`/tasks/${id}`, { ...body, version: task.version });
        toast.ok('Saved');
        navigate(`/manage/${id}`);
      } else {
        const r = await api.post('/tasks', { ...body, classSubjectId: f.classSubjectId, type: f.type });
        toast.ok('Draft saved. Students can’t see it until you publish.');
        navigate(`/manage/${r.id}${f.type === 'lab' ? '/steps' : ''}`);
      }
    } catch (err) {
      setError(err);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setBusy(false);
    }
  };

  const types: [Type, string, string][] = [
    ['assignment', 'Assignment', 'Question paper; students hand in on paper'],
    ['record', 'Record', 'Lab/observation record; the CR collects and checks'],
    ['ppt', 'Presentation', 'Topics are assigned; students upload slides'],
    ['lab', 'Lab practical', 'Steps with screenshots; you verify each one'],
  ];

  return (
    <main className="page">
      <PageHead back={{ to: id ? `/manage/${id}` : '/', label: id ? 'Back to task' : 'Teaching' }} title={id ? 'Edit task' : 'New task'} />
      <form onSubmit={submit} className="stack" noValidate>
        <Errors error={error} />

        {!id && (
          <Section title="What kind of work?" body>
            <div className="choices" role="radiogroup">
              {types.map(([v, t, d]) => (
                <label key={v} className={`choice ${f.type === v ? 'on' : ''}`}>
                  <input type="radio" name="type" checked={f.type === v} onChange={() => set({ type: v, maxMarks: v === 'ppt' ? '20' : '10' })} />
                  <div className="t">{t}</div><div className="d">{d}</div>
                </label>
              ))}
            </div>
            <Field label="Subject">{(fid) => (
              <select id={fid} className="select" value={f.classSubjectId} onChange={(e) => set({ classSubjectId: e.target.value })}>
                {teaching.map((t) => <option key={t.classSubjectId} value={t.classSubjectId}>{t.subjectCode} {t.subjectName} — {classShort(t.classLabel)}</option>)}
              </select>
            )}</Field>
          </Section>
        )}

        <Section title="Details" body>
          <Field label="Title">{(fid) => <input id={fid} className="input" value={f.title} onChange={(e) => set({ title: e.target.value })} maxLength={200} placeholder={f.type === 'ppt' ? 'e.g. Seminar on network protocols' : f.type === 'lab' ? 'e.g. Operating Systems Lab — Practical 02' : 'e.g. Assignment 2: Normalisation'} />}</Field>
          <Field label="Instructions for students">{(fid) => <textarea id={fid} className="textarea" value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={5000} />}</Field>
          <div className="grid-2">
            <Field label="Marks out of" hint="Only teachers see marks.">{(fid) => <input id={fid} className="input" type="number" min={1} max={1000} value={f.maxMarks} onChange={(e) => set({ maxMarks: e.target.value })} />}</Field>
            <Field label="Due" hint={published ? 'Use “Extend deadline” on the task to change it.' : undefined}>{(fid) => <input id={fid} className="input" type="datetime-local" value={f.deadline} disabled={published} onChange={(e) => set({ deadline: e.target.value })} />}</Field>
          </div>
        </Section>

        <Section title="Late work" body>
          {published && <div className="note">Late rules are fixed once students can see the task.</div>}
          <fieldset disabled={published} style={{ border: 0, padding: 0, margin: 0 }} className="form">
            <label className="check"><input type="checkbox" checked={f.acceptLate} onChange={(e) => set({ acceptLate: e.target.checked })} /> Accept late work</label>
            {f.acceptLate && (
              <div className="grid-2">
                <Field label="Until">{(fid) => <input id={fid} className="input" type="datetime-local" value={f.cutoff} onChange={(e) => set({ cutoff: e.target.value })} />}</Field>
                <Field label="Deduction">{(fid) => (
                  <select id={fid} className="select" value={f.latePolicy} onChange={(e) => set({ latePolicy: e.target.value })}>
                    <option value="no_penalty">No deduction</option>
                    <option value="percent_per_day">A percentage per day late</option>
                    <option value="flat_percent">A fixed percentage</option>
                  </select>
                )}</Field>
                {f.latePolicy !== 'no_penalty' && <Field label={f.latePolicy === 'flat_percent' ? 'Deduct (%)' : 'Deduct per day (%)'}>{(fid) => <input id={fid} className="input" type="number" min={0} max={100} value={f.latePct} onChange={(e) => set({ latePct: e.target.value })} />}</Field>}
                {f.latePolicy === 'percent_per_day' && <Field label="But no more than (%)">{(fid) => <input id={fid} className="input" type="number" min={0} max={100} value={f.lateCap} onChange={(e) => set({ lateCap: e.target.value })} />}</Field>}
              </div>
            )}
          </fieldset>
        </Section>

        {f.type === 'lab' && !id && <div className="note">Next you’ll add the steps — what to do and the output to expect. Students attach a screenshot to each step and you verify them.</div>}

        {f.type === 'ppt' && (
          <Section title="Presentation" body>
            {allocationLocked && <div className="note">Topics are already assigned, so these settings can’t change.</div>}
            <fieldset disabled={allocationLocked} style={{ border: 0, padding: 0, margin: 0 }} className="form">
              <Segment<'individual' | 'group'> label="Presentation mode" value={f.mode} onChange={(mode) => set({ mode })} options={[['individual', 'Each student presents'], ['group', 'Groups']]} />
              {f.mode === 'group' && (
                <div className="grid-3">
                  <Field label="Smallest group">{(fid) => <input id={fid} className="input" type="number" min={1} max={50} value={f.min} onChange={(e) => set({ min: e.target.value })} />}</Field>
                  <Field label="Usual size">{(fid) => <input id={fid} className="input" type="number" min={1} max={50} value={f.target} onChange={(e) => set({ target: e.target.value })} />}</Field>
                  <Field label="Largest group">{(fid) => <input id={fid} className="input" type="number" min={1} max={50} value={f.max} onChange={(e) => set({ max: e.target.value })} />}</Field>
                </div>
              )}
              <Field label="How do students get topics?">{(fid) => (
                <select id={fid} className="select" value={f.selection} onChange={(e) => set({ selection: e.target.value })}>
                  <option value="auto">Assigned at random</option>
                  <option value="student_choice">Students pick (limited places per topic)</option>
                  <option value="hybrid">Students pick; leftovers assigned at random</option>
                </select>
              )}</Field>
              {f.selection !== 'auto' && <Field label="Picking closes">{(fid) => <input id={fid} className="input" type="datetime-local" value={f.selectionCloses} onChange={(e) => set({ selectionCloses: e.target.value })} />}</Field>}
            </fieldset>
            <p className="small muted">You’ll add the topic list on the next screen.</p>
          </Section>
        )}

        <Section body>
          <details className="more">
            <summary>More options</summary>
            <div className="form">
              {!published && <Field label="Publish automatically on" hint="Leave empty to publish yourself.">{(fid) => <input id={fid} className="input" type="datetime-local" value={f.publishAt} onChange={(e) => set({ publishAt: e.target.value })} />}</Field>}
              {!published && (
                <Field label="If nothing is handed in by the last day">{(fid) => (
                  <select id={fid} className="select" value={f.missingPolicy} onChange={(e) => set({ missingPolicy: e.target.value })}>
                    <option value="none">Just mark it as missing</option>
                    <option value="propose_zero">Suggest 0 marks (you confirm before it counts)</option>
                  </select>
                )}</Field>
              )}
              <Field label="How it will be marked (optional)">{(fid) => <textarea id={fid} className="textarea" value={f.gradingCriteria} onChange={(e) => set({ gradingCriteria: e.target.value })} maxLength={5000} />}</Field>
              {f.type === 'ppt' && (
                <>
                  <div className="field"><span className="label">File types students can upload</span>
                    <div className="chips">{KINDS.map((k) => (
                      <label key={k} className="chip check"><input type="checkbox" checked={f.fileTypes.includes(k)} onChange={(e) => set({ fileTypes: e.target.checked ? [...f.fileTypes, k] : f.fileTypes.filter((x) => x !== k) })} />{k.toUpperCase()}</label>
                    ))}</div>
                  </div>
                  <div className="grid-2">
                    <Field label="Largest file (MB)">{(fid) => <input id={fid} className="input" type="number" min={1} max={500} value={f.maxMb} onChange={(e) => set({ maxMb: e.target.value })} />}</Field>
                    <Field label="Extra uploads allowed" hint="After the first upload.">{(fid) => <input id={fid} className="input" type="number" min={0} max={20} value={f.resubmissions} onChange={(e) => set({ resubmissions: e.target.value })} />}</Field>
                  </div>
                  {f.mode === 'group' && !allocationLocked && (
                    <Field label="If the class doesn’t split evenly">{(fid) => (
                      <select id={fid} className="select" value={f.remainder} onChange={(e) => set({ remainder: e.target.value })}>
                        <option value="distribute">Make some groups one bigger or smaller</option>
                        <option value="separate_group">Put the extra students in one smaller group</option>
                        <option value="teacher_manual">Leave them for me to place</option>
                      </select>
                    )}</Field>
                  )}
                  {f.selection === 'auto' && !allocationLocked && (
                    <Field label="Spreading topics">{(fid) => (
                      <select id={fid} className="select" value={f.balance} onChange={(e) => set({ balance: e.target.value })}>
                        <option value="even">Evenly (each topic used about the same number of times)</option>
                        <option value="random">Completely random</option>
                      </select>
                    )}</Field>
                  )}
                </>
              )}
            </div>
          </details>
        </Section>

        <div className="actions">
          <Button className="primary" type="submit" busy={busy} disabled={!f.title.trim() || !f.classSubjectId}>{id ? 'Save' : 'Save draft'}</Button>
          <button type="button" className="btn quiet" onClick={() => navigate(-1)}>Cancel</button>
        </div>
      </form>
    </main>
  );
}
