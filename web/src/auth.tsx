import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, api, onAuthError, setCsrfToken, useApi } from './api';
import { setAcademicTimezone } from './format';

export type Role = 'student' | 'cr' | 'subject_teacher' | 'class_teacher' | 'admin';
const PRIORITY: Role[] = ['admin', 'class_teacher', 'subject_teacher', 'cr', 'student'];

export interface Me {
  user: { id: string; email: string; full_name: string; must_change_password: boolean };
  roles: Role[];
  csrfToken: string;
  sessionExpiresAt: string;
  scopes: {
    classes: { classId: string; label: string; roles: Role[] }[];
    student: { enrollmentId: string; classId: string; rollNumber: string; classLabel: string }[];
    teaching: { classSubjectId: string; classId: string; classLabel: string; subjectCode: string; subjectName: string; canFinalize: boolean }[];
    classTeacher: { classId: string; classLabel: string; canFinalize: boolean }[];
    cr: { classId: string; classSubjectId: string | null; classLabel: string; subjectCode: string | null; subjectName: string; canUploadOnBehalf: boolean; canFinalize: boolean }[];
  };
}

interface AuthState {
  me: Me | null;
  loading: boolean;
  role: Role | null;
  setRole: (r: Role) => void;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<unknown>;
  expired: boolean;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const meQuery = useApi<Me>('/auth/me');
  const config = useApi<{ academicTimezone: string }>('/config');
  const [expired, setExpired] = useState(false);
  const [role, setRoleState] = useState<Role | null>(() => {
    try { return (localStorage.getItem('cf-role') as Role) || null; } catch { return null; }
  });

  const me = meQuery.data ?? null;
  useEffect(() => { if (me) setCsrfToken(me.csrfToken); }, [me]);
  useEffect(() => { if (config.data) setAcademicTimezone(config.data.academicTimezone); }, [config.data]);

  // Fall back to the highest-priority granted role if the saved one is no longer granted.
  const activeRole = useMemo<Role | null>(() => {
    if (!me) return null;
    if (role && me.roles.includes(role)) return role;
    return PRIORITY.find((r) => me.roles.includes(r)) ?? null;
  }, [me, role]);

  const setRole = useCallback((r: Role) => {
    setRoleState(r);
    try { localStorage.setItem('cf-role', r); } catch { /* ignore */ }
  }, []);

  useEffect(() => onAuthError((err) => {
    if (err.code === 'password_change_required') { navigate('/change-password'); return; }
    if (meQuery.data) setExpired(true);
    qc.setQueryData(['/auth/me'], null);
  }), [navigate, qc, meQuery.data]);

  const value: AuthState = {
    me: meQuery.error instanceof ApiError && meQuery.error.status === 401 ? null : me,
    loading: meQuery.isLoading,
    role: activeRole,
    setRole,
    expired,
    login: async (email, password) => {
      await api.post('/auth/login', { email, password });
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
