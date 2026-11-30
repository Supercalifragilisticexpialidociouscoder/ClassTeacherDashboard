import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Component, createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { type ApiError, uploadFile } from '../api';

// ---------------------------------------------------------------- feedback
export function Loading() {
  return <div className="loading" role="status" aria-label="Loading"><span className="spin" /></div>;
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const e = error as ApiError;
  const title = e?.status === 403 ? 'You don’t have access to this' : e?.status === 404 ? 'Not found' : 'Something went wrong';
  const text = e?.status === 404 ? 'It may have been removed, or it isn’t shared with you.' : e?.status === 403 ? 'Ask your teacher or the administrator if you think this is wrong.' : e?.message;
  return (
    <div className="empty" role="alert">
      <h3>{title}</h3>
      <p>{text}</p>
      {retry && (e?.status ?? 500) >= 500 && <button className="btn" onClick={retry}>Try again</button>}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;
}

export function Errors({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as ApiError;
  const details = Array.isArray(e.details) ? e.details : null;
  return (
    <div className="note bad" role="alert">
      {e.message}
      {details && details.length > 1 && <ul>{details.slice(0, 6).map((d: any, i: number) => <li key={i}>{typeof d === 'string' ? d : d.message ?? d.reason}</li>)}</ul>}
    </div>
  );
}

// ---------------------------------------------------------------- layout
export function PageHead({ title, sub, back, actions }: { title: ReactNode; sub?: ReactNode; back?: { to: string; label: string }; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div style={{ minWidth: 0 }}>
        {back && <Link to={back.to} className="back"><ChevronLeft />{back.label}</Link>}
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

export function Section({ title, count, action, children, body = false }: { title?: ReactNode; count?: number; action?: ReactNode; children: ReactNode; body?: boolean }) {
  return (
    <section className="section">
      {(title || action) && (
        <div className="section-head">
          <h2>{title}{count !== undefined && <span className="count"> · {count}</span>}</h2>
          {action}
        </div>
      )}
      {body ? <div className="section-body">{children}</div> : children}
    </section>
  );
}

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | '';
export function Pill({ tone = '', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`pill ${tone}`}>{children}</span>;
}

export function ProgressLine({ done, total, label }: { done: number; total: number; label: string }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="progress-line">
      <span className="nowrap">{done} of {total} {label}</span>
      <div className="bar" aria-hidden><span style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

// ---------------------------------------------------------------- controls
export function Button({ busy, children, className = '', ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button className={`btn ${className}`} disabled={busy || rest.disabled} aria-busy={busy || undefined} {...rest}>
      {busy && <span className="spin" aria-hidden />}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, children, className = '' }: { label: string; hint?: ReactNode; error?: string; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={`field ${className}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {error ? <div className="error" role="alert">{error}</div> : hint ? <div className="hint">{hint}</div> : null}
    </div>
  );
}

export function Segment<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segment" role="group" aria-label={label}>
      {options.map(([v, l]) => <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

// ---------------------------------------------------------------- dialogs
export function Dialog({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-label={title}>
      {open && (
        <>
          <div className="dialog-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><X /></button></div>
          <div className="dialog-body">{children}</div>
          {footer && <div className="dialog-foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}

/** Confirmation, optionally asking for a reason (used wherever the server records one). */
export function Confirm({ open, onClose, title, text, confirm, danger, reason, reasonLabel = 'Reason', reasonDefault = '', busy, onConfirm, children }: {
  open: boolean; onClose: () => void; title: string; text?: ReactNode; confirm: string; danger?: boolean; reason?: boolean; reasonLabel?: string;
  reasonDefault?: string; busy?: boolean; onConfirm: (reason: string) => void; children?: ReactNode;
}) {
  const [value, setValue] = useState(reasonDefault);
  useEffect(() => { if (open) setValue(reasonDefault); }, [open, reasonDefault]);
  return (
    <Dialog open={open} onClose={onClose} title={title} footer={
      <>
        <button className="btn" onClick={onClose}>Cancel</button>
        <Button className={danger ? 'danger' : 'primary'} busy={busy} disabled={reason && value.trim().length < 3} onClick={() => onConfirm(value.trim())}>{confirm}</Button>
      </>
    }>
      {text && <p className="muted">{text}</p>}
      {children}
      {reason && <Field label={reasonLabel}>{(id) => <textarea id={id} className="textarea" value={value} onChange={(e) => setValue(e.target.value)} maxLength={1000} autoFocus />}</Field>}
    </Dialog>
  );
}

// ---------------------------------------------------------------- toasts
interface Toast { id: number; kind: 'ok' | 'error'; text: string; action?: { label: string; run: () => void } }
const ToastCtx = createContext<(t: Omit<Toast, 'id'>) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((t: Omit<Toast, 'id'>) => {
    const id = Date.now() + Math.random();
    setToasts((all) => [...all.slice(-2), { ...t, id }]);
    setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), t.kind === 'error' ? 7000 : t.action ? 6000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>
            <span>{t.text}</span>
            {t.action && <button onClick={() => { t.action!.run(); setToasts((all) => all.filter((x) => x.id !== t.id)); }}>{t.action.label}</button>}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  const push = useContext(ToastCtx);
  return {
    ok: (text: string, action?: Toast['action']) => push({ kind: 'ok', text, action }),
    error: (err: unknown) => push({ kind: 'error', text: err instanceof Error ? err.message : String(err) }),
  };
}

// ---------------------------------------------------------------- uploads
/** A button that picks a file and uploads it with progress. Errors are shown inline. */
export function UploadButton({ url, accept, label, primary, maxMb, onDone, block }: {
  url: string; accept?: string; label: string; primary?: boolean; maxMb?: number; onDone: (result: any) => void; block?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const pick = async (f?: File) => {
    if (!f) return;
    setError(null);
    if (maxMb && f.size > maxMb * 1024 * 1024) { setError(new Error(`That file is larger than ${maxMb} MB.`)); return; }
    setProgress(0);
    try {
      onDone(await uploadFile(url, f, setProgress));
    } catch (err) {
      setError(err);
    } finally {
      setProgress(null);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <div style={block ? { width: '100%' } : undefined}>
      <input ref={input} type="file" hidden accept={accept} onChange={(e) => pick(e.target.files?.[0])} />
      <Button className={`${primary ? 'primary' : ''} ${block ? 'block' : ''}`} busy={progress !== null} onClick={() => input.current?.click()}>
        {progress !== null ? `Uploading ${Math.round(progress * 100)}%` : label}
      </Button>
      {progress !== null && <div className="upload-bar"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
      {error ? <div style={{ marginTop: 10 }}><Errors error={error} /></div> : null}
    </div>
  );
}

// ---------------------------------------------------------------- image viewer
/** Full-size screenshot viewer with previous/next (arrow keys work too). */
export function Lightbox({ images, index, onClose }: { images: { src: string; caption: string }[]; index: number | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [i, setI] = useState(index ?? 0);
  useEffect(() => { if (index !== null) setI(index); }, [index]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (index !== null && !d.open) d.showModal();
    if (index === null && d.open) d.close();
  }, [index]);
  const n = images.length;
  const go = (step: number) => setI((x) => (x + step + n) % n);
  const img = images[i];
  return (
    <dialog ref={ref} className="lightbox" onClose={onClose} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-label="Screenshot"
      onKeyDown={(e) => { if (e.key === 'ArrowRight' && n > 1) go(1); if (e.key === 'ArrowLeft' && n > 1) go(-1); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      {index !== null && img && (
        <>
          <div className="lb-bar">
            <span>{img.caption}{n > 1 ? ` · ${i + 1} of ${n}` : ''}</span>
            <span className="actions">
              {n > 1 && <button className="icon-btn" onClick={() => go(-1)} aria-label="Previous screenshot"><ChevronLeft /></button>}
              {n > 1 && <button className="icon-btn" onClick={() => go(1)} aria-label="Next screenshot"><ChevronRight /></button>}
              <button className="icon-btn" onClick={onClose} aria-label="Close" autoFocus><X /></button>
            </span>
          </div>
          <img src={img.src} alt={img.caption} />
        </>
      )}
    </dialog>
  );
}

// ---------------------------------------------------------------- theme
export type ThemeChoice = 'system' | 'light' | 'dark';
export function useTheme() {
  const [theme, setTheme] = useState<ThemeChoice>(() => {
    try { const t = localStorage.getItem('cf-theme'); return t === 'light' || t === 'dark' ? t : 'system'; } catch { return 'system'; }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'system') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', theme);
    try { if (theme === 'system') localStorage.removeItem('cf-theme'); else localStorage.setItem('cf-theme', theme); } catch { /* ignore */ }
  }, [theme]);
  return [theme, setTheme] as const;
}

// ---------------------------------------------------------------- error boundary
export class PageErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('Page render failed', error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty" role="alert">
        <h3>This page couldn’t be shown</h3>
        <p>Nothing was changed. Try reloading.</p>
        <button className="btn" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}
