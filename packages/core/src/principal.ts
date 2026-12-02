import type { ActorKind, Role } from '@helmspace/db';
import { HelmspaceError } from './errors';

export const SCOPES = ['tasks:read', 'tasks:write', 'comments:write', 'files:write', 'schedules:write'] as const;
export type Scope = (typeof SCOPES)[number];
export const DEFAULT_AGENT_SCOPES: Scope[] = ['tasks:read', 'tasks:write', 'comments:write', 'files:write'];

/** Who is acting. People get every scope; agents get the scopes approved at connect time. */
export interface Principal {
  workspaceId: string;
  actorId: string;
  kind: ActorKind;
  displayName: string;
  userId?: string;
  agentId?: string;
  /** For an agent: the member who connected it. Its access to private projects is theirs. */
  ownerUserId?: string;
  /** Role of the person, or of the member who approved the agent. */
  role: Role;
  scopes: Scope[];
}

export function requireScope(p: Principal, scope: Scope): void {
  if (!p.scopes.includes(scope)) throw new HelmspaceError('forbidden', `Missing scope ${scope}`);
}

export function isAdmin(p: Pick<Principal, 'kind' | 'role'>): boolean {
  return p.kind === 'user' && (p.role === 'owner' || p.role === 'admin');
}

export function requireUser(p: Principal): void {
  if (p.kind !== 'user') throw new HelmspaceError('forbidden', 'Only people can do this');
}

export function requireAdmin(p: Principal): void {
  if (!isAdmin(p)) throw new HelmspaceError('forbidden', 'Only owners and admins can do this');
}

export function parseScopes(text: string): Scope[] {
  return text.split(/[\s,]+/).filter((s): s is Scope => (SCOPES as readonly string[]).includes(s));
}
