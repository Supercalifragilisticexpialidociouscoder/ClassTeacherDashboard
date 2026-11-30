import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, useAction } from '../../api';
import { Button, Empty, Errors, Field, Section, useToast } from '../../ui';
import { Expected, StepBadge } from '../../ui/lab';

interface Row { id?: string; key: string; title: string; instructions: string; expectedOutput: string }
const fromDetail = (steps: any[]): Row[] => steps.map((s) => ({ id: s.id, key: s.id, title: s.title, instructions: s.instructions, expectedOutput: s.expected_output }));
const blankRow = (): Row => ({ key: `new-${Math.random()}`, title: '', instructions: '', expectedOutput: '' });

/** The practical's steps: what to do, and the output students should see. */
export function LabStepsStep({ detail }: { detail: any }) {
  const t = detail.task;
  const toast = useToast();
  const navigate = useNavigate();
  const editable = detail.perms.manage && t.status !== 'cancelled' && t.status !== 'closed';
  const [rows, setRows] = useState<Row[]>(() => fromDetail(detail.steps));
  useEffect(() => setRows(fromDetail(detail.steps)), [detail.steps]);
  const save = useAction(() => api.put(`/tasks/${t.id}/lab-steps`, {
    steps: rows.filter((r) => r.title.trim()).map(({ id, title, instructions, expectedOutput }) => ({ id, title: title.trim(), instructions, expectedOutput })),
  }), ['/tasks']);
  const dirty = JSON.stringify(rows.map(({ key, ...r }) => r)) !== JSON.stringify(fromDetail(detail.steps).map(({ key, ...r }) => r));
  const update = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: number) => { const next = [...rows]; [next[i], next[i + d]] = [next[i + d], next[i]]; setRows(next); };

  if (!editable) {
    return (
      <Section title="Steps" count={detail.steps.length}>
        {detail.steps.length === 0 ? <Empty title="No steps" /> : (
          <ol className="lab-steps">
            {detail.steps.map((s: any, i: number) => (
              <li key={s.id} className="step">
                <div className="step-head"><StepBadge n={i + 1} /><span className="small muted">Step {i + 1}</span></div>
                <h3>{s.title}</h3>
                {s.instructions && <p className="prose step-text">{s.instructions}</p>}
                <Expected text={s.expected_output} />
              </li>
            ))}
          </ol>
        )}
      </Section>
    );
  }

  return (
    <div className="stack">
      <div className="note">
        Students do the steps in order, attach a screenshot to each (up to 3) and tick it. You verify each step when you review.
        {t.status === 'published' && ' Students can already see these; a step someone has worked on can’t be removed.'}
      </div>
      {rows.length === 0 && <Section><Empty title="No steps yet">Add the first step — for example “Display the current directory using pwd”.</Empty></Section>}
      <ol className="lab-steps">
        {rows.map((r, i) => (
          <li key={r.key} className="step">
            <div className="step-head">
              <StepBadge n={i + 1} />
              <span className="small muted">Step {i + 1}</span>
              <span className="actions" style={{ marginLeft: 'auto', gap: 2 }}>
                <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move step ${i + 1} up`}><ArrowUp /></button>
                <button className="icon-btn" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={`Move step ${i + 1} down`}><ArrowDown /></button>
                <button className="icon-btn" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove step ${i + 1}`}><X /></button>
              </span>
            </div>
            <div className="form">
              <Field label="What to do">{(id) => <input id={id} className="input" value={r.title} maxLength={300} placeholder="e.g. Create a directory named lab1" onChange={(e) => update(i, { title: e.target.value })} />}</Field>
              <div className="grid-2">
                <Field label="Instructions">{(id) => <textarea id={id} className="textarea" value={r.instructions} maxLength={5000} placeholder="Run mkdir lab1, then cd lab1 and pwd." onChange={(e) => update(i, { instructions: e.target.value })} />}</Field>
                <Field label="Expected output">{(id) => <textarea id={id} className="textarea mono" value={r.expectedOutput} maxLength={5000} placeholder="/home/<your-username>/lab1" onChange={(e) => update(i, { expectedOutput: e.target.value })} />}</Field>
              </div>
            </div>
          </li>
        ))}
      </ol>
      <Errors error={save.error} />
      <div className="actions">
        <button className="btn" onClick={() => setRows([...rows, blankRow()])}><Plus /> Add step</button>
        {dirty && <Button className="primary" busy={save.isPending} disabled={rows.some((r) => !r.title.trim())}
          onClick={() => save.mutate(undefined, { onSuccess: () => { toast.ok('Steps saved'); if (t.status === 'draft') navigate(`/manage/${t.id}/setup`); } })}>Save steps</Button>}
        {dirty && <button className="btn quiet" onClick={() => setRows(fromDetail(detail.steps))}>Undo changes</button>}
      </div>
    </div>
  );
}
