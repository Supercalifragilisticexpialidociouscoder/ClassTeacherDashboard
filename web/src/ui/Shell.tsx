import {
  Bell, CalendarDays, ChevronDown, ClipboardCheck, FileText, GraduationCap, LayoutGrid, ListTodo, LogOut, Search as SearchIcon, Settings, User, Users,
} from 'lucide-react';
import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useApi } from '../api';
import { type Role, useAuth } from '../auth';
import { ROLE_LABEL, classShort, initials } from '../format';
import { Loading, PageErrorBoundary, Segment, type ThemeChoice, useTheme } from './index';

interface NavItem { to: string; label: string; icon: ReactNode; badge?: number }

function useNav(): NavItem[] {
  const { has } = useAuth();
  const student = has('student');
  // Counts come from the same queries the pages use, so they are cached, not extra requests.
  const studentTasks = useApi<{ tasks: any[] }>(student ? '/tasks?as=student' : null).data?.tasks ?? [];
  const crTasks = useApi<{ tasks: any[] }>(has('cr') ? '/tasks?as=cr' : null).data?.tasks ?? [];
  const teacherTasks = useApi<{ tasks: any[] }>(has('subject_teacher') ? '/tasks?as=subject_teacher' : null).data?.tasks ?? [];
  const todo = studentTasks.filter((t) => t.status !== 'cancelled' && ['awaiting_allocation', 'pending', 'overdue', 'returned', 'correction_required'].includes(t.my?.status)).length;
  const collect = crTasks.filter((t) => t.type !== 'ppt' && t.status === 'published' && (t.collected ?? 0) < t.student_count).length;
  const toMark = teacherTasks.reduce((n, t) => n + (t.to_grade ?? 0), 0);

  const items: NavItem[] = [];
  if (student) items.push({ to: '/', label: 'To do', icon: <ListTodo />, badge: todo || undefined });
  if (has('cr')) items.push({ to: '/collect', label: 'Collect', icon: <ClipboardCheck />, badge: collect || undefined });
  if (student) items.push({ to: '/marks', label: 'Marks', icon: <GraduationCap /> });
  if (has('subject_teacher')) items.push({ to: student ? '/teaching' : '/', label: 'Teaching', icon: <LayoutGrid />, badge: toMark || undefined });
  if (has('class_teacher')) items.push({ to: '/class', label: 'My class', icon: <Users /> });
  if (has('subject_teacher') || has('class_teacher') || has('admin')) items.push({ to: '/reports', label: 'Reports', icon: <FileText /> });
  if (has('admin')) items.push({ to: has('subject_teacher') || has('class_teacher') ? '/admin' : '/', label: 'Admin', icon: <Settings /> });
  return items;
}

const isActive = (path: string, to: string) => (to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`));

export function Shell() {
  const location = useLocation();
  const { me } = useAuth();
  const items = useNav();
  const unread = useApi<{ unread: number }>('/notifications/unread-count', { refetchInterval: 60_000 }).data?.unread ?? 0;
  const term = me?.scopes.classes[0];
  const year = term?.label.match(/\((\d{4}-\d{2})\)/)?.[1];
  const mobile = items.length > 4 ? items.filter((i) => i.label !== 'Reports').slice(0, 4) : items;

  return (
    <div className="app">
      <Link to="/" className="brand"><span className="logo"><GraduationCap /></span><span>ClassFlow</span></Link>

      <header className="topbar">
        <Link to="/" className="m-brand"><span className="logo"><GraduationCap /></span>ClassFlow</Link>
        <Search />
        <div className="top-right">
          {term && year && <div className="chip-box"><CalendarDays />{year} · Semester {term.semester}</div>}
          <Link to="/notifications" className="square-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}>
            <Bell />{unread > 0 && <span className="ping" />}
          </Link>
          <UserMenu />
        </div>
      </header>

      <aside className="sidebar" aria-label="Main navigation">
        <div className="side-label">Workspace</div>
        <nav className="sidenav">
          {items.map((i) => (
            <NavLink key={i.label} to={i.to} className={() => (isActive(location.pathname, i.to) ? 'active' : '')} title={i.label}>
              <span className="ic">{i.icon}</span><span>{i.label}</span>{i.badge !== undefined && <span className="badge">{i.badge}</span>}
            </NavLink>
          ))}
        </nav>
        <SideList />
        <div className="side-foot sidenav">
          <NavLink to="/account" className={() => (isActive(location.pathname, '/account') ? 'active' : '')} title="Settings">
            <span className="ic"><Settings /></span><span>Settings</span>
          </NavLink>
        </div>
      </aside>

      <main className="main">
        <PageErrorBoundary key={location.pathname}>
          <Suspense fallback={<Loading />}><Outlet /></Suspense>
        </PageErrorBoundary>
      </main>

      <nav className="bottomnav" aria-label="Main navigation">
        {mobile.map((i) => <NavLink key={i.label} to={i.to} className={() => (isActive(location.pathname, i.to) ? 'active' : '')}>{i.icon}<span>{i.label}</span></NavLink>)}
        <NavLink to="/account" className={() => (isActive(location.pathname, '/account') ? 'active' : '')}><User /><span>Account</span></NavLink>
      </nav>
    </div>
  );
}

/** Subjects (students and teachers) or the class (class teachers) under the main navigation. */
function SideList() {
  const { me, has } = useAuth();
  const subjects = useApi<{ subjects: any[] }>(has('student') ? '/me/subjects' : null).data?.subjects ?? [];
  if (has('subject_teacher')) {
    const teaching = me?.scopes.teaching ?? [];
    if (!teaching.length) return null;
    const base = has('student') ? '/teaching' : '/';
    return (
      <>
        <hr className="side-sep" />
        <div className="side-label">My subjects <span>{teaching.length}</span></div>
        <div className="side-list">
          {teaching.map((t) => (
            <Link key={t.classSubjectId} to={`${base}?subject=${t.classSubjectId}`}>
              <span className="code">{initials(t.subjectName, 'subject')}</span>
              <span><div className="t">{t.subjectName}</div><div className="m">{t.subjectCode} · {classShort(t.classLabel)}</div></span>
            </Link>
          ))}
        </div>
      </>
    );
  }
  if (has('student') && subjects.length) {
    return (
      <>
        <hr className="side-sep" />
        <div className="side-label">My subjects <span>{subjects.length}</span></div>
        <div className="side-list">
          {subjects.map((s) => (
            <Link key={s.class_subject_id} to={`/?subject=${s.code}`}>
              <span className="code">{initials(s.name, 'subject')}</span>
              <span><div className="t">{s.name}</div><div className="m">{s.code}{s.teachers[0] ? ` · ${s.teachers[0]}` : ''}</div></span>
            </Link>
          ))}
        </div>
      </>
    );
  }
  if (has('class_teacher')) {
    return (
      <>
        <hr className="side-sep" />
        <div className="side-label">My class</div>
        <div className="side-list">
          {(me?.scopes.classTeacher ?? []).map((c) => (
            <Link key={c.classId} to={`/class/${c.classId}`}><span className="code">{classShort(c.classLabel).slice(-1)}</span><span><div className="t">{classShort(c.classLabel)}</div><div className="m">Class teacher</div></span></Link>
          ))}
        </div>
      </>
    );
  }
  return null;
}

/** Finds tasks by title or subject. ⌘K / Ctrl+K focuses it; arrows and Enter pick a result. */
function Search() {
  const navigate = useNavigate();
  const ref = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const data = useApi<{ tasks: any[] }>(open || q ? '/tasks' : null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); ref.current?.focus(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const term = q.trim().toLowerCase();
  const results = term ? (data.data?.tasks ?? []).filter((t) => `${t.title} ${t.subject_code} ${t.subject_name}`.toLowerCase().includes(term)).slice(0, 6) : [];
  const go = (t: any) => { setQ(''); setOpen(false); ref.current?.blur(); navigate(`/tasks/${t.id}`); };
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  return (
    <div className="search" role="search">
      <SearchIcon aria-hidden />
      <input ref={ref} type="search" placeholder="Search tasks and subjects" value={q} aria-label="Search tasks and subjects"
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => { setQ(e.target.value); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter' && results[active]) go(results[active]);
          if (e.key === 'Escape') { setQ(''); ref.current?.blur(); }
        }} />
      <kbd>{mac ? '⌘K' : 'Ctrl K'}</kbd>
      {open && term && (
        <div className="search-results">
          {results.length === 0 ? <div className="small muted" style={{ padding: 12 }}>{data.isLoading ? 'Searching…' : 'No tasks match'}</div>
            : results.map((t, i) => (
              <a key={t.id} href={`/tasks/${t.id}`} className={i === active ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); go(t); }}>
                <div style={{ fontWeight: 600 }}>{t.title}</div>
                <div className="small muted">{t.subject_code} · {t.subject_name}</div>
              </a>
            ))}
        </div>
      )}
    </div>
  );
}

function UserMenu() {
  const { me, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const ref = useRef<HTMLDivElement>(null);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, []);
  if (!me) return null;
  const roles: Role[] = me.roles;
  const enrol = me.scopes.student[0];
  const sub = enrol ? `${classShort(enrol.classLabel)} · ${enrol.rollNumber}` : roles.map((r) => ROLE_LABEL[r]).join(' · ');

  return (
    <div className="user" ref={ref}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Account menu">
        <span className="avatar">{initials(me.user.full_name)}</span>
        <span className="who"><b>{me.user.full_name}</b><span>{sub}</span></span>
        <ChevronDown />
      </button>
      {open && (
        <div className="menu" role="menu">
          <Link to="/account" role="menuitem"><User style={{ width: 18 }} />Account and password</Link>
          <Link to="/notifications" role="menuitem"><Bell style={{ width: 18 }} />Notifications</Link>
          <hr />
          <div style={{ padding: '6px 8px' }}>
            <div className="small muted" style={{ marginBottom: 6 }}>Theme</div>
            <Segment<ThemeChoice> label="Theme" value={theme} onChange={setTheme} options={[['system', 'Device'], ['light', 'Light'], ['dark', 'Dark']]} />
          </div>
          <hr />
          <button className="mi" role="menuitem" onClick={() => void logout()}><LogOut style={{ width: 18 }} />Sign out</button>
        </div>
      )}
    </div>
  );
}

