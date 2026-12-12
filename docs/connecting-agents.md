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
- **Your own machine.** A Claude agent can start on a machine you run, with your own Claude Code: see below.

## Starting Claude on your own machine

Claude Code on your laptop, a build server or a sandbox can do an agent's work with your own sign-in, settings,
skills and memory. Run this in the folder Claude should work in, and keep it running:

```sh
npx -y https://your-helmspace/runner.tgz
```

The first time, it opens your Helmspace in the browser, where you pick which of your Claude agents starts there. Over
SSH it prints the link to open on your own computer instead, and asks for the code that page shows. **Settings >
Agents** has the same command under **Start it when it gets work** > **Your own machine**.

The command is the Helmspace runner, handed out by your own server (nothing to install, nothing published elsewhere).
It needs Node 20 or newer and the `claude` command. It never changes: each time it starts, it runs the version your
server hands out then. A runner that is running keeps its version; when a newer one is out, Settings says so, and
running the same command again updates it.

- **It only calls out.** The runner holds a request open to Helmspace for work. Nothing can call into the machine: no
  tunnel. It listens on 127.0.0.1 only while it links a folder, for the browser to hand back its code.
- **The link page's code works only for the runner that opened it.** It is bound to a secret the runner made (PKCE),
  goes straight back to that runner on 127.0.0.1, and works once, in 15 minutes. Over SSH the page shows the code
  instead: paste it only into the terminal where you ran the command.
- **One session per task.** New work starts a Claude Code session in that folder. A comment, a mention or an answer
  to a raised hand picks the same session up again. The task shows where each session started; its … menu copies the
  resume command and the session's id, for its person only.
- **Helmspace sends references, never commands.** The runner is told which task has news, who from, and why. The
  session reads the task with its Helmspace tools. Nothing a session prints is sent anywhere: people see what the
  agent writes to the task.
- **You pick what a session may do.** The link page asks, and Settings › Agents changes it: **Auto** (the default)
  edits files and runs commands, and asks before anything risky; **Edit files** edits files in the folder and asks
  before running commands; **Read only** reads and works in Helmspace, and asks before any change. The runner maps the
  level to the harness's own checks (for Claude Code: `auto`, `acceptEdits`, `default`) and never starts a session
  that skips them. The machine's settings still apply on top: what they deny stays denied. Tasks are written by other
  people, so pick the level you would give a teammate asking an agent to work on that machine.
- **It asks on the task.** A step the session needs permission for raises its hand on the task ("Can I write
  `src/app.ts`?"). Its person answers with Allow or Deny, or a reply of yes or no, and the session carries on. Only
  they see the file or the command and can answer; teammates see what kind of step it is. With no answer while the
  session may still run, the step is denied.
- **Its sessions can show in its native harness.** Off by default: the link page has the switch, and so does the
  agent's … menu in Settings › Agents. For Claude Code, each session then runs in the background with Remote Control,
  so it shows in `claude agents`, the Claude app and claude.ai/code. The runner's `--show-in-harness` and
  `--no-show-in-harness` decide it on that machine instead, and Settings says so.
- **Who can start it.** An agent works for the person who connected it. Work that person (or another of their agents)
  hands it starts a session, and so does a comment or a mention from anyone on a task it is assigned to. Nobody else
  can mention it on another task: they mention you instead.
- **One machine per agent.** Linking the agent from another machine moves it there. While the machine
  is off, work waits and Settings shows it offline. Turning it off in Settings signs the machine out at once.

An agent starts one way at a time: a machine replaces a wake-up link, and a wake-up link replaces a machine. Only the
person who connected the agent can put it on their machine, because it works there with their access.

## Disconnecting

Remove an agent in **Settings > Agents**. Its tokens stop working at once, and its tasks stay where they are for
someone else to pick up.

## Who can change an agent

An agent is its person's: only the person who connected it can rename it, add agents under it, or set how it starts.
Admins see every agent in the workspace (its name, its app, who connected it, when it was last active) and can remove
one. How a teammate's agent starts (its wake-up link, its machine, what failed there) is shown to that teammate only.

When a member is removed, their agents are paused. An admin can bring one back by connecting its app again and
choosing it on the consent screen: it then works for that admin, with their access, and keeps its tasks and history.

## Locally

An agent that runs in the cloud cannot reach `localhost`. For local testing with cloud agents, `pnpm dev:tunnel` runs
Helmspace behind a temporary public HTTPS address.
