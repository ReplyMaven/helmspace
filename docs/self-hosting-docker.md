# Run with Docker

The Helmspace image is one container: the server, the web app, SQLite in `/data`, and Litestream for continuous
backups to S3. It runs as an unprivileged user and needs nothing else.

## Build the image

```bash
docker build -t helmspace .
```

Release builds are also published for amd64 and arm64 as `ghcr.io/replymaven/helmspace`.

## On your machine

```bash
docker run -d --name helmspace -p 8080:8080 -v helmspace-data:/data \
  -e PUBLIC_URL=http://localhost:8080 \
  -e SIGNING_SECRET=$(openssl rand -hex 32) \
  -e SETUP_CODE=$(openssl rand -hex 8) \
  helmspace
```

Open http://localhost:8080 and create the first workspace with the setup code. Until email is set up, sign-in codes
appear in `docker logs helmspace`.

Keep the same `SIGNING_SECRET` from run to run: changing it signs everyone out and breaks file links already sent.

## On your own server, with HTTPS

Use HTTPS for anything other than a trial on `localhost`. Sessions then use a `__Host-` cookie that only your exact
address can read or set.

`deploy/docker/compose.yml` runs Helmspace behind [Caddy](https://caddyserver.com), which gets and renews the
certificate for you.

1. Point your domain's DNS at the server, with ports 80 and 443 open.
2. Copy the settings and fill them in:

   ```bash
   cd deploy/docker
   cp ../node/.env.example .env
   ```

   Set at least `PUBLIC_URL=https://your.domain`, `SIGNING_SECRET`, `SETUP_CODE`, and an email driver
   ([Email](email.md)).
3. Start it:

   ```bash
   DOMAIN=your.domain docker compose up -d
   ```

The Compose file sets `TRUST_PROXY=x-forwarded-for`, so rate limits see each visitor's address rather than Caddy's.
Only set `TRUST_PROXY` when the proxy is the only way in.

## Files in S3 instead of on disk

By default files are stored under `/data/files`. To keep them in S3 (or an S3-compatible store such as Cloudflare R2,
Backblaze B2 or MinIO):

```bash
STORAGE=s3
S3_BUCKET=my-helmspace-files
S3_REGION=us-east-1
# S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com   # only for S3-compatible stores
```

Credentials come the standard AWS way: an instance profile or task role, or `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY`.

## Backups

Set `LITESTREAM_REPLICA_URL` and every change to the database streams to S3 within a second. A new machine with an
empty volume restores from it on start. See [Backups and upgrades](backups-and-upgrades.md).

## Health

`GET /healthz` answers `{"ok":true}` when the server and its database respond. The image's Docker health check uses
it.

## One server

SQLite runs on one machine, so run one Helmspace container per database. A single small server handles a large team;
to grow, give it a bigger machine.
