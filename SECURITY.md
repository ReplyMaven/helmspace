# Security

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub:
[Report a vulnerability](https://github.com/ReplyMaven/helmspace/security/advisories/new).

Include what you found, how to reproduce it, and what an attacker could do with it. We will acknowledge your report,
keep you updated while we fix it, and credit you in the advisory unless you prefer otherwise.

## Supported versions

Security fixes go into the latest release and the `main` branch.

## Running Helmspace safely

- Serve it over HTTPS. Sessions then use a `__Host-` cookie that only this exact origin can read or set.
- Use a long random `SIGNING_SECRET` (`openssl rand -hex 32`), keep it out of version control, and remove
  `SETUP_CODE` once the first workspace exists.
- Serve uploaded files from a separate origin (`FILES_URL`), so a file someone uploads can never run with the app's
  cookies.
- Behind a reverse proxy, set `TRUST_PROXY` only if the proxy is the only way in; otherwise per-IP rate limits can be
  dodged with a forged header.
