import { useQueryClient } from '@tanstack/react-query';
import { ImagePlus } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { api, uploadFile, useApi } from '../../api';
import { dueText, fmtShort, plural } from '../../format';
import { IMAGE_ACCEPT, compressImage, isImage } from '../../lib/images';
import { Button, Dialog, ErrorState, Loading, Pill, useToast } from '../../ui';
import { Expected, ShotGrid, StepBadge, StepDots } from '../../ui/lab';

interface Pending { key: string; label: string }

/**
 * The student's lab practical: work through the steps, attach a screenshot to each, tick it, and
 * submit. Teachers verify each step and approve or return the work. Marks are never shown here.
 */
export function LabWork({ detail, children }: { detail: any; children?: ReactNode }) {
  const t = detail.task;
  const toast = useToast();
  const qc = useQueryClient();
  const q = useApi<any>(`/tasks/${t.id}/lab/me`);
  const [pending, setPending] = useState<Record<string, Pending[]>>({});
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [notReady, setNotReady] = useState<{ n: number; title: string; why: string; id: string }[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const lastStep = useRef<string | null>(null);

  const refresh = () => qc.invalidateQueries({ predicate: (x) => typeof x.queryKey[0] === 'string' && (x.queryKey[0] as string).startsWith('/tasks') });
  const v = q.data;
  const editable = !!v && !v.editBlock;

  async function addFiles(stepId: string, files: File[]) {
    const step = v.steps.find((s: any) => s.id === stepId);
    const index = v.steps.indexOf(step) + 1;
    const room = v.maxShotsPerStep - step.evidence.length - (pending[stepId]?.length ?? 0);
    const images = files.filter((f) => { if (!isImage(f)) { toast.error(new Error(`“${f.name}” isn’t a PNG, JPG or WebP image.`)); return false; } return true; });
    if (images.length > room) toast.error(new Error(`Each step takes ${v.maxShotsPerStep} screenshots — ${images.length - Math.max(room, 0)} skipped.`));
    let ok = 0;
    for (const f of images.slice(0, Math.max(room, 0))) {
      const key = `${Date.now()}-${Math.random()}`;
      const set = (label: string) => setPending((p) => ({ ...p, [stepId]: [...(p[stepId] ?? []).filter((x) => x.key !== key), { key, label }] }));
      set('Compressing…');
      try {
        const small = await compressImage(f);
        await uploadFile(`/tasks/${t.id}/lab/steps/${stepId}/evidence`, small, (fr) => set(`Uploading ${Math.round(fr * 100)}%`));
        ok++;
      } catch (err) {
        toast.error(err);
      } finally {
        setPending((p) => ({ ...p, [stepId]: (p[stepId] ?? []).filter((x) => x.key !== key) }));
      }
    }
    if (ok) { toast.ok(`${plural(ok, 'screenshot')} added to step ${index}`); await refresh(); }
  }

  // Paste a screenshot (Win+Shift+S / Cmd+Ctrl+Shift+4, then Ctrl/Cmd+V) into the step you last touched.
  useEffect(() => {
    if (!editable) return;
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      const target = lastStep.current ?? v.steps.find((s: any) => !s.complete)?.id ?? v.steps[0]?.id;
      if (target) void addFiles(target, files.map((f, i) => new File([f], `pasted-${Date.now()}-${i}.png`, { type: f.type })));
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  });

  if (q.isLoading) return <><div className="next"><Loading /></div>{children}</>;
  if (q.error) return <><ErrorState error={q.error} retry={q.refetch} />{children}</>;

  const work = v.work;
  const status = work?.status ?? 'in_progress';
  const { total, complete } = v.progress;
  const returned = status === 'returned';
  const late = new Date(detail.now) > new Date(t.effective_deadline);

  const tick = async (stepId: string, done: boolean) => {
    setBusyStep(stepId);
    try { await api.put(`/tasks/${t.id}/lab/steps/${stepId}`, { done }); await refresh(); } catch (err) { toast.error(err); } finally { setBusyStep(null); }
  };
  const remove = async (evidenceId: string) => {
    try { await api.del(`/tasks/${t.id}/lab/evidence/${evidenceId}`); toast.ok('Screenshot removed'); await refresh(); } catch (err) { toast.error(err); }
  };
  const trySubmit = () => {
    const missing = v.steps.map((s: any, i: number) => ({ s, i })).filter(({ s }: any) => !s.complete)
      .map(({ s, i }: any) => ({ n: i + 1, id: s.id, title: s.title, why: [!s.done && 'not ticked', !s.evidence.length && 'no screenshot'].filter(Boolean).join(' · ') }));
    if (missing.length) setNotReady(missing); else setConfirm(true);
  };
  const submit = async () => {
    setSubmitting(true);
    try {
      const r = await api.post(`/tasks/${t.id}/lab/submit`);
      setConfirm(false);
      toast.ok(r.isLate ? 'Submitted (after the deadline). Your teacher can review it now.' : 'Submitted. Your teacher can review it now.');
      await refresh();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { toast.error(err); } finally { setSubmitting(false); }
  };

  // ------------------------------------------------------------------ status card
  let tone = 'spot';
  let pill: [string, any] = ['To do', 'info'];
  let heading = complete ? 'Keep going' : 'Work through the steps';
  let text = `${dueText(t.effective_deadline, detail.now)}. Every step needs a screenshot and a tick. Your work saves as you go.`;
  if (status === 'submitted') { tone = 'ok'; pill = [work.isLate ? 'Submitted late' : 'Submitted', work.isLate ? 'warn' : 'ok']; heading = 'Submitted'; text = `Sent ${fmtShort(work.lastSubmittedAt)}${work.attempt > 1 ? ` (attempt ${work.attempt})` : ''}. Your teacher hasn’t reviewed it yet; it’s locked so nothing changes in the meantime.`; }
  else if (status === 'approved') { tone = 'ok'; pill = ['Approved', 'ok']; heading = 'Approved by your teacher'; text = `Reviewed ${fmtShort(work.reviewedAt)}. This practical is complete.`; }
  else if (returned) { tone = 'warn'; pill = ['Needs changes', 'warn']; heading = 'Your teacher asked for corrections'; text = 'Fix the steps marked “Needs attention”, then submit again.'; }
  else if (v.editBlock) { tone = 'bad'; pill = ['Missing', 'bad']; heading = 'Not submitted'; text = `${v.editBlock}. The last day was ${fmtShort(t.final_cutoff)}.`; }
  else if (late) { tone = 'warn'; pill = ['Overdue', 'warn']; heading = 'The deadline has passed'; text = `You can still submit until ${fmtShort(t.final_cutoff)}, but it will count as late.`; }

  return (
    <div className="stack">
      <div className={`next ${tone}`}>
        <Pill tone={pill[1]}>{pill[0]}</Pill>
        <h2>{heading}</h2>
        <p>{text}</p>
        {work?.remarks && (status === 'approved' || returned) && <p className="remark">“{work.remarks}”</p>}
        <div className="lab-progress">
          <div className="small"><strong>{complete} of {total} steps done</strong> · {plural(v.progress.screenshots, 'screenshot')}</div>
          <StepDots steps={v.steps.map((s: any) => ({ ...s, needs: returned && !s.verified }))} />
        </div>
      </div>

      {children}

      <ol className="lab-steps">
        {v.steps.map((s: any, i: number) => {
          const attention = returned && !s.verified;
          const shots = s.evidence.length + (pending[s.id]?.length ?? 0);
          const room = editable && shots < v.maxShotsPerStep;
          return (
            <li key={s.id} id={`step-${s.id}`} className={`step ${s.complete ? 'complete' : ''} ${attention ? 'needs' : ''}`}
              onPointerDown={() => { lastStep.current = s.id; }} onFocus={() => { lastStep.current = s.id; }}>
              <div className="step-head">
                <StepBadge n={i + 1} done={s.complete} />
                <span className="small muted">Step {i + 1}</span>
                {s.verified && (status === 'approved' || returned) && <Pill tone="ok">Verified by teacher</Pill>}
                {attention && <Pill tone="warn">Needs attention</Pill>}
              </div>
              <h3>{s.title}</h3>
              {s.instructions && <p className="prose step-text">{s.instructions}</p>}
              <Expected text={s.expected_output} />
              <ShotGrid shots={s.evidence} caption={`Step ${i + 1}`} pending={pending[s.id]} onRemove={editable ? remove : undefined} />
              {room && <DropZone count={shots} max={v.maxShotsPerStep} onFiles={(files) => { lastStep.current = s.id; void addFiles(s.id, files); }} />}
              {!editable && !s.evidence.length && <p className="small muted" style={{ marginTop: 10 }}>No screenshot.</p>}
              <label className={`check step-check ${editable ? '' : 'disabled'}`}>
                <input type="checkbox" checked={s.done} disabled={!editable || busyStep === s.id} onChange={(e) => void tick(s.id, e.target.checked)} />
                I’ve done this step and checked the output
              </label>
            </li>
          );
        })}
      </ol>

      {editable && (
        <div className="submit-bar">
          <span className="small muted">{returned ? 'Change the steps marked “Needs attention”, then submit again.' : complete === total ? 'All steps done — ready to submit.' : `${total - complete} step${total - complete === 1 ? '' : 's'} left. Your work is saved.`}</span>
          <Button className="primary" onClick={trySubmit}>{returned ? 'Submit again' : 'Submit practical'}</Button>
        </div>
      )}

      {v.history.length > 0 && (
        <details className="more section">
          <summary>Submission history ({v.history.length})</summary>
          <ul className="list">
            {v.history.map((h: any) => (
              <li key={h.attempt} className="item">
                <div className="item-main">
                  <div className="item-title">Attempt {h.attempt} · {fmtShort(h.submitted_at)}{h.is_late ? ' (late)' : ''}</div>
                  {h.remarks && <div className="quote">“{h.remarks}”</div>}
                </div>
                <div className="item-side"><Pill tone={h.decision === 'approved' ? 'ok' : h.decision === 'returned' ? 'warn' : 'info'}>{h.decision === 'approved' ? 'Approved' : h.decision === 'returned' ? 'Needs changes' : 'Waiting for review'}</Pill></div>
              </li>
            ))}
          </ul>
        </details>
      )}

      <Dialog open={!!notReady} onClose={() => setNotReady(null)} title="Not ready to submit yet" footer={<button className="btn primary" onClick={() => setNotReady(null)}>Got it</button>}>
        <p className="muted">Each step needs a screenshot and a tick. Still to do:</p>
        <ul className="list">
          {notReady?.map((m) => (
            <li key={m.id}>
              <button className="item" onClick={() => { setNotReady(null); setTimeout(() => document.getElementById(`step-${m.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150); }}>
                <div className="item-main"><div className="item-title">Step {m.n}: {m.title}</div><div className="item-meta">{m.why}</div></div>
              </button>
            </li>
          ))}
        </ul>
      </Dialog>
      <Dialog open={confirm} onClose={() => setConfirm(false)} title={returned ? 'Submit again?' : 'Submit practical?'} footer={<>
        <button className="btn" onClick={() => setConfirm(false)}>Cancel</button>
        <Button className="primary" busy={submitting} onClick={() => void submit()}>Submit</Button>
      </>}>
        <p className="muted">All {total} steps have screenshots. After you submit you can’t change anything unless your teacher asks for corrections.</p>
        {late && status === 'in_progress' && <div className="note warn">The deadline has passed, so this will be marked late.</div>}
      </Dialog>
    </div>
  );
}

function DropZone({ count, max, onFiles }: { count: number; max: number; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <>
      <input ref={input} type="file" hidden multiple accept={IMAGE_ACCEPT} onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (f.length) onFiles(f); }} />
      <button type="button" className={`drop ${over ? 'over' : ''}`} onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); onFiles(Array.from(e.dataTransfer.files)); }}>
        <ImagePlus />
        <span><b>{count ? 'Add another screenshot' : 'Add a screenshot'}</b></span>
        <span className="small muted">Tap to choose, drag it here, or paste · {max - count} more allowed</span>
      </button>
    </>
  );
}
