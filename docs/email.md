# Email

Helmspace sends three kinds of email: sign-in codes, invites and access requests, and notifications about tasks
(assigned, mentioned, needs your answer, done). People choose which notifications they get in their profile.

## Who it comes from

`MAIL_FROM` sets the sender, for example `Helmspace <helmspace@notifications.example.com>`.

- **Sign-in codes** come from that address as it is.
- **A workspace's email** comes from the workspace's slug at the same domain: Acme's is
  `acme@notifications.example.com`. People can filter each workspace's mail by its address.
- **When a person triggers an email**, it shows their name: "Olivia via Helmspace".

Send from a subdomain such as `notifications.example.com`, so your main domain's mail reputation stays separate. The
domain must be verified with your provider, and nobody reads replies to these addresses.

## Choose a provider

### Amazon SES

```bash
EMAIL_DRIVER=ses
SES_REGION=us-east-1
MAIL_FROM=Helmspace <helmspace@notifications.example.com>
```

1. Verify the domain in SES (Identities > Create identity > Domain) and add the DKIM records it shows.
2. Give the server permission to send: an instance profile or task role with `ses:SendEmail` on that identity, or an
   IAM user's key pair in `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.
3. New SES accounts are in a sandbox that only sends to verified addresses. Request production access.

The [AWS stack](deploy-aws.md) does steps 1 and 2 for you.

### Resend

```bash
EMAIL_DRIVER=resend
RESEND_API_KEY=re_...
MAIL_FROM=Helmspace <helmspace@notifications.example.com>
```

Verify the domain in Resend first.

### Cloudflare Email Service (Cloudflare deploys)

Set `EMAIL_DRIVER=cloudflare` and onboard the domain: `wrangler email sending enable notifications.example.com`.

### Console

`EMAIL_DRIVER=console` sends nothing: it prints each email, sign-in codes included, to the server log. Use it only to
try Helmspace on your own machine.

## Something isn't arriving

- Check the server log: a refused send is logged with the provider's reason.
- Confirm the domain is verified and its DKIM records resolve.
- With SES, check you are out of the sandbox.
- Look in spam, and check the domain has a DMARC record.
