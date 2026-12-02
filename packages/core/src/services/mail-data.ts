import type { Core } from '../core';
import { avatarUrl } from './avatars';
import type { MailActor, MailWorkspace } from './email-kit';
import type { MailTeam } from './mail';

/** A workspace as an email shows it: name, web address and logo. */
export async function mailWorkspace(core: Core, workspaceId: string): Promise<MailWorkspace> {
  const w = await core.k.selectFrom('workspaces').select(['name', 'slug', 'logo_key']).where('id', '=', workspaceId).executeTakeFirstOrThrow();
  return { name: w.name, slug: w.slug, logoUrl: avatarUrl(core.ports.config.filesUrl, w.logo_key) };
}

/** Who already works in a workspace, for an invite: three people and two agents to show, and how many of each. */
export async function mailTeam(core: Core, workspaceId: string): Promise<MailTeam> {
  const [people, agents] = await Promise.all([
    core.k.selectFrom('members').innerJoin('users', 'users.id', 'members.user_id')
      .innerJoin('actors', (j) => j.onRef('actors.user_id', '=', 'members.user_id').onRef('actors.workspace_id', '=', 'members.workspace_id'))
      .select(['actors.id', 'users.name', 'users.avatar_key'])
      .where('members.workspace_id', '=', workspaceId).where('members.left_at', 'is', null).orderBy('members.created_at').execute(),
    core.k.selectFrom('agents').innerJoin('actors', 'actors.agent_id', 'agents.id').select(['actors.id', 'agents.display_name', 'agents.app'])
      .where('agents.workspace_id', '=', workspaceId).where('agents.status', '=', 'active').orderBy('agents.created_at').execute(),
  ]);
  // One face per app: two Grok Bot logos side by side say nothing.
  const apps = new Set<string>();
  const agentFaces: MailActor[] = [];
  for (const a of agents) {
    if (agentFaces.length === 2 || apps.has(a.app)) continue;
    apps.add(a.app);
    agentFaces.push({ id: a.id, name: a.display_name, kind: 'agent', app: a.app });
  }
  const files = core.ports.config.filesUrl;
  return {
    faces: [...people.slice(0, 3).map((p): MailActor => ({ id: p.id, name: p.name, kind: 'user', avatarUrl: avatarUrl(files, p.avatar_key) })), ...agentFaces],
    people: people.length,
    agents: agents.length,
  };
}
