import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, api, onAuthError, setCsrfToken, useApi } from './api';
import { setAcademicTimezone } from './format';

export type Role = 'student' | 'cr' | 'subject_teacher' | 'class_teacher' | 'admin';

export interface Me {
  user: { id: string; email: string; full_name: string; must_change_password: boolean };
  roles: Role[];
  csrfToken: string;
  scopes: {
    classes: { classId: string; label: string; semester: number; roles: Role[] }[];
    student: { enrollmentId: string; classId: string; rollNumber: string; classLabel: string }[];
    teaching: { classSubjectId: string; classId: string; classLabel: string; subjectCode: string; subjectName: string; canFinalize: boolean }[];
    classTeacher: { classId: string; classLabel: string; canFinalize: boolean }[];
    cr: { classId: string; classSubjectId: string | null; classLabel: string; subjectCode: string | null; subjectName: string; canUploadOnBehalf: boolean }[];
  };
}

interface AuthState {
  me: Me | null;
  loading: boolean;
  expired: boolean;
  has: (r: Role) => boolean;
  login: (email: string, password: string) => Promise<void>;
  demoLogin: (email: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<unknown>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const meQuery = useApi<Me>('/auth/me');
  const config = useApi<{ academicTimezone: string }>('/config');
  const [expired, setExpired] = useState(false);
  const me = meQuery.error instanceof ApiError && meQuery.error.status === 401 ? null : meQuery.data ?? null;

  useEffect(() => { if (me) setCsrfToken(me.csrfToken); }, [me]);
  useEffect(() => { if (config.data) setAcademicTimezone(config.data.academicTimezone); }, [config.data]);
  useEffect(() => onAuthError((err) => {
    if (err.code === 'password_change_required') { navigate('/account?password=1'); return; }
    if (meQuery.data) setExpired(true);
    qc.setQueryData(['/auth/me'], null);
  }), [navigate, qc, meQuery.data]);

  const value: AuthState = {
    me,
    loading: meQuery.isLoading,
    expired,
    has: (r) => !!me?.roles.includes(r),
    login: async (email, password) => {
      await api.post('/auth/login', { email, password });
      setExpired(false);
      qc.clear();
      await qc.fetchQuery({ queryKey: ['/auth/me'], queryFn: () => api.get('/auth/me') });
    },
    demoLogin: async (email) => {
      await api.post('/auth/demo-login', { email });
      setExpired(false);
      qc.clear();
      await qc.fetchQuery({ queryKey: ['/auth/me'], queryFn: () => api.get('/auth/me') });
    },
    logout: async () => {
      await api.post('/auth/logout').catch(() => {});
      qc.clear();
      qc.setQueryData(['/auth/me'], null);
      navigate('/login');
    },
    refresh: () => meQuery.refetch(),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
