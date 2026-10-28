import {
  Bell, BookOpen, ClipboardCheck, ClipboardList, FileText, FolderKanban, GraduationCap, HardDrive, LayoutDashboard, ListChecks,
  LogOut, Menu, NotebookPen, Presentation, ScrollText, Settings, Shield, SlidersHorizontal, Upload, Users, UserSquare2,
} from 'lucide-react';
import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { api, useAction, useApi } from '../api';
import { type Role, useAuth } from '../auth';
import { ROLE_LABEL, fmtRelative } from '../format';
import { Loading, PageErrorBoundary, ThemeToggle } from './ui';

interface NavItem { to: string; label: string; icon: ReactNode; end?: boolean }

function navFor(role: Role | null, me: ReturnType<typeof useAuth>['me']): { label?: string; items: NavItem[] }[] {
  const firstClass = me?.scopes.classTeacher[0]?.classId;
  switch (role) {
    case 'student':
      return [{ items: [
        { to: '/', label: 'Dashboard', icon: <LayoutDashboard />, end: true },
        { to: '/subjects', label: 'My subjects', icon: <BookOpen /> },
      ] }, { label: 'Work', items: [
        { to: '/tasks?type=ppt', label: 'PPT presentations', icon: <Presentation /> },
        { to: '/tasks?type=assignment', label: 'Assignments', icon: <FileText /> },
        { to: '/tasks?type=record', label: 'Observation records', icon: <NotebookPen /> },
        { to: '/submissions', label: 'My submissions', icon: <Upload /> },
        { to: '/marks', label: 'Marks & feedback', icon: <GraduationCap /> },
      ] }];
    case 'cr':
      return [{ items: [
        { to: '/', label: 'CR dashboard', icon: <LayoutDashboard />, end: true },
      ] }, { label: 'Registers', items: [
        { to: '/tasks?type=assignment', label: 'Assignment collection', icon: <ClipboardCheck /> },
        { to: '/tasks?type=record', label: 'Record verification', icon: <NotebookPen /> },
        { to: '/tasks?type=ppt', label: 'PPT group status', icon: <Presentation /> },
        { to: '/reports', label: 'Missing submissions', icon: <ListChecks /> },
      ] }];
    case 'subject_teacher':
      return [{ items: [
        { to: '/', label: 'Faculty dashboard', icon: <LayoutDashboard />, end: true },
        { to: '/tasks', label: 'Tasks', icon: <FolderKanban /> },
        { to: '/tasks/new', label: 'New task', icon: <ClipboardList /> },
        { to: '/reports', label: 'Reports', icon: <ScrollText /> },
      ] }];
    case 'class_teacher':
      return [{ items: [
        { to: '/', label: 'Class overview', icon: <LayoutDashboard />, end: true },
        ...(firstClass ? [
          { to: `/classes/${firstClass}/roster`, label: 'Student roster', icon: <Users /> },
          { to: `/classes/${firstClass}/mappings`, label: 'Subject & CR mapping', icon: <SlidersHorizontal /> },
        ] : []),
        { to: '/tasks', label: 'Task status', icon: <FolderKanban /> },
        { to: '/reports', label: 'Reports', icon: <ScrollText /> },
      ] }];
    case 'admin':
      return [{ items: [
        { to: '/', label: 'Overview', icon: <LayoutDashboard />, end: true },
      ] }, { label: 'Administration', items: [
        { to: '/admin/users', label: 'Users & roles', icon: <UserSquare2 /> },
        { to: '/admin/classes', label: 'Classes & enrolment', icon: <Users /> },
        { to: '/admin/subjects', label: 'Departments & subjects', icon: <BookOpen /> },
        { to: '/admin/storage', label: 'Storage', icon: <HardDrive /> },
        { to: '/admin/audit', label: 'Audit log', icon: <Shield /> },
        { to: '/admin/settings', label: 'System settings', icon: <Settings /> },
        { to: '/reports', label: 'Reports', icon: <ScrollText /> },
      ] }];
    default:
      return [];
  }
}

function NotificationBell() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const count = useApi<{ unread: number }>('/notifications/unread-count', { refetchInterval: 60_000 });
  const list = useApi<{ notifications: any[] }>(open ? '/notifications?limit=12' : null);
  const readAll = useAction(() => api.post('/notifications/read-all'), ['/notifications']);
  const readOne = useAction((id: string) => api.post(`/notifications/${id}/read`), ['/notifications']);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const unread = count.data?.unread ?? 0;
  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button className="btn ghost icon" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)} style={{ position: 'relative' }}>
        <Bell />
        {unread > 0 && <span className="count-dot">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Notifications">
          <div className="panel-head">
            <h2>Notifications</h2>
            <div className="row">
              {unread > 0 && <button className="btn sm ghost" onClick={() => readAll.mutate()}>Mark all read</button>}
              <Link className="btn sm" to="/notifications" onClick={() => setOpen(false)}>View all</Link>
            </div>
          </div>
          <div className="popover-list">
            {list.isLoading && <div className="loading">Loading…</div>}
            {list.data?.notifications.length === 0 && <div className="empty"><p>No notifications yet.</p></div>}
            {list.data?.notifications.map((n) => (
              <Link key={n.id} to={n.link ?? '/notifications'} className={`notif ${n.read_at ? '' : 'unread'}`} onClick={() => { if (!n.read_at) readOne.mutate(n.id); setOpen(false); }}>
                <div className="t">{n.title}</div>
                {n.body && <div className="b">{n.body}</div>}
                <div className="w">{fmtRelative(n.created_at)}</div>
              </Link>
            ))}
          </div>
          <div className="small faint" style={{ padding: '8px 14px' }}>Refreshed every minute.</div>
        </div>
      )}
    </div>
  );
}

export function Layout() {
  const { me, role, setRole, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setMenuOpen(false), [location.pathname, location.search]);
  const sections = navFor(role, me);
  const isActive = (to: string) => {
    const [path, query] = to.split('?');
    if (path !== location.pathname) return false;
    if (!query) return !new URLSearchParams(location.search).get('type') || path !== '/tasks';
    const want = new URLSearchParams(query);
    const have = new URLSearchParams(location.search);
    return [...want.entries()].every(([k, v]) => have.get(k) === v);
  };

  return (
    <div className="app">
      <a href="#main" className="skip-link">Skip to content</a>
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`} aria-label="Main navigation">
        <div className="brand">
          <span className="brand-mark" aria-hidden><ListChecks style={{ width: 14, height: 14 }} /></span>
          <div>ClassFlow<small>Academic workflow</small></div>
        </div>
        <nav className="nav">
          {sections.map((s, i) => (
            <div key={i} style={{ display: 'contents' }}>
              {s.label && <div className="nav-label">{s.label}</div>}
              {s.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end} className={() => (isActive(item.to) ? 'active' : '')}>
                  {item.icon}<span>{item.label}</span>
                </NavLink>
              ))}
            </div>
          ))}
          <div className="nav-label">Account</div>
          <NavLink to="/notifications" className={() => (location.pathname === '/notifications' ? 'active' : '')}><Bell /><span>Notifications</span></NavLink>
          <NavLink to="/change-password" className={() => (location.pathname === '/change-password' ? 'active' : '')}><Settings /><span>Change password</span></NavLink>
        </nav>
        <div className="sidebar-foot">
          <div style={{ color: 'var(--text)', fontWeight: 500 }}>{me?.user.full_name}</div>
          <div style={{ overflowWrap: 'anywhere' }}>{me?.user.email}</div>
        </div>
      </aside>
      <div className={`backdrop ${menuOpen ? 'open' : ''}`} onClick={() => setMenuOpen(false)} />
      <div className="main">
        <header className="topbar">
          <button className="btn ghost icon menu-btn" aria-label="Open navigation" onClick={() => setMenuOpen(true)}><Menu /></button>
          {me && me.roles.length > 1 ? (
            <label className="row small muted" style={{ gap: 6 }}>
              <span className="hide-sm">Viewing as</span>
              <select className="select sm" style={{ width: 'auto' }} value={role ?? ''} onChange={(e) => setRole(e.target.value as Role)} aria-label="Active role">
                {me.roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
            </label>
          ) : (
            <span className="small muted">{role ? ROLE_LABEL[role] : ''}</span>
          )}
          <div className="spacer" />
          <NotificationBell />
          <ThemeToggle />
          <button className="btn ghost icon" onClick={() => void logout()} aria-label="Sign out" title="Sign out"><LogOut /></button>
        </header>
        <main id="main" className="content" tabIndex={-1}>
          <PageErrorBoundary key={location.pathname}><Suspense fallback={<Loading />}><Outlet /></Suspense></PageErrorBoundary>
        </main>
      </div>
    </div>
  );
}
