// The one place that answers "may this caller do this". Routes ask, they never decide.

import type { Env } from './env.ts';

export type Scope = 'read' | 'write';
export interface Principal { kind: 'owner' | 'writer' | 'reader' | 'public'; id: string; scopes: Scope[] }

export const PUBLIC: Principal = { kind: 'public', id: 'public', scopes: [] };

function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

/** Bearer tokens: WRITE_TOKEN for scripts and Claude Code, READ_TOKEN for dashboards. */
export function principalFromRequest(req: Request, env: Env): Principal {
  const h = req.headers.get('Authorization') ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token) return PUBLIC;
  if (env.WRITE_TOKEN && token.length >= 32 && safeEqual(token, env.WRITE_TOKEN)) {
    const who = (req.headers.get('X-Link-Client') ?? 'script').replace(/[^\w .:@/-]/g, '').slice(0, 80) || 'script';
    return { kind: 'writer', id: `writer:${who}`, scopes: ['read', 'write'] };
  }
  if (env.READ_TOKEN && token.length >= 32 && safeEqual(token, env.READ_TOKEN)) {
    return { kind: 'reader', id: 'reader', scopes: ['read'] };
  }
  return PUBLIC;
}

export function can(p: Principal, scope: Scope): boolean {
  return p.scopes.includes(scope);
}
