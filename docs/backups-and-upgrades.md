# Backups and upgrades

## Backups with Litestream (Docker and AWS)

The Docker image includes [Litestream](https://litestream.io). Set `LITESTREAM_REPLICA_URL` and it streams every
change to the database to S3 about once a second, while Helmspace runs.

```bash
LITESTREAM_REPLICA_URL=s3://my-bucket/helmspace/db
```

For an S3-compatible store, add its endpoint: `s3://my-bucket/helmspace/db?endpoint=https://...`. Credentials come
from the instance profile or task role, or from `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.

### Restoring

When the container starts with an empty `/data` and the replica has data, it restores the database before the server
starts. To move to a new machine, or recover from a lost disk, start the container there with the same
`LITESTREAM_REPLICA_URL` and `SIGNING_SECRET`. Sessions, tasks and settings come back as they were.

Only one server may write to a replica at a time. Stop the old one before starting the new one. Keep
`SIGNING_SECRET` with your backups: it also seals the webhook secrets and wake-up keys stored in the database, and
without it those stop working after a restore.

Files are not in the database. With `STORAGE=s3` they are already in S3. With `STORAGE=disk`, back up
`/data/files` yourself, or switch to S3.

### Without Litestream

Copy the database safely while Helmspace runs:

```bash
docker exec helmspace node -e "require('better-sqlite3')('/data/helmspace.db').backup('/data/backup.db').then(()=>console.log('done'))"
```

Then copy `/data/backup.db` and `/data/files` somewhere else.

## Backups on Cloudflare

D1 keeps 30 days of history. `wrangler d1 time-travel restore DB --bookmark=<bookmark>` rolls back to any moment in
that window; `wrangler d1 export` takes a full SQL dump to keep.

## Upgrading

1. Read the release notes for anything you need to do.
2. Take a backup (with Litestream running, you already have one).
3. Get the new image and restart. With the published image (`deploy/docker/compose.yml` and the AWS stack run it),
   from the folder with `compose.yml`:

   ```bash
   docker compose pull && docker compose up -d
   ```

   If you build the image from source (`build: ../..` in `compose.yml`), from the repository:

   ```bash
   git pull && docker compose -f deploy/docker/compose.yml up -d --build
   ```

   With plain `docker run`, pull or build the new image, then remove the container and start it again with the same
   settings and volume.

The server applies new database migrations by itself when it starts. On Cloudflare, run
`wrangler d1 migrations apply DB --remote` before `pnpm run deploy`.

If the new version refuses to start because `SIGNING_SECRET` is shorter than 32 characters, replace it as in
[Rotating the signing secret](configuration.md#rotating-the-signing-secret): nothing stored is lost.
