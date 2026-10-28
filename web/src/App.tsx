import { Suspense, lazy, type ComponentType, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { type Role, useAuth } from './auth';
import { Layout } from './components/Layout';
import { Loading } from './components/ui';
import { LoginPage } from './pages/LoginPage';

// Route-level code splitting: each role downloads only the pages it uses.
function page<K extends string>(load: () => Promise<Record<K, ComponentType<any>>>, name: K) {
  return lazy(() => load().then((m) => ({ default: m[name] })));
}
const ChangePasswordPage = page(() => import('./pages/LoginPage'), 'ChangePasswordPage');
const NotificationsPage = page(() => import('./pages/NotificationsPage'), 'NotificationsPage');
const TaskListPage = page(() => import('./pages/TaskListPage'), 'TaskListPage');
const TaskDetailPage = page(() => import('./pages/TaskDetailPage'), 'TaskDetailPage');
const TaskFormPage = page(() => import('./pages/staff/TaskFormPage'), 'TaskFormPage');
const ReportsPage = page(() => import('./pages/ReportsPage'), 'ReportsPage');
const StudentDashboard = page(() => import('./pages/student/StudentPages'), 'StudentDashboard');
const StudentSubjectsPage = page(() => import('./pages/student/StudentPages'), 'StudentSubjectsPage');
const StudentSubmissionsPage = page(() => import('./pages/student/StudentPages'), 'StudentSubmissionsPage');
const StudentMarksPage = page(() => import('./pages/student/StudentPages'), 'StudentMarksPage');
const TeacherDashboard = page(() => import('./pages/staff/Dashboards'), 'TeacherDashboard');
const CrDashboard = page(() => import('./pages/staff/Dashboards'), 'CrDashboard');
const ClassOverviewPage = page(() => import('./pages/staff/ClassPages'), 'ClassOverviewPage');
const RosterPage = page(() => import('./pages/staff/ClassPages'), 'RosterPage');
const MappingsPage = page(() => import('./pages/staff/ClassPages'), 'MappingsPage');
const AdminOverview = page(() => import('./pages/admin/AdminOverview'), 'AdminOverview');
const UsersPage = page(() => import('./pages/admin/UsersPage'), 'UsersPage');
const AdminClassesPage = page(() => import('./pages/admin/ClassesPage'), 'AdminClassesPage');
const AdminClassDetailPage = page(() => import('./pages/admin/ClassesPage'), 'AdminClassDetailPage');
const SubjectsPage = page(() => import('./pages/admin/SubjectsPage'), 'SubjectsPage');
const StoragePage = page(() => import('./pages/admin/StoragePage'), 'StoragePage');
const AuditPage = page(() => import('./pages/admin/AuditPage'), 'AuditPage');
const SettingsPage = page(() => import('./pages/admin/SettingsPage'), 'SettingsPage');

function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Loading text="Checking your session…" />;
  if (!me) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (me.user.must_change_password && location.pathname !== '/change-password') return <Navigate to="/change-password" replace />;
  return <>{children}</>;
}

function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { me } = useAuth();
  if (!me?.roles.some((r) => roles.includes(r))) {
    return (
      <div className="empty">
        <h3>Access denied</h3>
        <p>This page needs one of these roles: {roles.join(', ').replace(/_/g, ' ')}. Your access is checked on the server for every action.</p>
        <Link className="btn" to="/">Back to dashboard</Link>
      </div>
    );
  }
  return <>{children}</>;
}

function Home() {
  const { role, me } = useAuth();
  switch (role) {
    case 'student': return <StudentDashboard />;
    case 'cr': return <CrDashboard />;
    case 'subject_teacher': return <TeacherDashboard />;
    case 'class_teacher': {
      const cls = me?.scopes.classTeacher[0];
      return cls ? <ClassOverviewPage classIdOverride={cls.classId} /> : <div className="empty"><h3>No class assigned</h3><p>Ask an administrator to assign you as class teacher of a section.</p></div>;
    }
    case 'admin': return <AdminOverview />;
    default: return <div className="empty"><h3>No role assigned</h3><p>Your account has no active role. Contact the administrator.</p></div>;
  }
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth><Suspense fallback={<Loading />}><Layout /></Suspense></RequireAuth>}>
        <Route index element={<Home />} />
        <Route path="change-password" element={<ChangePasswordPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="tasks" element={<TaskListPage />} />
        <Route path="tasks/new" element={<RequireRole roles={['subject_teacher']}><TaskFormPage /></RequireRole>} />
        <Route path="tasks/:id/edit" element={<RequireRole roles={['subject_teacher']}><TaskFormPage /></RequireRole>} />
        <Route path="tasks/:id" element={<TaskDetailPage />} />
        <Route path="tasks/:id/:tab" element={<TaskDetailPage />} />
        <Route path="subjects" element={<RequireRole roles={['student']}><StudentSubjectsPage /></RequireRole>} />
        <Route path="submissions" element={<RequireRole roles={['student']}><StudentSubmissionsPage /></RequireRole>} />
        <Route path="marks" element={<RequireRole roles={['student']}><StudentMarksPage /></RequireRole>} />
        <Route path="reports" element={<RequireRole roles={['subject_teacher', 'class_teacher', 'admin', 'cr']}><ReportsPage /></RequireRole>} />
        <Route path="classes/:id" element={<RequireRole roles={['class_teacher', 'admin']}><ClassOverviewPage /></RequireRole>} />
        <Route path="classes/:id/roster" element={<RosterPage />} />
        <Route path="classes/:id/mappings" element={<RequireRole roles={['class_teacher', 'admin']}><MappingsPage /></RequireRole>} />
        <Route path="admin/users" element={<RequireRole roles={['admin']}><UsersPage /></RequireRole>} />
        <Route path="admin/classes" element={<RequireRole roles={['admin']}><AdminClassesPage /></RequireRole>} />
        <Route path="admin/classes/:id" element={<RequireRole roles={['admin']}><AdminClassDetailPage /></RequireRole>} />
        <Route path="admin/subjects" element={<RequireRole roles={['admin']}><SubjectsPage /></RequireRole>} />
        <Route path="admin/storage" element={<RequireRole roles={['admin']}><StoragePage /></RequireRole>} />
        <Route path="admin/audit" element={<RequireRole roles={['admin']}><AuditPage /></RequireRole>} />
        <Route path="admin/settings" element={<RequireRole roles={['admin']}><SettingsPage /></RequireRole>} />
        <Route path="*" element={<div className="empty"><h3>Page not found</h3><p>The address may be mistyped.</p><Link className="btn" to="/">Back to dashboard</Link></div>} />
      </Route>
    </Routes>
  );
}
