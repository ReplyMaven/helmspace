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

4. Set the secrets. `SIGNING_SECRET` signs links and codes and encrypts stored tokens (use `openssl rand -hex 32`;
   to change it later, see [rotating the signing secret](configuration.md#rotating-the-signing-secret));
   `SETUP_CODE` lets the first person create the workspace. On an `https` `PUBLIC_URL` the setup code must be at
   least 16 characters (`openssl rand -hex 16`).

   ```bash
   pnpm exec wrangler secret put SIGNING_SECRET
   pnpm exec wrangler secret put SETUP_CODE
   ```

5. Set up email ([Email](email.md)). Set `MAIL_FROM` in `wrangler.jsonc` (`vars`) to your sender, e.g.
   `Helmspace <helmspace@notifications.example.com>`, and `EMAIL_DRIVER` to `cloudflare` (the default), `resend` or
   `ses`. With Cloudflare Email Service, the `MAIL_FROM` domain must be onboarded:

   ```bash
   pnpm exec wrangler email sending enable notifications.example.com
   ```

   With `ses`, set `SES_REGION` in `vars` (the Worker does not fall back to `AWS_REGION`) and the
   `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` secrets. With `resend`, set the `RESEND_API_KEY` secret.

6. Build the web app and deploy:

   ```bash
   pnpm run deploy
   ```

   This builds the web app into `apps/web/dist`, which the Worker serves, then runs `wrangler deploy`. If you run
   `wrangler deploy` yourself, run `pnpm build` from the repository root first.

Open `PUBLIC_URL` and create the first workspace with the setup code.

## Notes

- `FILES_URL` (optional) serves uploaded files from a separate origin, such as a second custom domain on the same
  Worker. Recommended in production.
- D1 keeps 30 days of point-in-time history: `wrangler d1 time-travel restore` rolls the database back.
- Keep your production settings in a separate `wrangler.production.jsonc` (ignored by git): copy `wrangler.jsonc`
  and change what you need. To deploy it, run `pnpm build` from the repository root, then
  `pnpm exec wrangler deploy -c wrangler.production.jsonc` from `deploy/cloudflare`.
- Keep `assets.run_worker_first` as `wrangler.jsonc` has it, in a production config too. Besides the API, OAuth, MCP
  and file paths, it sends `/robots.txt`, `/sitemap.xml`, `/`, `/contact-sales` and `/s/*` (public share links) to
  the Worker. Without them, robots.txt and sitemap.xml fall through to the web app instead of the Worker's answers,
  and those pages' link previews lose their full image address.
