import { AlertTriangle, Loader2, Moon, Sun, X } from 'lucide-react';
import { Component, createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../api';
import { STATUS } from '../format';

// ------------------------------------------------------------------ theme
export function useTheme() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'));
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('cf-theme', theme); } catch { /* ignore */ }
  }, [theme]);
  return { theme, toggle: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) };
}

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  return (
    <button className="btn ghost icon" onClick={toggle} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} title="Toggle theme">
      {theme === 'dark' ? <Sun /> : <Moon />}
    </button>
  );
}

// ------------------------------------------------------------------ toasts
interface Toast { id: number; kind: 'success' | 'error'; text: string }
const ToastCtx = createContext<(kind: Toast['kind'], text: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  const push = useContext(ToastCtx);
  return {
    success: (text: string) => push('success', text),
    error: (err: unknown) => push('error', err instanceof Error ? err.message : String(err)),
  };
}

// ------------------------------------------------------------------ primitives
export function Badge({ status, label, tone }: { status?: string; label?: string; tone?: string }) {
  const s = status ? STATUS[status] : undefined;
  const t = tone ?? s?.tone ?? 'neutral';
  return <span className={`badge ${t === 'neutral' ? '' : t}`}>{label ?? s?.label ?? status}</span>;
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <span className="spinner" role="status" aria-label={label} />;
}

export function Loading({ text = 'Loading…' }: { text?: string }) {
  return <div className="loading"><Spinner /> <span style={{ marginLeft: 8 }}>{text}</span></div>;
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const e = error as ApiError;
  const denied = e?.status === 403;
  const missing = e?.status === 404;
  return (
    <div className="empty" role="alert">
      <AlertTriangle style={{ width: 22, height: 22, color: denied ? 'var(--warning)' : 'var(--danger)' }} />
      <h3 style={{ marginTop: 8 }}>{denied ? 'Access denied' : missing ? 'Not found' : 'Something went wrong'}</h3>
      <p>{denied ? 'You do not have permission to view this.' : missing ? 'It may have been removed, or you may not have access to it.' : e?.message ?? 'Unexpected error'}</p>
      {retry && !denied && !missing && <button className="btn" onClick={retry}>Try again</button>}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;
}

export function PageHeader({ title, sub, actions, crumbs }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; crumbs?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        {crumbs && <div className="crumbs">{crumbs}</div>}
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

export function Panel({ title, actions, children, pad = false, sub }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; pad?: boolean; sub?: ReactNode }) {
  return (
    <section className="panel">
      {(title || actions) && (
        <div className="panel-head">
          <div>{typeof title === 'string' ? <h2>{title}</h2> : title}{sub && <div className="muted small">{sub}</div>}</div>
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      {pad ? <div className="panel-body">{children}</div> : children}
    </section>
  );
}

export function Field({ label, hint, error, children, className }: { label: string; hint?: ReactNode; error?: string; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={`field ${className ?? ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {error ? <div className="error" role="alert">{error}</div> : hint ? <div className="hint">{hint}</div> : null}
    </div>
  );
}

export function Button({ busy, children, className = '', ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button className={`btn ${className}`} disabled={busy || rest.disabled} aria-busy={busy || undefined} {...rest}>
      {busy && <Loader2 className="spin-icon" style={{ animation: 'spin 0.8s linear infinite' }} />}
      {children}
    </button>
  );
}

// ------------------------------------------------------------------ dialogs
export function Dialog({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={`dialog ${wide ? 'wide' : ''}`} onClose={onClose} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-label={title}>
      {open && (
        <>
          <div className="dialog-head"><h2>{title}</h2><button className="btn ghost icon" onClick={onClose} aria-label="Close"><X /></button></div>
          <div className="dialog-body">{children}</div>
          {footer && <div className="dialog-foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}

/** Confirmation with an optional mandatory reason (used for audited corrections). */
export function ConfirmDialog({ open, onClose, title, body, confirmLabel = 'Confirm', danger, reason, reasonLabel = 'Reason', onConfirm, busy, children }: {
  open: boolean; onClose: () => void; title: string; body?: ReactNode; confirmLabel?: string; danger?: boolean;
  reason?: boolean; reasonLabel?: string; onConfirm: (reason: string) => void; busy?: boolean; children?: ReactNode;
}) {
  const [text, setText] = useState('');
  useEffect(() => { if (open) setText(''); }, [open]);
  const tooShort = reason && text.trim().length < 3;
  return (
    <Dialog open={open} onClose={onClose} title={title} footer={
      <>
        <button className="btn" onClick={onClose}>Cancel</button>
        <Button className={danger ? 'danger' : 'primary'} busy={busy} disabled={tooShort} onClick={() => onConfirm(text.trim())}>{confirmLabel}</Button>
      </>
    }>
      {body && <div className="muted">{body}</div>}
      {children}
      {reason && (
        <Field label={reasonLabel} hint="Recorded permanently in the audit trail.">
          {(id) => <textarea id={id} className="textarea" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} autoFocus />}
        </Field>
      )}
    </Dialog>
  );
}

export function Progress({ value, total }: { value: number; total: number }) {
  const pct = total ? Math.round((value / total) * 100) : 0;
  return (
    <div className="row nowrap" style={{ gap: 8 }}>
      <div className="progress" aria-hidden><span style={{ width: `${pct}%` }} /></div>
      <span className="small muted">{value}/{total}</span>
    </div>
  );
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="pager">
      <span>{total ? `${(page - 1) * pageSize + 1}–${Math.min(total, page * pageSize)} of ${total}` : 'No results'}</span>
      <div className="row">
        <button className="btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <span>Page {page} of {pages}</span>
        <button className="btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}

export function ErrorList({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as ApiError;
  const details = Array.isArray(e.details) ? e.details : null;
  return (
    <div className="notice danger" role="alert">
      {e.message}
      {details && details.length > 1 && (
        <ul>{details.slice(0, 8).map((d: any, i: number) => <li key={i}>{typeof d === 'string' ? d : d.message ?? d.reason ?? JSON.stringify(d)}</li>)}</ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ error boundary
/** Keeps a rendering failure on one page from blanking the whole application. */
export class PageErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('Page render failed', error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty" role="alert">
        <AlertTriangle style={{ width: 22, height: 22, color: 'var(--danger)' }} />
        <h3 style={{ marginTop: 8 }}>This page could not be displayed</h3>
        <p>Nothing was changed. Reload to try again; if it keeps happening, report it to the administrator.</p>
        <button className="btn" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}
