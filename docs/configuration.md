# Configuration

The Docker image and the Node server read these environment variables. On Cloudflare, the same names go in
`wrangler.jsonc` (`vars`) or are set as secrets. `deploy/node/.env.example` has them all with comments.

## Required

| Setting | What it does |
|---|---|
| `PUBLIC_URL` | The address people open, without a path, e.g. `https://helmspace.example.com`. |
| `SIGNING_SECRET` | Signs file and upload links, sign-in codes and consent forms, and encrypts the tokens and webhook secrets stored in the database. At least 32 characters: `openssl rand -hex 32`. Keep it secret, and change it only by [rotating it](#rotating-the-signing-secret). |
| `SETUP_CODE` | Lets the first person create the workspace. With an `https` `PUBLIC_URL` it must be at least 16 characters: `openssl rand -hex 16`. Remove it once the workspace exists. |

## Email

| Setting | What it does |
|---|---|
| `EMAIL_DRIVER` | `ses`, `resend` or `console`. `console` prints emails, sign-in codes included, to the log: for trials only. With an `https` `PUBLIC_URL` it must be set explicitly. On Cloudflare also `cloudflare`. |
| `MAIL_FROM` | The sender, e.g. `Helmspace <helmspace@notifications.example.com>`. Required unless `console`. |
| `SES_REGION` | The SES region, when `EMAIL_DRIVER=ses`. The Node server and the Docker image fall back to `AWS_REGION`; on Cloudflare it is required. |
| `SES_CONFIGURATION_SET` | Optional SES configuration set. |
| `RESEND_API_KEY` | The Resend key, when `EMAIL_DRIVER=resend`. |

## Storage

| Setting | What it does |
|---|---|
| `DATA_DIR` | Where the database and files live. Default `/data`; mount a volume here. |
| `DATABASE_PATH` | The SQLite file. Default `DATA_DIR/helmspace.db`. |
| `STORAGE` | `disk` (default, under `DATA_DIR/files`) or `s3`. |
| `S3_BUCKET`, `S3_REGION` | The bucket, when `STORAGE=s3`. |
| `S3_PREFIX` | A folder inside the bucket, so files and backups can share it. |
| `S3_ENDPOINT` | Only for S3-compatible stores (R2, B2, MinIO). |
| `FILES_URL` | A separate origin for uploaded files, pointing at the same server. Recommended in production. Defaults to `PUBLIC_URL`. |
| `LITESTREAM_REPLICA_URL` | Turns on continuous database backups, e.g. `s3://my-bucket/helmspace/db`. Docker image only. |

## AWS credentials

Needed for SES, S3 and Litestream only when there is no instance profile or task role.

| Setting | What it does |
|---|---|
| `AWS_REGION` | The default region for SES and S3, when `SES_REGION` or `S3_REGION` is not set. Not read on Cloudflare. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | An IAM user's key pair. Prefer a role where you can. |

## Network

| Setting | What it does |
|---|---|
| `PORT`, `HOST` | Where the server listens. Default `8080` on `0.0.0.0`. |
| `TRUST_PROXY` | Behind a reverse proxy that is the only way in, the header it adds the visitor's address to, usually `x-forwarded-for` (the last entry is used). Without it, the connecting address is used. Never name a header the proxy passes through from visitors. The header is only read when the proxy connects from a loopback or private address. |

## Other

| Setting | What it does |
|---|---|
| `LANDING_PAGE` | `true` shows signed-out visitors the Helmspace product page at `/`. Only helmspace.sh uses it. Leave it unset and `/` opens on sign-in. |

## Rotating the signing secret

Replace `SIGNING_SECRET` when it may have leaked, when it is shorter than 32 characters (older versions allowed that,
and the server now refuses to start with one), or when your policy says so. Setting a new one on its own would break
what the old one encrypted: GitHub connections, public links, agent wake-ups and event webhooks. Rotate it instead:

1. Make a new secret: `openssl rand -hex 32`.
2. Set `SIGNING_SECRET_PREVIOUS` to the secret in use now and `SIGNING_SECRET` to the new one, then restart.
3. Within a minute the server encrypts what is stored again with the new secret, and logs
   `secrets: re-sealed with the new SIGNING_SECRET`. Meanwhile everything made with the old secret keeps working.
4. A little over a day later, remove `SIGNING_SECRET_PREVIOUS` and restart. Links and codes signed with the old
   secret have expired by then: upload links last 24 hours, file links at most two, sign-in codes and consent forms
   less. Remove it sooner and only those stop working: an agent's upload in progress fails and it asks for a new
   link, an open file needs a reload.

If the log warns that stored values open with neither secret, `SIGNING_SECRET_PREVIOUS` is not the secret that was in
use. Fix it before removing anything. After a leak, keep step 4 short (an hour or two, once the log line appears):
until then the old secret still signs valid links.

On Cloudflare, deploy the new version and both secrets together, so no request runs with only one of them. Put them in
a file you do not commit, e.g. `secrets.json` with `{"SIGNING_SECRET": "…", "SIGNING_SECRET_PREVIOUS": "…"}`:

```bash
pnpm exec wrangler deploy --secrets-file secrets.json && rm secrets.json
# A day later:
pnpm exec wrangler secret delete SIGNING_SECRET_PREVIOUS
```

## Tips

- If a setting is missing or wrong, the server refuses to start and lists every problem at once.
- Over plain `http://`, sessions use an ordinary cookie, so trying it on `localhost` works. Use HTTPS everywhere else.
