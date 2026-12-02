# Configuration

The Docker image and the Node server read these environment variables. On Cloudflare, the same names go in
`wrangler.jsonc` (`vars`) or are set as secrets. `deploy/node/.env.example` has them all with comments.

## Required

| Setting | What it does |
|---|---|
| `PUBLIC_URL` | The address people open, without a path, e.g. `https://helmspace.example.com`. |
| `SIGNING_SECRET` | Signs sessions, file links, upload links and tokens. At least 32 characters: `openssl rand -hex 32`. Keep it secret and keep it stable. |
| `SETUP_CODE` | Lets the first person create the workspace. Remove it once the workspace exists. |

## Email

| Setting | What it does |
|---|---|
| `EMAIL_DRIVER` | `ses`, `resend` or `console`. `console` prints emails, sign-in codes included, to the log: for trials only. With an `https` `PUBLIC_URL` it must be set explicitly. On Cloudflare also `cloudflare`. |
| `MAIL_FROM` | The sender, e.g. `Helmspace <helmspace@notifications.example.com>`. Required unless `console`. |
| `SES_REGION` | The SES region, when `EMAIL_DRIVER=ses` (falls back to `AWS_REGION`). |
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
| `AWS_REGION` | The default region for SES and S3. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | An IAM user's key pair. Prefer a role where you can. |

## Network

| Setting | What it does |
|---|---|
| `PORT`, `HOST` | Where the server listens. Default `8080` on `0.0.0.0`. |
| `TRUST_PROXY` | Behind a reverse proxy that is the only way in, the header it adds the visitor's address to, usually `x-forwarded-for` (the last entry is used). Without it, the connecting address is used. Never name a header the proxy passes through from visitors. |

## Other

| Setting | What it does |
|---|---|
| `LANDING_PAGE` | `true` shows signed-out visitors the Helmspace product page at `/`. Only helmspace.sh uses it. Leave it unset and `/` opens on sign-in. |

## Tips

- If a setting is missing or wrong, the server refuses to start and lists every problem at once.
- Over plain `http://`, sessions use an ordinary cookie, so trying it on `localhost` works. Use HTTPS everywhere else.
