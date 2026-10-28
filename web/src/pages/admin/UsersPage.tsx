import { KeyRound, Plus } from 'lucide-react';
import { useState } from 'react';
import { api, qs, useAction, useApi } from '../../api';
import { useAuth } from '../../auth';
import { Badge, Button, ConfirmDialog, Dialog, ErrorList, ErrorState, Field, Loading, PageHeader, Pager, Panel, useToast } from '../../components/ui';
import { ROLE_LABEL, fmtDateTime } from '../../format';

const ROLES = ['student', 'cr', 'subject_teacher', 'class_teacher', 'admin'] as const;

function TempPassword({ email, password, onClose }: { email: string; password: string; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title="Temporary password" footer={<button className="btn primary" onClick={onClose}>Done</button>}>
      <p>Give this temporary password to <strong>{email}</strong> through a trusted channel. It is shown only once; the user must change it at first sign-in.</p>
      <div className="input mono" style={{ display: 'flex', alignItems: 'center', fontSize: 15, userSelect: 'all' }}>{password}</div>
      <button className="btn sm" onClick={() => navigator.clipboard?.writeText(password)}>Copy</button>
    </Dialog>
  );
}

export function UsersPage() {
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [resetting, setResetting] = useState<any>(null);
  const [temp, setTemp] = useState<{ email: string; password: string } | null>(null);
  const toast = useToast();
  const q = useApi<{ users: any[]; total: number; page: number; pageSize: number }>(`/admin/users${qs({ q: search || undefined, role: role || undefined, page, pageSize: 25 })}`);
  const reset = useAction((id: string) => api.post(`/admin/users/${id}/reset-password`), ['/admin/users']);

  return (
    <>
      <PageHeader title="Users & roles" sub="Role grants are required before any class, subject or CR assignment takes effect. Revoking a role disables its assignments immediately."
        actions={<button className="btn primary" onClick={() => setCreating(true)}><Plus /> New user</button>} />
      <Panel>
        <div className="toolbar">
          <input className="input grow" type="search" placeholder="Search name, email, register number, employee code" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} aria-label="Search users" />
          <select className="select" value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }} aria-label="Role">
            <option value="">All roles</option>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </div>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : !q.data!.users.length ? <div className="empty"><p>No users match.</p></div> : (
          <>
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Name</th><th>Roles</th><th className="hide-sm">ID</th><th>Status</th><th className="hide-sm">Last sign-in</th><th className="tight" /></tr></thead>
              <tbody>{q.data!.users.map((u) => (
                <tr key={u.id}>
                  <td>{u.full_name}<div className="sub">{u.email}</div></td>
                  <td><div className="row" style={{ gap: 4 }}>{u.roles.map((r: string) => <span key={r} className="badge plain">{ROLE_LABEL[r]}</span>)}</div></td>
                  <td className="hide-sm small">{u.register_number ?? u.employee_code ?? '—'}{u.designation && <div className="sub">{u.designation}</div>}</td>
                  <td>{!u.is_active ? <Badge tone="danger" label="Deactivated" /> : u.locked_until && new Date(u.locked_until) > new Date() ? <Badge tone="warning" label="Locked" /> : u.must_change_password ? <Badge tone="info" label="Temp password" /> : <Badge tone="success" label="Active" />}</td>
                  <td className="hide-sm nowrap small">{u.last_login_at ? fmtDateTime(u.last_login_at) : 'Never'}</td>
                  <td className="tight"><div className="row nowrap">
                    <button className="btn sm" onClick={() => setEditing(u)}>Edit</button>
                    <button className="btn sm ghost" aria-label={`Reset password for ${u.email}`} title="Issue temporary password" onClick={() => setResetting(u)}><KeyRound /></button>
                  </div></td>
                </tr>
              ))}</tbody>
            </table></div>
            <Pager page={q.data!.page} pageSize={q.data!.pageSize} total={q.data!.total} onPage={setPage} />
          </>
        )}
      </Panel>
      {creating && <CreateUserDialog onClose={() => setCreating(false)} onCreated={(email, password) => { setCreating(false); setTemp({ email, password }); }} />}
      {editing && <EditUserDialog user={editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!resetting} onClose={() => setResetting(null)} title="Issue temporary password" confirmLabel="Issue" busy={reset.isPending}
        body={resetting && `A new temporary password will be generated for ${resetting.email}. Their current password stops working and all their sessions are signed out.`}
        onConfirm={() => reset.mutate(resetting.id, { onSuccess: (r: any) => { setTemp({ email: resetting.email, password: r.temporaryPassword }); setResetting(null); }, onError: (e) => toast.error(e) })} />
      {temp && <TempPassword email={temp.email} password={temp.password} onClose={() => setTemp(null)} />}
    </>
  );
}

function CreateUserDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (email: string, password: string) => void }) {
  const depts = useApi<{ departments: any[] }>('/admin/departments');
  const [f, setF] = useState({ email: '', fullName: '', roles: ['student'] as string[], registerNumber: '', employeeCode: '', departmentId: '', designation: '' });
  const create = useAction(() => api.post('/admin/users', {
    email: f.email, fullName: f.fullName, roles: f.roles,
    registerNumber: f.registerNumber || null, employeeCode: f.employeeCode || null, departmentId: f.departmentId || null, designation: f.designation || undefined,
  }), ['/admin/users']);
  const staff = f.roles.some((r) => r === 'subject_teacher' || r === 'class_teacher');
  return (
    <Dialog open onClose={onClose} title="New user" footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <Button className="primary" busy={create.isPending} disabled={!f.email || f.fullName.trim().length < 2 || !f.roles.length} onClick={() => create.mutate(undefined, { onSuccess: (r: any) => onCreated(f.email, r.temporaryPassword) })}>Create</Button></>}>
      {create.error && <ErrorList error={create.error} />}
      <div className="form-grid">
        <Field label="Full name">{(id) => <input id={id} className="input" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} />}</Field>
        <Field label="Institutional email">{(id) => <input id={id} className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
        <div className="field span-2"><span className="label">Roles</span><div className="row">{ROLES.map((r) => (
          <label key={r} className="check"><input type="checkbox" checked={f.roles.includes(r)} onChange={(e) => setF({ ...f, roles: e.target.checked ? [...f.roles, r] : f.roles.filter((x) => x !== r) })} /> {ROLE_LABEL[r]}</label>
        ))}</div></div>
        <Field label="Department">{(id) => (
          <select id={id} className="select" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}>
            <option value="">—</option>{(depts.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.code} {d.name}</option>)}
          </select>
        )}</Field>
        {f.roles.includes('student') && <Field label="Register number" hint="Institution-wide, unique.">{(id) => <input id={id} className="input" value={f.registerNumber} onChange={(e) => setF({ ...f, registerNumber: e.target.value })} />}</Field>}
        {staff && <Field label="Employee code">{(id) => <input id={id} className="input" value={f.employeeCode} onChange={(e) => setF({ ...f, employeeCode: e.target.value })} />}</Field>}
        {staff && <Field label="Designation">{(id) => <input id={id} className="input" value={f.designation} onChange={(e) => setF({ ...f, designation: e.target.value })} />}</Field>}
      </div>
      <p className="small faint">A temporary password is generated and shown once. Students are enrolled in classes from Classes &amp; enrolment.</p>
    </Dialog>
  );
}

function EditUserDialog({ user, onClose }: { user: any; onClose: () => void }) {
  const { me } = useAuth();
  const toast = useToast();
  const [name, setName] = useState(user.full_name);
  const [roles, setRoles] = useState<string[]>(user.roles);
  const [active, setActive] = useState(user.is_active);
  const locked = user.locked_until && new Date(user.locked_until) > new Date();
  const save = useAction((unlock: boolean) => api.patch(`/admin/users/${user.id}`, { fullName: name, roles, isActive: active, unlock }), ['/admin/users']);
  const self = me?.user.id === user.id;
  return (
    <Dialog open onClose={onClose} title={`Edit ${user.email}`} footer={<><button className="btn" onClick={onClose}>Cancel</button>
      {locked && <Button busy={save.isPending} onClick={() => save.mutate(true, { onSuccess: () => { toast.success('Account unlocked'); onClose(); } })}>Unlock & save</Button>}
      <Button className="primary" busy={save.isPending} disabled={!roles.length} onClick={() => save.mutate(false, { onSuccess: () => { toast.success('User updated'); onClose(); } })}>Save</Button></>}>
      {save.error && <ErrorList error={save.error} />}
      <Field label="Full name">{(id) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <div className="field"><span className="label">Roles</span><div className="row">{ROLES.map((r) => (
        <label key={r} className="check"><input type="checkbox" checked={roles.includes(r)} disabled={self && r === 'admin'} onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))} /> {ROLE_LABEL[r]}</label>
      ))}</div></div>
      <label className="check"><input type="checkbox" checked={active} disabled={self} onChange={(e) => setActive(e.target.checked)} /> Account active (deactivating signs the user out everywhere)</label>
      {locked && <div className="notice warning">Locked after repeated failed sign-ins until {fmtDateTime(user.locked_until)}.</div>}
      {self && <p className="small faint">You cannot remove your own administrator role or deactivate yourself.</p>}
    </Dialog>
  );
}
