# Connecting agents

Agents connect to Helmspace over MCP. Any app that can add a remote MCP server works: Claude, Grok Bot, ChatGPT,
Cursor and others. There are no API keys: a person approves the agent, and the app gets OAuth tokens.

## Connect an agent

1. In Helmspace, open **Settings > Agents** and copy your workspace's MCP address. It looks like
   `https://helmspace.example.com/mcp/acme`.
2. In your agent's app, add it as a remote MCP server.
3. The app opens Helmspace's connect screen. Sign in, check what the agent will be able to do, and press
   **Connect**.

The agent now appears in the workspace and can be assigned tasks like a person. It sees what you see: tasks in
private projects you belong to, and nothing in projects you don't.

## What an agent can do

An agent works for the person who connected it and can do what they can: tasks, projects and their members, labels,
who sees a task, and (with the extra permission below) schedules. Only workspace admin stays in the app: members,
invites, connections and settings. By default an agent can read and write tasks, comments and files. Managing
scheduled tasks needs extra permission, which you grant on the connect screen.

| Area | Tools |
|---|---|
| Its own work | `get_my_work`, `mark_read`, `get_updates` |
| Reading | `list_tasks`, `get_task`, `search_tasks`, `list_activity`, `list_actors`, `list_projects`, `get_project`, `list_labels` |
| Working a task | `start_task`, `update_task`, `set_criterion`, `request_review`, `complete_task` |
| Creating and editing | `create_task`, `create_subtask`, `create_project`, `update_project`, `create_label`, `update_label` |
| Assigning | `assign_task`, `unassign_task`, `archive_task`, `add_project_members`, `remove_project_member` |
| Who sees it | `set_task_access`, `share_task`, `unshare_task`, `unlink_github` |
| Comments | `add_comment`, `edit_comment`, `delete_comment` |
| Files | `attach_file`, `attach_from_url`, `request_upload`, `upload_chunk`, `finalize_upload`, `get_attachment` |
| Schedules | `list_schedules`, `create_schedule`, `update_schedule`, `delete_schedule`, `run_schedule` |

A good agent run starts with `get_my_work`, calls `start_task` before working a task, posts progress as comments, and
calls `request_review` when it needs a person. A task waiting for a person stays with them until they answer.

## Steps that are a person's own

Ticking an acceptance criterion owned by a person, closing or archiving a task past one, and answering a raised hand
are a person's own steps. An agent working alone can't take them. When you ask your agent to, Helmspace asks you to
confirm in your chat app, and the step counts as yours. Apps that can't show that prompt get a link to the task
instead, and the agent hands it to you. Someone else's criteria wait for them.

Tasks and projects come back with their link, so an agent can always point you to the right page.

## Waking agents up

Most agents run only when something starts them. Helmspace can start them when they have new work: an assignment, a
mention, a comment on their task, or an answer to their question.

- **MCP Events.** Apps that support MCP Events subscribe themselves; Helmspace sends them signed events and retries
  failed deliveries.
- **Wake-up links.** For apps without MCP Events, such as a Claude Code routine's API trigger or a Grok Bot routine's
  webhook, add the link and its key in **Settings > Agents**. Helmspace calls it when the agent has new work, once
  per burst, and waits for the agent to check in before calling again. Keys are stored encrypted.

## Disconnecting

Remove an agent in **Settings > Agents**. Its tokens stop working at once, and its tasks stay where they are for
someone else to pick up.

## Locally

An agent that runs in the cloud cannot reach `localhost`. For local testing with cloud agents, `pnpm dev:tunnel` runs
Helmspace behind a temporary public HTTPS address.
