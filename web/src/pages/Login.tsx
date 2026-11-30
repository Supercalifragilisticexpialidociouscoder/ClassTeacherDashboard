import { GraduationCap } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useApi } from '../api';
import { useAuth } from '../auth';
import { ROLE_LABEL, initials } from '../format';
import { Button, Errors, Field } from '../ui';

export function Login() {
  const { me, login, demoLogin, expired } = useAuth();
  const navigate = useNavigate();
  const from = (useLocation().state as any)?.from ?? '/';
  const config = useApi<{ demoLogin?: boolean }>('/config');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (me) return <Navigate to={from} replace />;

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      navigate(from, { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); void run('form', () => login(email.trim(), password)); };

  return (
    <main className="login">
      <div className="login-box" style={{ width: config.data?.demoLogin ? 'min(980px, 100%)' : undefined }}>
        <div className="m-brand" style={{ display: 'flex', marginBottom: 20 }}><span className="logo"><GraduationCap /></span>ClassFlow</div>
        <div className={config.data?.demoLogin ? 'login-grid' : ''}>
          <form className="section form" onSubmit={submit} noValidate>
            <div><h1 style={{ fontSize: 26 }}>Sign in</h1><p className="muted" style={{ marginTop: 4 }}>Use your college email.</p></div>
            {expired && !error && <div className="note warn">You were signed out. Please sign in again.</div>}
            <Errors error={error} />
            <Field label="Email">{(id) => <input id={id} className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />}</Field>
            <Field label="Password">{(id) => <input id={id} className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
            <Button className="primary block" type="submit" busy={busy === 'form'} disabled={!email || !password}>Sign in</Button>
            <p className="muted small" style={{ textAlign: 'center' }}>Forgot your password? Ask the college office to reset it.</p>
          </form>
          {config.data?.demoLogin && <DemoPicker busy={busy} onPick={(e) => run(e, () => demoLogin(e))} />}
        </div>
      </div>
    </main>
  );
}

/** One-tap sign-in for local demos. Only rendered (and only accepted by the server) when DEMO_LOGIN is on. */
function DemoPicker({ busy, onPick }: { busy: string | null; onPick: (email: string) => void }) {
  const q = useApi<{ accounts: { email: string; full_name: string; roles: string[]; roll_number: string | null }[] }>('/auth/demo-accounts');
  const [student, setStudent] = useState('');
  const accounts = q.data?.accounts ?? [];
  const groups = useMemo(() => {
    const staff = accounts.filter((a) => a.roles.some((r) => r !== 'student' && r !== 'cr'));
    const crs = accounts.filter((a) => a.roles.includes('cr'));
    const students = accounts.filter((a) => a.roles.length === 1 && a.roles[0] === 'student').sort((a, b) => (a.roll_number ?? '').localeCompare(b.roll_number ?? ''));
    return { staff, crs, students };
  }, [accounts]);
  const label = (a: { roles: string[] }) => a.roles.filter((r) => r !== 'student' || a.roles.length === 1).map((r) => ROLE_LABEL[r]).join(' + ');

  const row = (a: { email: string; full_name: string; roles: string[]; roll_number: string | null }) => (
    <li key={a.email}>
      <button className="item" disabled={!!busy} onClick={() => onPick(a.email)}>
        <span className="avatar" style={{ width: 36, height: 36, fontSize: 13 }}>{initials(a.full_name)}</span>
        <div className="item-main"><div className="item-title">{a.full_name}</div><div className="item-meta">{label(a)}{a.roll_number ? ` · ${a.roll_number}` : ''}</div></div>
        <span className="pill">{busy === a.email ? 'Signing in…' : 'Sign in'}</span>
      </button>
    </li>
  );

  return (
    <section className="spot spot-card">
      <span className="tag">Demo mode</span>
      <h2>Sign in as anyone</h2>
      <p>One tap, no password. Only available on this local demo; it’s switched off in production.</p>
      {q.isLoading ? <p>Loading accounts…</p> : (
        <div style={{ maxHeight: 460, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div><div className="small" style={{ marginBottom: 8 }}>Staff</div><ul className="list">{groups.staff.map(row)}</ul></div>
          <div><div className="small" style={{ marginBottom: 8 }}>Class representatives</div><ul className="list">{groups.crs.map(row)}</ul></div>
          <div>
            <div className="small" style={{ marginBottom: 8 }}>Any student ({groups.students.length})</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <select className="select" value={student} onChange={(e) => setStudent(e.target.value)} aria-label="Student">
                <option value="">Choose a student</option>
                {groups.students.map((s) => <option key={s.email} value={s.email}>{s.roll_number} · {s.full_name}</option>)}
              </select>
              <Button className="primary" disabled={!student || !!busy} busy={busy === student} onClick={() => onPick(student)}>Go</Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
