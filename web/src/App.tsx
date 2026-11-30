import { Suspense, lazy, type ComponentType, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { useApi } from './api';
import { type Role, useAuth } from './auth';
import { Login } from './pages/Login';
import { ErrorState, Loading } from './ui';
import { Shell } from './ui/Shell';

function page<K extends string>(load: () => Promise<Record<K, ComponentType<any>>>, name: K) {
  return lazy(() => load().then((m) => ({ default: m[name] })));
}
const Account = page(() => import('./pages/Account'), 'Account');
const Notifications = page(() => import('./pages/Notifications'), 'Notifications');
const Todo = page(() => import('./pages/student/Todo'), 'Todo');
const StudentTask = page(() => import('./pages/student/StudentTask'), 'StudentTask');
const CollectList = page(() => import('./pages/cr/CollectList'), 'CollectList');
const CollectTask = page(() => import('./pages/cr/CollectTask'), 'CollectTask');
const TeacherHome = page(() => import('./pages/teacher/TeacherHome'), 'TeacherHome');
const TaskEditor = page(() => import('./pages/teacher/TaskEditor'), 'TaskEditor');
const TeacherTask = page(() => import('./pages/teacher/TeacherTask'), 'TeacherTask');
const LabReview = page(() => import('./pages/teacher/LabReview'), 'LabReview');
const Reports = page(() => import('./pages/teacher/Reports'), 'Reports');
const ClassHome = page(() => import('./pages/classteacher/ClassHome'), 'ClassHome');
const ClassSettings = page(() => import('./pages/classteacher/ClassSettings'), 'ClassSettings');
const Admin = page(() => import('./pages/admin/Admin'), 'Admin');

function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Loading />;
  if (!me) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (me.user.must_change_password && location.pathname !== '/account') return <Navigate to="/account?password=1" replace />;
  return <>{children}</>;
}

function Only({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { has } = useAuth();
  if (!roles.some(has)) return <main className="page"><ErrorState error={{ status: 403 }} /></main>;
  return <>{children}</>;
}

function Home() {
  const { has } = useAuth();
  if (has('student')) return <Todo />;
  if (has('subject_teacher')) return <TeacherHome />;
  if (has('class_teacher')) return <ClassHome />;
  if (has('admin')) return <Admin />;
  return <main className="page"><div className="empty"><h3>No role assigned</h3><p>Ask the administrator to set up your account.</p></div></main>;
}

/** Old and notification links point at /tasks/:id; send each person to the view that fits them. */
function TaskRedirect() {
  const { id } = useParams();
  const { has } = useAuth();
  const q = useApi<any>(`/tasks/${id}`);
  if (q.isLoading) return <Loading />;
  if (q.error) return <main className="page"><ErrorState error={q.error} /></main>;
  const p = q.data.perms;
  if (p.manage || p.review || (has('admin') && p.viewRoster && !p.collect)) return <Navigate to={`/manage/${id}`} replace />;
  if (p.studentEnrollmentId) return <Navigate to={`/task/${id}`} replace />;
  return <Navigate to={`/collect/${id}`} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<RequireAuth><Suspense fallback={<Loading />}><Shell /></Suspense></RequireAuth>}>
        <Route index element={<Home />} />
        <Route path="account" element={<Account />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="tasks/:id" element={<TaskRedirect />} />
        <Route path="task/:id" element={<Only roles={['student']}><StudentTask /></Only>} />
        <Route path="collect" element={<Only roles={['cr']}><CollectList /></Only>} />
        <Route path="collect/:id" element={<Only roles={['cr']}><CollectTask /></Only>} />
        <Route path="teaching" element={<Only roles={['subject_teacher']}><TeacherHome /></Only>} />
        <Route path="manage/new" element={<Only roles={['subject_teacher']}><TaskEditor /></Only>} />
        <Route path="manage/:id/edit" element={<Only roles={['subject_teacher']}><TaskEditor /></Only>} />
        <Route path="manage/:id/lab/:workId" element={<Only roles={['subject_teacher', 'class_teacher']}><LabReview /></Only>} />
        <Route path="manage/:id/:step?" element={<Only roles={['subject_teacher', 'class_teacher', 'admin']}><TeacherTask /></Only>} />
        <Route path="reports" element={<Only roles={['subject_teacher', 'class_teacher', 'admin', 'cr']}><Reports /></Only>} />
        <Route path="class" element={<Only roles={['class_teacher', 'admin']}><ClassHome /></Only>} />
        <Route path="class/:id" element={<Only roles={['class_teacher', 'admin']}><ClassHome /></Only>} />
        <Route path="class/:id/settings" element={<Only roles={['class_teacher', 'admin']}><ClassSettings /></Only>} />
        <Route path="admin/:tab?" element={<Only roles={['admin']}><Admin /></Only>} />
        <Route path="*" element={<main className="page"><ErrorState error={{ status: 404 }} /></main>} />
      </Route>
    </Routes>
  );
}
