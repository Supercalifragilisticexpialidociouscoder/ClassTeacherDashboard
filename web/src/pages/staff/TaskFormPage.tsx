import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, useApi } from '../../api';
import { useAuth } from '../../auth';
import { Button, ErrorList, ErrorState, Field, Loading, PageHeader, useToast } from '../../components/ui';
import { fromInputValue, getAcademicTimezone, toInputValue } from '../../format';

const KINDS = ['pdf', 'pptx', 'ppt', 'docx', 'doc', 'png', 'jpg'];

interface Form {
  classSubjectId: string; type: 'ppt' | 'assignment' | 'record'; title: string; description: string; instructions: string; gradingCriteria: string;
  maxMarks: string; publishAt: string; deadline: string; finalCutoff: string; noLate: boolean; latePolicy: string; latePenaltyPercent: string; latePenaltyCapPercent: string;
  missingPolicy: string; allowedFileTypes: string[]; maxFileSizeMb: string; maxResubmissions: string;
  pptMode: 'individual' | 'group'; selectionMode: string; groupMinSize: string; groupTargetSize: string; groupMaxSize: string; remainderPolicy: string; balancePolicy: string; selectionClosesAt: string;
}

const inDays = (d: number, h = 23, m = 59) => { const x = new Date(Date.now() + d * 86_400_000); return toInputValue(x).slice(0, 11) + `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };

const blank = (type: Form['type'], classSubjectId: string): Form => ({
  classSubjectId, type, title: '', description: '', instructions: '', gradingCriteria: '', maxMarks: type === 'ppt' ? '20' : '10',
  publishAt: '', deadline: inDays(7), finalCutoff: inDays(9), noLate: false, latePolicy: 'percent_per_day', latePenaltyPercent: '10', latePenaltyCapPercent: '50',
  missingPolicy: 'none', allowedFileTypes: ['pdf', 'pptx'], maxFileSizeMb: '25', maxResubmissions: '1',
  pptMode: 'individual', selectionMode: 'auto', groupMinSize: '3', groupTargetSize: '4', groupMaxSize: '5', remainderPolicy: 'distribute', balancePolicy: 'even', selectionClosesAt: '',
});

function fromTask(t: any): Form {
  return {
    classSubjectId: t.class_subject_id, type: t.type, title: t.title, description: t.description, instructions: t.instructions, gradingCriteria: t.grading_criteria,
    maxMarks: String(t.max_marks), publishAt: toInputValue(t.publish_at), deadline: toInputValue(t.original_deadline), finalCutoff: toInputValue(t.final_cutoff),
    noLate: new Date(t.final_cutoff).getTime() === new Date(t.original_deadline).getTime(), latePolicy: t.late_policy, latePenaltyPercent: String(t.late_penalty_percent),
    latePenaltyCapPercent: String(t.late_penalty_cap_percent), missingPolicy: t.missing_policy, allowedFileTypes: t.allowed_file_types.length ? t.allowed_file_types : ['pdf', 'pptx'],
    maxFileSizeMb: String(t.max_file_size_mb), maxResubmissions: String(t.max_resubmissions),
    pptMode: t.ppt_mode ?? 'individual', selectionMode: t.selection_mode ?? 'auto', groupMinSize: String(t.group_min_size ?? 3), groupTargetSize: String(t.group_target_size ?? 4),
    groupMaxSize: String(t.group_max_size ?? 5), remainderPolicy: t.remainder_policy ?? 'distribute', balancePolicy: t.balance_policy ?? 'even', selectionClosesAt: toInputValue(t.selection_closes_at),
  };
}

export function TaskFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { me } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const existing = useApi<any>(id ? `/tasks/${id}` : null);
  const teaching = me?.scopes.teaching ?? [];
  const [form, setForm] = useState<Form | null>(id ? null : blank((params.get('type') as Form['type']) || 'ppt', params.get('classSubjectId') ?? teaching[0]?.classSubjectId ?? ''));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (existing.data && !form) setForm(fromTask(existing.data.task)); }, [existing.data, form]);

  if (id && existing.isLoading) return <Loading />;
  if (id && existing.error) return <ErrorState error={existing.error} />;
  if (!form) return <Loading />;
  if (!id && !teaching.length) return <div className="empty"><h3>No subjects assigned</h3><p>You need a subject–class assignment before creating tasks. Ask your class teacher or the administrator.</p></div>;

  const task = existing.data?.task;
  const published = !!task && task.status !== 'draft';
  const locked = existing.data?.allocationPublished;
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f!, ...patch }));
  const tz = getAcademicTimezone();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const deadline = fromInputValue(form.deadline);
    const finalCutoff = form.noLate ? deadline : fromInputValue(form.finalCutoff);
    if (!deadline || !finalCutoff) { setError(new Error('Enter a valid deadline and final cutoff')); return; }
    // Once published, deadline and late-policy fields are locked server-side; resend the stored
    // values exactly (the inputs only have minute precision).
    const lockedFields = published
      ? { publishAt: task.publish_at, deadline: task.original_deadline, finalCutoff: task.final_cutoff, latePolicy: task.late_policy,
          latePenaltyPercent: Number(task.late_penalty_percent), latePenaltyCapPercent: Number(task.late_penalty_cap_percent), missingPolicy: task.missing_policy }
      : { publishAt: form.publishAt ? fromInputValue(form.publishAt) : null, deadline, finalCutoff, latePolicy: form.latePolicy,
          latePenaltyPercent: Number(form.latePenaltyPercent), latePenaltyCapPercent: Number(form.latePenaltyCapPercent), missingPolicy: form.missingPolicy };
    const body: any = {
      title: form.title, description: form.description, instructions: form.instructions, gradingCriteria: form.gradingCriteria, maxMarks: Number(form.maxMarks),
      ...lockedFields,
      allowedFileTypes: form.allowedFileTypes, maxFileSizeMb: Number(form.maxFileSizeMb), maxResubmissions: Number(form.maxResubmissions),
    };
    if (form.type === 'ppt') {
      body.ppt = {
        mode: form.pptMode, selectionMode: form.selectionMode, remainderPolicy: form.remainderPolicy, balancePolicy: form.balancePolicy,
        ...(form.pptMode === 'group' ? { groupMinSize: Number(form.groupMinSize), groupTargetSize: Number(form.groupTargetSize), groupMaxSize: Number(form.groupMaxSize) } : {}),
        selectionClosesAt: form.selectionMode !== 'auto' && form.selectionClosesAt ? fromInputValue(form.selectionClosesAt) : null,
      };
    }
    setBusy(true);
    try {
      if (id) {
        await api.put(`/tasks/${id}`, { ...body, version: task.version });
        toast.success('Task saved');
        navigate(`/tasks/${id}`);
      } else {
        const r = await api.post('/tasks', { ...body, classSubjectId: form.classSubjectId, type: form.type });
        toast.success('Draft created. Add files or topics, then publish.');
        navigate(r && form.type === 'ppt' ? `/tasks/${r.id}/allocation` : `/tasks/${r.id}`);
      }
    } catch (err) {
      setError(err);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader crumbs={<Link to="/tasks">Tasks</Link>} title={id ? `Edit: ${task.title}` : 'New task'}
        sub={published ? 'This task is published: deadlines and the late policy are locked (use Deadlines → Extend). Descriptive fields and file rules can still change.' : `Times are entered in the academic timezone (${tz}).`} />
      <form onSubmit={submit} className="stack" style={{ maxWidth: 960 }} noValidate>
        {error ? <ErrorList error={error} /> : null}
        <fieldset>
          <legend>What</legend>
          <div className="form-grid">
            <Field label="Subject and class">{(fid) => (
              <select id={fid} className="select" value={form.classSubjectId} onChange={(e) => set({ classSubjectId: e.target.value })} disabled={!!id} required>
                {teaching.map((t) => <option key={t.classSubjectId} value={t.classSubjectId}>{t.subjectCode} {t.subjectName} — {t.classLabel}</option>)}
              </select>
            )}</Field>
            <Field label="Task type">{(fid) => (
              <select id={fid} className="select" value={form.type} onChange={(e) => set({ type: e.target.value as Form['type'] })} disabled={!!id}>
                <option value="ppt">PPT presentation (digital upload)</option>
                <option value="assignment">Assignment (physical, question paper PDF)</option>
                <option value="record">Observation / practical record (physical, CR-verified)</option>
              </select>
            )}</Field>
            <Field label="Title" className="span-2">{(fid) => <input id={fid} className="input" value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={200} required />}</Field>
            <Field label="Description" className="span-2">{(fid) => <textarea id={fid} className="textarea" value={form.description} onChange={(e) => set({ description: e.target.value })} maxLength={5000} />}</Field>
            <Field label="Submission instructions" className="span-2">{(fid) => <textarea id={fid} className="textarea" value={form.instructions} onChange={(e) => set({ instructions: e.target.value })} maxLength={10000} />}</Field>
            <Field label="Grading criteria">{(fid) => <textarea id={fid} className="textarea" value={form.gradingCriteria} onChange={(e) => set({ gradingCriteria: e.target.value })} maxLength={5000} />}</Field>
            <Field label="Maximum marks">{(fid) => <input id={fid} className="input" type="number" min={1} max={1000} step="0.5" value={form.maxMarks} onChange={(e) => set({ maxMarks: e.target.value })} required />}</Field>
          </div>
        </fieldset>

        <fieldset disabled={published}>
          <legend>Deadlines and late work</legend>
          <div className="form-grid">
            <Field label="Publish automatically at (optional)" hint="Leave empty to publish manually.">{(fid) => <input id={fid} type="datetime-local" className="input" value={form.publishAt} onChange={(e) => set({ publishAt: e.target.value })} />}</Field>
            <Field label="Deadline" hint="Work at or before this instant is on time.">{(fid) => <input id={fid} type="datetime-local" className="input" value={form.deadline} onChange={(e) => set({ deadline: e.target.value })} required />}</Field>
            <div className="field span-2"><label className="check"><input type="checkbox" checked={form.noLate} onChange={(e) => set({ noLate: e.target.checked })} /> Do not accept late work (final cutoff = deadline)</label></div>
            {!form.noLate && (
              <>
                <Field label="Final cutoff" hint="Nothing is accepted after this instant.">{(fid) => <input id={fid} type="datetime-local" className="input" value={form.finalCutoff} onChange={(e) => set({ finalCutoff: e.target.value })} required />}</Field>
                <Field label="Late penalty">{(fid) => (
                  <select id={fid} className="select" value={form.latePolicy} onChange={(e) => set({ latePolicy: e.target.value })}>
                    <option value="no_penalty">No penalty</option>
                    <option value="flat_percent">Flat percentage</option>
                    <option value="percent_per_day">Percentage per day late</option>
                  </select>
                )}</Field>
                {form.latePolicy !== 'no_penalty' && <Field label={form.latePolicy === 'flat_percent' ? 'Penalty %' : 'Penalty % per started day'}>{(fid) => <input id={fid} className="input" type="number" min={0} max={100} value={form.latePenaltyPercent} onChange={(e) => set({ latePenaltyPercent: e.target.value })} />}</Field>}
                {form.latePolicy === 'percent_per_day' && <Field label="Maximum penalty %">{(fid) => <input id={fid} className="input" type="number" min={0} max={100} value={form.latePenaltyCapPercent} onChange={(e) => set({ latePenaltyCapPercent: e.target.value })} />}</Field>}
              </>
            )}
            <Field label="Missing work after the final cutoff">{(fid) => (
              <select id={fid} className="select" value={form.missingPolicy} onChange={(e) => set({ missingPolicy: e.target.value })}>
                <option value="none">Record as not submitted only</option>
                <option value="propose_zero">Propose a zero mark (teacher must review and finalize)</option>
              </select>
            )}</Field>
          </div>
        </fieldset>

        {form.type === 'ppt' && (
          <>
            <fieldset>
              <legend>Digital submission rules</legend>
              <div className="form-grid">
                <div className="field span-2"><span className="label">Permitted file types (checked by file content, not just extension)</span>
                  <div className="row">{KINDS.map((k) => (
                    <label key={k} className="check"><input type="checkbox" checked={form.allowedFileTypes.includes(k)} onChange={(e) => set({ allowedFileTypes: e.target.checked ? [...form.allowedFileTypes, k] : form.allowedFileTypes.filter((x) => x !== k) })} /> {k.toUpperCase()}</label>
                  ))}</div>
                </div>
                <Field label="Maximum file size (MB)">{(fid) => <input id={fid} className="input" type="number" min={1} max={500} value={form.maxFileSizeMb} onChange={(e) => set({ maxFileSizeMb: e.target.value })} />}</Field>
                <Field label="Resubmissions allowed" hint="In addition to the first upload. Teachers can authorise more by returning work.">{(fid) => <input id={fid} className="input" type="number" min={0} max={20} value={form.maxResubmissions} onChange={(e) => set({ maxResubmissions: e.target.value })} />}</Field>
              </div>
            </fieldset>
            <fieldset disabled={locked}>
              <legend>Presentation and topic allocation{locked ? ' (locked: allocation published)' : ''}</legend>
              <div className="form-grid">
                <Field label="Presentation mode">{(fid) => (
                  <select id={fid} className="select" value={form.pptMode} onChange={(e) => set({ pptMode: e.target.value as Form['pptMode'] })}>
                    <option value="individual">Individual — each student presents</option>
                    <option value="group">Group — one shared submission per group</option>
                  </select>
                )}</Field>
                <Field label="Topic assignment">{(fid) => (
                  <select id={fid} className="select" value={form.selectionMode} onChange={(e) => set({ selectionMode: e.target.value })}>
                    <option value="auto">Automatic random allocation</option>
                    <option value="student_choice">Students choose (capacity-limited)</option>
                    <option value="hybrid">Hybrid — choose from a pool, rest auto-assigned</option>
                  </select>
                )}</Field>
                {form.pptMode === 'group' && (
                  <>
                    <div className="form-grid span-2" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                      <Field label="Minimum size">{(fid) => <input id={fid} className="input" type="number" min={1} max={50} value={form.groupMinSize} onChange={(e) => set({ groupMinSize: e.target.value })} />}</Field>
                      <Field label="Target size">{(fid) => <input id={fid} className="input" type="number" min={1} max={50} value={form.groupTargetSize} onChange={(e) => set({ groupTargetSize: e.target.value })} />}</Field>
                      <Field label="Maximum size">{(fid) => <input id={fid} className="input" type="number" min={1} max={50} value={form.groupMaxSize} onChange={(e) => set({ groupMaxSize: e.target.value })} />}</Field>
                    </div>
                    <Field label="When the class does not divide evenly" hint="The allocation page shows the exact consequence of each policy for your roster.">{(fid) => (
                      <select id={fid} className="select" value={form.remainderPolicy} onChange={(e) => set({ remainderPolicy: e.target.value })}>
                        <option value="distribute">Balance group sizes within min–max</option>
                        <option value="separate_group">Put the remainder in one smaller group (if ≥ minimum)</option>
                        <option value="teacher_manual">Leave remainder unassigned for me to place</option>
                      </select>
                    )}</Field>
                  </>
                )}
                {form.selectionMode === 'auto' ? (
                  <Field label="Topic balancing">{(fid) => (
                    <select id={fid} className="select" value={form.balancePolicy} onChange={(e) => set({ balancePolicy: e.target.value })}>
                      <option value="even">Even — topic counts differ by at most one</option>
                      <option value="random">Random — independent random draw (respects capacity)</option>
                    </select>
                  )}</Field>
                ) : (
                  <Field label="Topic selection closes" hint="After this, use auto-assign for anyone who has not chosen.">{(fid) => <input id={fid} type="datetime-local" className="input" value={form.selectionClosesAt} onChange={(e) => set({ selectionClosesAt: e.target.value })} />}</Field>
                )}
              </div>
            </fieldset>
          </>
        )}
        <div className="row">
          <Button className="primary" type="submit" busy={busy} disabled={!form.title.trim() || !form.classSubjectId}>{id ? 'Save changes' : 'Create draft'}</Button>
          <Link className="btn" to={id ? `/tasks/${id}` : '/tasks'}>Cancel</Link>
          {!id && <span className="small faint">Drafts are invisible to students until you publish.</span>}
        </div>
      </form>
    </>
  );
}
