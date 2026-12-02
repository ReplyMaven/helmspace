import type { Core } from '../core';
import { SCOPES, type Principal } from '../principal';
import { uuid7 } from '../util';
import { createTask } from './tasks';

/** Who the starter tasks come from. A system actor of its own, so scheduled tasks keep saying "Schedule". */
export const STARTER_ACTOR = 'Helmspace';

/** The first tasks in a new workspace, top to bottom as the list shows them. Priority: 1 urgent … 4 low. */
const STARTER_TASKS = [
  { title: 'Connect an agent', priority: 2, description: 'Settings › Agents › **Connect an agent**. Claude, Grok Bot, ChatGPT or any MCP app connects from inside its own app.' },
  { title: 'Invite your teammates', priority: 3, description: 'Settings › Members › **Invite**.' },
  { title: 'Give your agent its first task', priority: 3, description: 'Create a task, assign it to the agent, and add what done looks like. The agent posts progress here and raises a hand when it needs you.' },
  { title: 'Add a project', priority: 4, description: 'Projects group tasks by campaign or channel and show in the sidebar.' },
];

/** Creates the starter tasks for the person who set up the workspace: assigned to them, so they land in their inbox. */
export async function createStarterTasks(core: Core, workspaceId: string, ownerActorId: string): Promise<void> {
  const now = core.now();
  const actorId = uuid7(now);
  await core.db.batch([
    core.k.insertInto('actors').values({ id: actorId, workspace_id: workspaceId, kind: 'system', user_id: null, agent_id: null, display_name: STARTER_ACTOR, created_at: now }).compile(),
  ]);
  const p: Principal = { workspaceId, actorId, kind: 'system', displayName: STARTER_ACTOR, role: 'admin', scopes: [...SCOPES] };
  // Lists show the newest first, so they're created from the bottom up.
  for (const t of [...STARTER_TASKS].reverse()) await createTask(core, p, { ...t, assigneeIds: [ownerActorId] });
}
