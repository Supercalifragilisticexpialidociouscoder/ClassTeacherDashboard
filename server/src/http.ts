import type { FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { ActiveSession } from './auth/session.js';
import type { Grants, Role } from './authz/grants.js';
import { forbidden, unauthorized } from './lib/errors.js';
import type { Actor } from './services/audit.js';

export interface AuthContext extends ActiveSession {
  grants: Grants;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

export function requireAuth(req: FastifyRequest): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

export function requireRole(req: FastifyRequest, ...roles: Role[]): AuthContext {
  const auth = requireAuth(req);
  if (!roles.some((r) => auth.grants.roles.includes(r))) throw forbidden();
  return auth;
}

export function actorOf(req: FastifyRequest, role: string): Actor {
  return { userId: req.auth?.user.id ?? null, role, requestId: req.id, ip: req.ip };
}

export function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  return schema.parse(data ?? {});
}
