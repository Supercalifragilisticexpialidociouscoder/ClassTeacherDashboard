import { useState } from 'react';
import { api, qs, useAction, useApi } from '../../api';
import { useAuth } from '../../auth';
import { ROLE_LABEL, fmtShort } from '../../format';
import { Button, Confirm, Dialog, Empty, ErrorState, Errors, Field, Loading, Pill, Section, useToast } from '../../ui';

const ROLES = ['student', 'cr', 'subject_teacher', 'class_teacher', 'admin'];

export function People() {
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<any>(null);
  const [temp, setTemp] = useState<{ email: string; password: string } | null>(null);
  const q = useApi<{ users: any[]; total: number; pageSize: number }>(`/admin/users${qs({ q: search || undefined, role: role || undefined, page, pageSize: 25 })}`);
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;

  return (
    <>
      <Section title="People" count={q.data?.total} action={<button className="btn small primary" onClick={() => setAdding(true)}>Add person</button>}>
        <div className="toolbar">
          <input className="input" type="search" placeholder="Search name, email or ID" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} aria-label="Search people" />
          <select className="select" style={{ width: 'auto' }} value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }} aria-label="Role">
            <option value="">Everyone</option>{ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}s</option>)}
          </select>
        </div>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} /> : !q.data!.users.length ? <Empty title="Nobody found" /> : (
          <ul className="list">
            {q.data!.users.map((u) => {
              const locked = u.locked_until && new Date(u.locked_until) > new Date();
              return (
                <li key={u.id}>
                  <button className="item" onClick={() => setOpen(u)}>
                    <div className="item-main">
                      <div className="item-title">{u.full_name}</div>
                      <div className="item-meta">{u.email} · {u.roles.map((r: string) => ROLE_LABEL[r]).join(', ')}</div>
                    </div>
                    <div className="item-side">
                      {!u.is_active ? <Pill tone="bad">Disabled</Pill> : locked ? <Pill tone="warn">Locked</Pill> : u.must_change_password ? <Pill>New</Pill> : null}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="section-body actions" style={{ marginTop: 14, justifyContent: 'space-between' }}>
          <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="small muted">Page {page} of {pages}</span>
          <button className="btn small" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      </Section>
      {adding && <AddPerson onClose={() => setAdding(false)} onCreated={(email, password) => { setAdding(false); setTemp({ email, password }); }} />}
      {open && <EditPerson user={open} onClose={() => setOpen(null)} onPassword={(password) => { setTemp({ email: open.email, password }); setOpen(null); }} />}
      {temp && (
        <Dialog open onClose={() => setTemp(null)} title="Temporary password" footer={<button className="btn primary" onClick={() => setTemp(null)}>Done</button>}>
          <p>Give this to <strong>{temp.email}</strong> privately. It’s shown only once, and they’ll set their own password when they sign in.</p>
          <div className="input mono" style={{ fontSize: 16, userSelect: 'all', display: 'flex', alignItems: 'center' }}>{temp.password}</div>
          <button className="btn small" onClick={() => navigator.clipboard?.writeText(temp.password)}>Copy</button>
        </Dialog>
      )}
    </>
  );
}

function AddPerson({ onClose, onCreated }: { onClose: () => void; onCreated: (email: string, password: string) => void }) {
  const depts = useApi<{ departments: any[] }>('/admin/departments');
  const [f, setF] = useState({ fullName: '', email: '', roles: ['student'], registerNumber: '', employeeCode: '', departmentId: '' });
  const create = useAction(() => api.post('/admin/users', {
    fullName: f.fullName, email: f.email, roles: f.roles, registerNumber: f.registerNumber || null, employeeCode: f.employeeCode || null, departmentId: f.departmentId || null,
  }), ['/admin/users']);
  const staff = f.roles.some((r) => r === 'subject_teacher' || r === 'class_teacher');
  return (
    <Dialog open onClose={onClose} title="Add person" footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <Button className="primary" busy={create.isPending} disabled={!f.email || f.fullName.trim().length < 2 || !f.roles.length} onClick={() => create.mutate(undefined, { onSuccess: (r: any) => onCreated(f.email, r.temporaryPassword) })}>Add</Button></>}>
      <Errors error={create.error} />
      <Field label="Full name">{(id) => <input id={id} className="input" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} />}</Field>
      <Field label="College email">{(id) => <input id={id} className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
      <div className="field"><span className="label">Role</span>{ROLES.map((r) => (
        <label key={r} className="check"><input type="checkbox" checked={f.roles.includes(r)} onChange={(e) => setF({ ...f, roles: e.target.checked ? [...f.roles, r] : f.roles.filter((x) => x !== r) })} />{ROLE_LABEL[r]}</label>
      ))}</div>
      <Field label="Department">{(id) => <select id={id} className="select" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}><option value="">—</option>{(depts.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.code} {d.name}</option>)}</select>}</Field>
      {f.roles.includes('student') && <Field label="Register number">{(id) => <input id={id} className="input" value={f.registerNumber} onChange={(e) => setF({ ...f, registerNumber: e.target.value })} />}</Field>}
      {staff && <Field label="Employee code">{(id) => <input id={id} className="input" value={f.employeeCode} onChange={(e) => setF({ ...f, employeeCode: e.target.value })} />}</Field>}
    </Dialog>
  );
}

function EditPerson({ user, onClose, onPassword }: { user: any; onClose: () => void; onPassword: (p: string) => void }) {
  const { me } = useAuth();
  const toast = useToast();
  const self = me?.user.id === user.id;
  const [name, setName] = useState(user.full_name);
  const [roles, setRoles] = useState<string[]>(user.roles);
  const [active, setActive] = useState<boolean>(user.is_active);
  const [confirmReset, setConfirmReset] = useState(false);
  const locked = user.locked_until && new Date(user.locked_until) > new Date();
  const save = useAction((unlock: boolean) => api.patch(`/admin/users/${user.id}`, { fullName: name, roles, isActive: active, unlock }), ['/admin/users']);
  const reset = useAction(() => api.post(`/admin/users/${user.id}/reset-password`), ['/admin/users']);
  return (
    <Dialog open onClose={onClose} title={user.full_name} footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <Button className="primary" busy={save.isPending} disabled={!roles.length} onClick={() => save.mutate(!!locked, { onSuccess: () => { toast.ok('Saved'); onClose(); } })}>Save</Button></>}>
      <Errors error={save.error ?? reset.error} />
      <p className="muted small">{user.email}{user.register_number ? ` · ${user.register_number}` : ''}{user.employee_code ? ` · ${user.employee_code}` : ''} · last sign-in {user.last_login_at ? fmtShort(user.last_login_at) : 'never'}</p>
      <Field label="Full name">{(id) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <div className="field"><span className="label">Role</span>{ROLES.map((r) => (
        <label key={r} className="check"><input type="checkbox" checked={roles.includes(r)} disabled={self && r === 'admin'} onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))} />{ROLE_LABEL[r]}</label>
      ))}</div>
      <label className="check"><input type="checkbox" checked={active} disabled={self} onChange={(e) => setActive(e.target.checked)} />Account enabled</label>
      {locked && <div className="note warn">Locked after too many wrong passwords. Saving unlocks it.</div>}
      <button className="btn block" onClick={() => setConfirmReset(true)}>Reset password…</button>
      <Confirm open={confirmReset} onClose={() => setConfirmReset(false)} title="Reset password?" confirm="Reset" busy={reset.isPending}
        text="Their current password stops working and they’re signed out everywhere. You’ll get a temporary password to give them."
        onConfirm={() => reset.mutate(undefined, { onSuccess: (r: any) => { setConfirmReset(false); onPassword(r.temporaryPassword); } })} />
    </Dialog>
  );
}
