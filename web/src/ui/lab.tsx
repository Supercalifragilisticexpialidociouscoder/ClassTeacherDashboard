import { Check, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Lightbox } from './index';

/** Pieces shared by the student's lab workspace and the teacher's review page. */
export const evidenceUrl = (id: string) => `/api/lab-evidence/${id}`;

export function Expected({ text }: { text: string }) {
  if (!text) return null;
  return <div className="expected"><span>Expected output</span><pre>{text}</pre></div>;
}

export function StepBadge({ n, done }: { n: number; done?: boolean }) {
  return <span className={`step-n ${done ? 'on' : ''}`}>{done ? <Check /> : n}</span>;
}

export interface Shot { id: string; added_at?: string }

/** Screenshot thumbnails; click one to see it full size. */
export function ShotGrid({ shots, caption, onRemove, pending = [] }: {
  shots: Shot[]; caption: string; onRemove?: (id: string) => void; pending?: { key: string; label: string }[];
}) {
  const [open, setOpen] = useState<number | null>(null);
  if (!shots.length && !pending.length) return null;
  return (
    <>
      <div className="shots">
        {shots.map((s, i) => (
          <figure key={s.id} className="shot">
            <button type="button" className="view" onClick={() => setOpen(i)} aria-label={`Open screenshot ${i + 1} of ${caption}`}>
              <img src={evidenceUrl(s.id)} alt={`Screenshot ${i + 1} for ${caption}`} loading="lazy" />
            </button>
            {onRemove && <button type="button" className="rm" onClick={() => onRemove(s.id)} aria-label={`Remove screenshot ${i + 1}`}><Trash2 /></button>}
          </figure>
        ))}
        {pending.map((p) => <figure key={p.key} className="shot pending" aria-live="polite"><span className="spin" />{p.label}</figure>)}
      </div>
      <Lightbox images={shots.map((s, i) => ({ src: evidenceUrl(s.id), caption: `${caption} · screenshot ${i + 1}` }))} index={open} onClose={() => setOpen(null)} />
    </>
  );
}

/** Numbered dots, one per step: filled when the step is complete. Click to jump to it. */
export function StepDots({ steps }: { steps: { id: string; complete: boolean; done: boolean; evidence: unknown[]; needs?: boolean }[] }) {
  return (
    <div className="stepdots">
      {steps.map((s, i) => (
        <a key={s.id} href={`#step-${s.id}`} className={s.needs ? 'needs' : s.complete ? 'full' : s.done || s.evidence.length ? 'half' : ''}
          aria-label={`Step ${i + 1}${s.needs ? ', needs attention' : s.complete ? ', done' : ''}`}
          onClick={(e) => { e.preventDefault(); document.getElementById(`step-${s.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>
          {i + 1}
        </a>
      ))}
    </div>
  );
}
