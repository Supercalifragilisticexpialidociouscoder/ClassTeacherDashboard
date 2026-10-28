import type { FastifyInstance } from 'fastify';

/** Minimal API client over fastify.inject that keeps a session cookie and CSRF token, like the browser does. */
export interface Session {
  cookie: string;
  csrf: string;
  userId: string;
  email: string;
}

export class ApiError extends Error {
  constructor(public status: number, public body: any) {
    super(`${status} ${body?.error?.code ?? ''}: ${body?.error?.message ?? JSON.stringify(body)}`);
  }
}

export async function login(app: FastifyInstance, email: string, password: string): Promise<Session> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  if (res.statusCode !== 200) throw new ApiError(res.statusCode, res.json());
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie!;
  const cookie = raw.split(';')[0];
  const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
  const body = me.json();
  return { cookie, csrf: body.csrfToken, userId: body.user.id, email };
}

export async function raw(app: FastifyInstance, s: Session | null, method: string, url: string, payload?: unknown) {
  const headers: Record<string, string> = {};
  if (s) { headers.cookie = s.cookie; headers['x-csrf-token'] = s.csrf; }
  return app.inject({ method: method as any, url, headers, payload: payload as any });
}

export async function api<T = any>(app: FastifyInstance, s: Session | null, method: string, url: string, payload?: unknown): Promise<T> {
  const res = await raw(app, s, method, url, payload);
  const body = res.headers['content-type']?.toString().includes('json') ? res.json() : res.body;
  if (res.statusCode >= 400) throw new ApiError(res.statusCode, body);
  return body as T;
}

export function multipart(filename: string, content: Buffer, contentType = 'application/octet-stream') {
  const boundary = `----classflow${Math.random().toString(16).slice(2)}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { payload: Buffer.concat([head, content, tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

export async function uploadRaw(app: FastifyInstance, s: Session, url: string, filename: string, content: Buffer) {
  const m = multipart(filename, content);
  return app.inject({ method: 'POST', url, headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, 'content-type': m.contentType }, payload: m.payload });
}

export async function upload<T = any>(app: FastifyInstance, s: Session, url: string, filename: string, content: Buffer): Promise<T> {
  const res = await uploadRaw(app, s, url, filename, content);
  if (res.statusCode >= 400) throw new ApiError(res.statusCode, res.json());
  return res.json();
}
