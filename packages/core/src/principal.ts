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
  /** For an agent: the sign-in (oauth_grants.id) this call came through. */
  grantId?: string;
  /** For an agent: the member who connected it. Its access to private projects is theirs. */
  ownerUserId?: string;
  /** Role of the person, or of the member who approved the agent. */
  role: Role;
  scopes: Scope[];
  /**
   * For an agent: its person confirmed this call in their chat app (an MCP elicitation they answered, not the agent),
   * so a step that is for a person counts as theirs.
   */
  confirmed?: boolean;
}

export function requireScope(p: Principal, scope: Scope): void {
  if (!p.scopes.includes(scope)) throw new HelmspaceError('forbidden', `Missing scope ${scope}`);
}

export function isAdmin(p: Pick<Principal, 'kind' | 'role'>): boolean {
  return p.kind === 'user' && (p.role === 'owner' || p.role === 'admin');
}

/** The person acting: a member, or for an agent, the member who connected it. Agents act with their person's rights. */
export function personOf(p: Principal): string | undefined {
  return p.kind === 'user' ? p.userId : p.kind === 'agent' ? p.ownerUserId : undefined;
}

/** A person, or an agent acting for one (never the system). Returns the person's user id. */
export function requirePerson(p: Principal): string {
  const id = personOf(p);
  if (!id) throw new HelmspaceError('forbidden', 'Only people and their agents can do this');
  return id;
}

/** A person, or an agent whose person confirmed this call: what it does counts as theirs (answering a raised hand). */
export function actsAsPerson(p: Principal): boolean {
  return p.kind === 'user' || (p.kind === 'agent' && !!p.confirmed);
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
