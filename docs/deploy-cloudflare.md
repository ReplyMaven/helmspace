# Deploy to Cloudflare

On Cloudflare, one Worker serves everything. D1 holds the data, R2 holds files, and a Durable Object per workspace
keeps the live-update connections. There are no servers to run.

All commands run from `deploy/cloudflare`.

1. Create the database and the two buckets (task files, profile photos), and put the database id in
   `wrangler.jsonc` (`database_id`):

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

4. Set the secrets. `SIGNING_SECRET` signs sessions, file links and tokens (use `openssl rand -hex 32`);
   `SETUP_CODE` lets the first person create the workspace.

   ```bash
   pnpm exec wrangler secret put SIGNING_SECRET
   pnpm exec wrangler secret put SETUP_CODE
   ```

5. Set up email ([Email](email.md)). With Cloudflare Email Service, the `MAIL_FROM` domain must be onboarded:

   ```bash
   pnpm exec wrangler email sending enable notifications.example.com
   ```

6. Build the web app and deploy:

   ```bash
   pnpm run deploy
   ```

Open `PUBLIC_URL` and create the first workspace with the setup code.

## Notes

- `FILES_URL` (optional) serves uploaded files from a separate origin, such as a second custom domain on the same
  Worker. Recommended in production.
- D1 keeps 30 days of point-in-time history: `wrangler d1 time-travel restore` rolls the database back.
- Keep your production settings in a separate `wrangler.production.jsonc` (ignored by git) and deploy with
  `wrangler deploy -c wrangler.production.jsonc`.
