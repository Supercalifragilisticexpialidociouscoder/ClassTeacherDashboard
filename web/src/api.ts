import { QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

let csrfToken = '';
export const setCsrfToken = (t: string) => { csrfToken = t; };

type Listener = (err: ApiError) => void;
const authListeners = new Set<Listener>();
export const onAuthError = (fn: Listener) => { authListeners.add(fn); return () => { authListeners.delete(fn); }; };

async function parse(res: Response) {
  const type = res.headers.get('content-type') ?? '';
  const body = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    const e = (body as any)?.error ?? {};
    const err = new ApiError(res.status, e.code ?? 'error', e.message ?? `Request failed (${res.status})`, e.details);
    if (res.status === 401 || err.code === 'password_change_required') authListeners.forEach((l) => l(err));
    throw err;
  }
  return body;
}

export async function request<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers['x-csrf-token'] = csrfToken;
  let res: Response;
  try {
    res = await fetch(`/api${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network_error', 'Cannot reach the server. Check your connection and try again.');
  }
  return parse(res);
}

export const api = {
  get: <T = any>(url: string) => request<T>('GET', url),
  post: <T = any>(url: string, body: unknown = {}) => request<T>('POST', url, body),
  put: <T = any>(url: string, body: unknown) => request<T>('PUT', url, body),
  patch: <T = any>(url: string, body: unknown) => request<T>('PATCH', url, body),
  del: <T = any>(url: string, body?: unknown) => request<T>('DELETE', url, body),
};

/** Multipart upload with progress (fetch has no upload progress events). */
export function uploadFile<T = any>(url: string, file: File, onProgress?: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${url}`);
    xhr.setRequestHeader('x-csrf-token', csrfToken);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onerror = () => reject(new ApiError(0, 'network_error', 'Upload interrupted. Nothing was saved; please retry.'));
    xhr.onload = () => {
      let body: any = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(new ApiError(xhr.status, body?.error?.code ?? 'error', body?.error?.message ?? `Upload failed (${xhr.status})`, body?.error?.details));
    };
    const form = new FormData();
    form.append('file', file, file.name);
    xhr.send(form);
  });
}

export const downloadUrl = (fileId: string) => `/api/files/${fileId}/download`;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
      refetchOnWindowFocus: true,
      staleTime: 15_000,
    },
  },
});

export function useApi<T = any>(url: string | null, opts: { refetchInterval?: number } = {}) {
  return useQuery<T, ApiError>({ queryKey: [url], queryFn: () => api.get<T>(url!), enabled: !!url, refetchInterval: opts.refetchInterval });
}

/** Mutation that invalidates every cached GET whose URL starts with one of `invalidate`. */
export function useAction<V = void, R = any>(fn: (v: V) => Promise<R>, invalidate: string[] = []) {
  const qc = useQueryClient();
  return useMutation<R, ApiError, V>({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && invalidate.some((p) => (q.queryKey[0] as string).startsWith(p)) });
      qc.invalidateQueries({ queryKey: ['/notifications/unread-count'] });
    },
  });
}

export function qs(params: Record<string, string | number | boolean | undefined | null>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}
