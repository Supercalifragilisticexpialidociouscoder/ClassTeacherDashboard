import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { ROLE_LABEL } from '../format';
import { Button, Errors, Field, PageHead, Section, Segment, type ThemeChoice, useTheme, useToast } from '../ui';

export function Account() {
  const { me, logout, refresh } = useAuth();
  const [params] = useSearchParams();
  const forced = !!me?.user.must_change_password;
  const [theme, setTheme] = useTheme();
  const classes = [...new Set([...(me?.scopes.student ?? []).map((s) => `${s.classLabel} · Roll ${s.rollNumber}`)])];

  return (
    <main className="page">
      <PageHead title="Account" />
      <div className="stack">
        {forced && <div className="note warn">You signed in with a temporary password. Set a new one to continue.</div>}
        {!forced && (
          <Section body>
            <dl className="kv">
              <dt>Name</dt><dd>{me?.user.full_name}</dd>
              <dt>Email</dt><dd>{me?.user.email}</dd>
              <dt>Role</dt><dd>{me?.roles.map((r) => ROLE_LABEL[r]).join(', ')}</dd>
              {classes.length > 0 && <><dt>Class</dt><dd>{classes.join(', ')}</dd></>}
            </dl>
          </Section>
        )}
        <PasswordForm open={forced || params.get('password') === '1'} onDone={refresh} />
        {!forced && (
          <Section title="Appearance" body>
            <Segment<ThemeChoice> label="Theme" value={theme} onChange={setTheme} options={[['system', 'Device'], ['light', 'Light'], ['dark', 'Dark']]} />
          </Section>
        )}
        <button className="btn block danger" onClick={() => void logout()}>Sign out</button>
      </div>
    </main>
  );
}

function PasswordForm({ open, onDone }: { open: boolean; onDone: () => Promise<unknown> }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [show, setShow] = useState(open);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  if (!show) return <button className="btn block" onClick={() => setShow(true)}>Change password</button>;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/change-password', { currentPassword: current, newPassword: next });
      await onDone();
      toast.ok('Password changed');
      navigate('/');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Change password" body>
      <form className="form" onSubmit={submit}>
        <Errors error={error} />
        <Field label="Current password">{(id) => <input id={id} className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>
        <Field label="New password" hint="At least 10 characters, with letters and numbers.">{(id) => <input id={id} className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
        <Button className="primary" type="submit" busy={busy} disabled={!current || next.length < 10}>Save new password</Button>
      </form>
    </Section>
  );
}
