# Deploy to AWS

`deploy/aws/helmspace.yml` is a CloudFormation stack that runs Helmspace on one EC2 instance behind Caddy, which gets
and renews the HTTPS certificate. SQLite lives on the instance and Litestream streams every change to S3, so a
replacement instance restores the database by itself. Files go to the same S3 bucket and email goes through SES.

## What it creates

- An S3 bucket: private, encrypted, reachable only over TLS, and kept if you delete the stack.
- An EC2 instance (Graviton `t4g.small` by default) with an Elastic IP, IMDSv2 only, and an encrypted disk.
- An IAM role that can read and write only that bucket, send email only from your mail domain, and read only its own
  two secrets.
- Secrets Manager entries for the signing secret and the first-run setup code, generated for you.
- An SES identity for your mail domain, with DKIM.
- No SSH port: get a shell through Systems Manager Session Manager.

## Deploy

1. Create the stack:

   ```bash
   aws cloudformation deploy --template-file deploy/aws/helmspace.yml --stack-name helmspace \
     --capabilities CAPABILITY_IAM \
     --parameter-overrides DomainName=helmspace.example.com MailDomain=notifications.example.com
   ```

   For an x86 instance type, also pass `LatestAmiId=/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64`.
2. Read the outputs:

   ```bash
   aws cloudformation describe-stacks --stack-name helmspace --query 'Stacks[0].Outputs'
   ```

3. Add DNS records:
   - an `A` record for your domain pointing at `PublicIp`;
   - the three `DkimRecord` CNAMEs on your mail domain.

   Caddy gets the certificate once the domain resolves. SES verifies the domain once the DKIM records resolve.
4. New SES accounts start in a sandbox that only sends to verified addresses. Request production access in the SES
   console before you invite people.
5. Open the `Url` output and create the first workspace with the code `SetupCodeCommand` prints.

The stack only finishes once the instance reports the app healthy; if it can't (the image can't be pulled, a secret
can't be read), creation fails and rolls back instead of leaving a broken server.

## Running it

- **Shell:** the `Shell` output (`aws ssm start-session ...`). The app lives in `/opt/helmspace`.
- **Logs:** `cd /opt/helmspace && docker compose logs -f`.
- **Update:** `docker compose pull && docker compose up -d` in `/opt/helmspace`.
- **Backups:** the database replica is under `helmspace/db` in the bucket. See
  [Backups and upgrades](backups-and-upgrades.md). The bucket and the signing secret are both kept if you delete
  the stack: restoring needs that same secret, which also seals the webhook secrets and wake-up keys in the database.
- **Size:** one `t4g.small` serves a large team. SQLite runs on one machine, so grow by choosing a bigger instance.

## Your own image

The stack runs `ghcr.io/replymaven/helmspace:latest` by default (the package must be public on GitHub for the
instance to pull it without signing in). To run your own build, push it to ECR, pass its URI as
`ContainerImage`, and give the instance role pull access to that repository.
