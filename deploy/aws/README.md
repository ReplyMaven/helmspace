# Helmspace on AWS

`helmspace.yml` is a CloudFormation stack for one EC2 instance running the Helmspace container behind Caddy, which
gets and renews the HTTPS certificate. SQLite lives on the instance and Litestream streams every change to S3, so a
replacement instance restores the database by itself. Files go to the same S3 bucket and email goes through SES.

What it creates: an S3 bucket (private, encrypted, TLS only, kept if you delete the stack), an EC2 instance (Graviton
`t4g.small` by default) with an Elastic IP, an IAM role that can reach only that bucket, SES for your mail domain and
Session Manager, Secrets Manager entries for the signing secret and the first-run setup code, and an SES identity for
your mail domain. No SSH port is opened: use Session Manager for a shell.

## Deploy

1. Create the stack (console or CLI):

   ```bash
   aws cloudformation deploy --template-file deploy/aws/helmspace.yml --stack-name helmspace \
     --capabilities CAPABILITY_IAM \
     --parameter-overrides DomainName=helmspace.example.com MailDomain=notifications.example.com
   ```

2. Read the outputs: `aws cloudformation describe-stacks --stack-name helmspace --query 'Stacks[0].Outputs'`.
3. DNS: an `A` record for your domain to `PublicIp`, and the three `DkimRecord` CNAMEs on your mail domain. Caddy gets
   the certificate once the domain resolves; SES verifies the domain once the DKIM records resolve.
4. SES starts in its sandbox, where it only sends to verified addresses. Request production access in the SES console
   before inviting people.
5. Open `Url`, and create the first workspace with the code `SetupCodeCommand` prints.

## Operate

- Shell: the `Shell` output (`aws ssm start-session …`). The app is in `/opt/helmspace` (`docker compose logs -f`).
- Update: `docker compose pull && docker compose up -d` in `/opt/helmspace`.
- Backups: the database replica is under `helmspace/db` in the bucket. To restore elsewhere, run the image with the
  same `LITESTREAM_REPLICA_URL`, the same `SIGNING_SECRET` and an empty `/data`. The bucket and the signing secret
  are kept if you delete the stack.
- Size: one `t4g.small` serves a large team comfortably. SQLite runs on one machine, so scale up (a larger instance),
  not out.

`ContainerImage` defaults to the published image. To run your own build, push it to ECR and pass its URI (and give
the role `ecr:GetAuthorizationToken` and pull access).
