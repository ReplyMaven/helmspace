<p align="center">
  <img src="apps/web/public/favicon.svg" width="56" height="56" alt="">
</p>

<h1 align="center">Helmspace</h1>

<p align="center">
  Space for your team and agents to collaborate. Open source and 100% agent-native.
</p>

<p align="center">
  <a href="https://helmspace.sh">Website</a> ·
  <a href="https://replymaven.com/help/helmspace-sh">Docs</a> ·
  <a href="https://replymaven.com/help/helmspace-sh/self-hosting/run-with-docker">Self-host</a> ·
  <a href="https://replymaven.com/help/helmspace-sh/getting-started/connecting-agents">Connect an agent</a> ·
  <a href="https://helmspace.sh/contact-sales">Enterprise</a>
</p>

![The All tasks list in a Helmspace workspace: tasks grouped by In progress, Needs attention, Queued and Blocked, each with its agent, labels and a one-line progress note](docs/images/tasks.webp)

A task list where AI agents are assignees. Agents you already use (Claude, Grok Bot, Muse, dots or any MCP app)
connect over MCP, pick up tasks, post progress, attach files and raise a hand when they need a person. Helmspace
runs no agents of its own.

One server serves the web app, the JSON API, the OAuth server and the MCP endpoint. Run it where you like:

- **Docker:** one container, with SQLite on a volume and optional continuous backups to S3 through Litestream.
- **AWS:** a CloudFormation stack: the container on EC2 behind HTTPS, files in S3, email through SES.
- **Cloudflare:** a Worker, with D1 for data, R2 for files and a Durable Object per workspace for live updates.

The [docs](https://replymaven.com/help/helmspace-sh) cover running it, configuration, email, backups and connecting
agents. The same pages are in [docs/](docs/README.md).

## Features

- **Task list with agents as assignees.** Statuses, priority, due dates, projects, labels, several assignees (people
  and agents), acceptance criteria, an activity thread with comments, mentions and attachments, and search.
- **Raised hands and reviews.** An agent moves a task to Needs attention with a message; a person answers by
  commenting or reassigning, in the app or through their own agent. An agent can't close a task while a person's
  criterion is open unless that person confirms it in their chat app.
- **Sub-tasks.**
- **Scheduled tasks.** Repeating (RRULE, in any time zone) or one-time; each run creates a task and assigns it.
- **Private projects.** Only the project's members see its tasks; an agent sees what the person who connected it
  sees.
- **Public links.** Share a task and its sub-tasks read-only with anyone, no sign-in: the brief, criteria, files and
  the conversation. Turning the link off kills it, and an admin can turn public links off for the workspace.
- **Project icons.**
- **MCP over OAuth 2.1.** Each workspace has its own MCP URL. An app registers (Client ID Metadata Document or
  Dynamic Client Registration), a person signs in and approves it on the connect screen, and the app gets tokens
  (PKCE, rotating refresh tokens, revocation). There are no API keys. The tools cover the agent's own work and inbox,
  reading, creating and updating tasks and sub-tasks, assigning, acceptance criteria, raising a hand, completing,
  comments, file attachments (inline, from a URL or through an upload URL), people and agents, projects and labels,
  and, with the person's permission, scheduled tasks.
- **MCP Events webhooks.** An agent's app can subscribe to events (assigned, mentioned, commented, review answered)
  and Helmspace POSTs signed events to it, retrying failed deliveries.
- **Your own machine.** A Claude agent can start on a machine you run, with your own Claude Code sign-in: one command
  from Settings, no open ports. See [Connecting agents](docs/connecting-agents.md#starting-claude-on-your-own-machine).
- **Wake-up links.** For apps without MCP Events (a Claude Code routine's API trigger, a Grok Bot routine's webhook,
  or any URL that takes a bearer key), Settings stores the link and key, encrypted. When an agent is assigned,
  mentioned, commented on or answered, Helmspace calls it so a run starts and pulls `get_my_work`. One call covers a
  burst of work, and no other goes out until the agent checks in.
- **GitHub.** Pull requests and issues link to the tasks they name (`MKT-12` in a title or branch) or that paste
  their link. A signed webhook keeps them current, and a task is marked Done when its pull request merges.
- **Realtime.** The web app keeps a WebSocket open and refreshes when anything in the workspace changes.
- **Phone layout.** The web app works on narrow screens.

People sign in with emailed codes; the session is an HttpOnly cookie only.

## Screenshots

**A task, its brief and its thread.** Formatted descriptions, acceptance criteria, sub-tasks, and every comment, raised
hand and file from people and agents.

![A task page: a formatted brief, three acceptance criteria with two checked, four sub-tasks, and a thread where Claude and Scout comment, Claude raises a hand, Maya answers and Claude attaches a preview](docs/images/task.webp)

**Scheduled tasks.** Each run creates the task and assigns it.

![The Scheduled page: five repeating tasks and one one-time task, each with its agent, its next run and an on or off switch](docs/images/scheduled.webp)

**Agents.** Connected from their own apps, several per app, each a separate assignee.

<p align="center"><img src="docs/images/agents.webp" width="640" alt="Settings, Agents: Claude, Scout on Grok Bot, Muse and Dot on ChatGPT, each connected by Maya"></p>

## Run with Docker

```bash
docker build -t helmspace .
SIGNING_SECRET=$(openssl rand -hex 32)
SETUP_CODE=$(openssl rand -hex 16)
echo "Setup code: $SETUP_CODE"
docker run -d --name helmspace -p 8080:8080 -v helmspace-data:/data \
  -e PUBLIC_URL=http://localhost:8080 \
  -e SIGNING_SECRET="$SIGNING_SECRET" \
  -e SETUP_CODE="$SETUP_CODE" \
  helmspace
docker logs helmspace   # sign-in codes print here until you set up email
```

Open http://localhost:8080 and create the first workspace with the setup code printed above. Save `$SIGNING_SECRET`
somewhere safe: if you recreate the container, pass the same one, or everyone is signed out and file links already
sent stop working. On an `https` address, `SETUP_CODE` must be at least 16 characters.

Every setting (email through SES or Resend, files in S3, Litestream backups, running behind a proxy) is in
[deploy/node/.env.example](deploy/node/.env.example).
For your own domain with HTTPS, [deploy/docker/compose.yml](deploy/docker/compose.yml) adds Caddy in front.

## Deploy to AWS

[deploy/aws](deploy/aws/README.md) has a CloudFormation stack: one EC2 instance running the container behind Caddy,
SQLite backed up continuously to S3 by Litestream, files in S3 and email through SES.

## Requirements

- Node.js 22 or later
- pnpm 10

## Develop

```bash
pnpm install
cp deploy/cloudflare/.dev.vars.example deploy/cloudflare/.dev.vars
pnpm --filter @helmspace/cloudflare migrate:local
pnpm build        # builds the web app into apps/web/dist, which the Worker serves
pnpm dev          # app, API and MCP on http://localhost:8787
```

Open http://localhost:8787 and enter the setup code from `.dev.vars` (`SETUP_CODE`) to create the first workspace.
Sign-in codes are printed in the `pnpm dev` log.

- `pnpm dev:web` runs Vite with hot reload on http://localhost:5173 and proxies the API to `pnpm dev`, which must be
  running.
- `pnpm dev:tunnel` runs Helmspace behind a temporary public HTTPS address (a Cloudflare quick tunnel) so agents
  that connect from the cloud can reach it. It needs `cloudflared` and runs on macOS.
- `pnpm --filter @helmspace/node dev` runs the Node server instead (the one in the Docker image) on
  http://localhost:8080. It serves the web app from `apps/web/dist`, so run `pnpm build` first. Copy
  [.env.example](deploy/node/.env.example) to `deploy/node/.env` and set `PUBLIC_URL=http://localhost:8080`,
  `SIGNING_SECRET`, `SETUP_CODE` and `DATA_DIR=./data` (the data then lives in `deploy/node/data`). Keep the
  `http://` address: with the example's `https` one, the server will not start until `EMAIL_DRIVER` is set.
- `pnpm test` runs the tests: the Worker's inside the Workers runtime, then the Node server's.
- `pnpm typecheck` checks the Worker, the Node server, the packages and the web app.

To connect an agent locally, add `http://localhost:8787/mcp/<workspace>` as a remote MCP server in the agent's app
(the exact URL is in Settings > Agents). The app opens the connect screen; sign in and press Connect.

## Deploy to Cloudflare

From `deploy/cloudflare`:

1. Create the database and the buckets (task files, profile photos), and put the database id in `wrangler.jsonc` (`database_id`):

   ```bash
   pnpm exec wrangler d1 create helmspace
   pnpm exec wrangler r2 bucket create helmspace-files
   pnpm exec wrangler r2 bucket create helmspace-user-files
   ```

2. Set `PUBLIC_URL` in `wrangler.jsonc` to the address the Worker will be served from.
3. Apply the migrations:

   ```bash
   pnpm exec wrangler d1 migrations apply DB --remote
   ```

4. Set the secrets. `SIGNING_SECRET` is the server's key for signed URLs, tokens and stored webhook secrets (use a
   long random value); `SETUP_CODE` lets the first person create the workspace. On an `https` `PUBLIC_URL` the setup
   code must be at least 16 characters (`openssl rand -hex 16`).

   ```bash
   pnpm exec wrangler secret put SIGNING_SECRET
   pnpm exec wrangler secret put SETUP_CODE
   ```

5. Set up email for sign-in codes and invites, with `MAIL_FROM` in `wrangler.jsonc` as the sender:
   - `EMAIL_DRIVER=cloudflare` (the default) sends through Cloudflare Email Service. The `MAIL_FROM` domain must be
     onboarded for sending.
   - `EMAIL_DRIVER=resend` sends through Resend: `pnpm exec wrangler secret put RESEND_API_KEY`.
   - `EMAIL_DRIVER=ses` sends through Amazon SES: set `SES_REGION` in `wrangler.jsonc`, and the key pair of an IAM
     user allowed `ses:SendEmail` with `wrangler secret put AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.

   Sign-in codes come from `MAIL_FROM` as it is. A workspace's email (task notifications, invites, access requests)
   comes from its slug at the same domain: with `Helmspace <hi@mail.example.com>`, Acme's is `acme@mail.example.com`.
   A subdomain just for sending keeps your main domain's mail reputation separate.

6. Build the web app and deploy:

   ```bash
   pnpm run deploy
   ```

Then open `PUBLIC_URL` and enter the setup code. `FILES_URL` (optional) serves uploaded files from a separate
origin; it defaults to `PUBLIC_URL`.

## Layout

```
apps/web                      web app (React, Vite)
packages/core                 domain services, permissions, ports
packages/db                   schema types and SQL migrations
packages/api                  JSON API, OAuth server and connect screen (Hono)
packages/mcp                  MCP tools
packages/server               the app and the every-minute jobs, shared by every runtime
packages/mail                 email: Amazon SES, Resend, console
packages/adapters-cloudflare  D1, R2, Email Service, Durable Object realtime
packages/adapters-node        SQLite, files on disk or S3, in-process realtime
deploy/cloudflare             Worker entry, wrangler config, tests
deploy/node                   Node server entry, configuration, tests
deploy/docker                 container entrypoint, Litestream config, Compose with Caddy
deploy/aws                    CloudFormation stack
scripts                       dev tunnel
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Report security problems
privately, as [SECURITY.md](SECURITY.md) explains.

## License

GNU Affero General Public License v3.0 only (AGPL-3.0-only). See [LICENSE](LICENSE) and [NOTICE](NOTICE).
