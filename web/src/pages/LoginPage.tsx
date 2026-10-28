import { ListChecks } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ApiError, api } from '../api';
import { useAuth } from '../auth';
import { Button, ErrorList, Field, PageHeader, Panel, ThemeToggle, useToast } from '../components/ui';

export function LoginPage() {
  const { me, login, expired } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  if (me) return <Navigate to={(location.state as any)?.from ?? '/'} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
      navigate((location.state as any)?.from ?? '/', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <div style={{ position: 'fixed', top: 12, right: 12 }}><ThemeToggle /></div>
      <div className="login-card">
        <div className="row" style={{ marginBottom: 18, gap: 10 }}>
          <span className="brand-mark" aria-hidden><ListChecks style={{ width: 14, height: 14 }} /></span>
          <div><div style={{ fontWeight: 650, fontSize: 16 }}>ClassFlow</div><div className="small faint">Academic submissions, allocation and grading</div></div>
        </div>
        <Panel>
          <form className="panel-body" onSubmit={submit} noValidate>
            <h1 style={{ fontSize: 16 }}>Sign in</h1>
            {expired && !error && <div className="notice warning">Your session expired. Sign in again to continue.</div>}
            {error ? <ErrorList error={error} /> : null}
            <Field label="Institutional email">
              {(id) => <input id={id} className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />}
            </Field>
            <Field label="Password">
              {(id) => <input id={id} className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
            </Field>
            <Button className="primary" type="submit" busy={busy} disabled={!email || !password}>Sign in</Button>
            <p className="small faint">Forgotten your password? Ask the system administrator to issue a temporary one.</p>
          </form>
        </Panel>
      </div>
    </div>
  );
}

export function ChangePasswordPage() {
  const { me, refresh } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && confirm !== next;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (mismatch) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/change-password', { currentPassword: current, newPassword: next });
      await refresh();
      toast.success('Password changed. Other sessions were signed out.');
      navigate('/');
    } catch (err) {
      setError(err instanceof ApiError ? err : new Error('Could not change password'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Change password" sub={me?.user.must_change_password ? 'You signed in with a temporary password. Choose a new one to continue.' : 'Changing your password signs out your other sessions.'} />
      <div style={{ maxWidth: 440 }}>
        <Panel>
          <form className="panel-body stack" onSubmit={submit}>
            {error ? <ErrorList error={error} /> : null}
            <Field label="Current password">{(id) => <input id={id} className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>
            <Field label="New password" hint="At least 10 characters, with letters and numbers.">{(id) => <input id={id} className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
            <Field label="Confirm new password" error={mismatch ? 'Passwords do not match' : undefined}>{(id) => <input id={id} className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch} />}</Field>
            <div><Button className="primary" type="submit" busy={busy} disabled={!current || next.length < 10 || mismatch || !confirm}>Change password</Button></div>
          </form>
        </Panel>
      </div>
    </>
  );
}
