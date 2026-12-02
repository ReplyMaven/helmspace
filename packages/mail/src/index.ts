/**
 * Email drivers that only need `fetch`, so the Cloudflare Worker and the Node server share them: Resend, Amazon SES
 * and the console. Cloudflare's own Email Service is a Worker binding and lives in adapters-cloudflare.
 */
import { AwsClient } from 'aws4fetch';
import type { Mailer, MailMessage } from '@helmspace/core';

/**
 * "Helmspace <hi@x.co>" sent for Olivia becomes "Olivia via Helmspace <hi@x.co>": her name, Helmspace's address.
 * With `local` (a workspace's slug), the name before the @ is swapped for it: "acme" sends from acme@x.co. The domain is
 * always the configured sender's, the one set up for sending.
 */
export function fromFor(from: string, name?: string, local?: string): string {
  const configured = /<([^>]+)>/.exec(from)?.[1] ?? from.trim();
  const at = configured.lastIndexOf('@');
  // Slugs are already a-z, 0-9 and single hyphens; anything else is folded the same way, never trusted as is.
  const part = local?.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  const addr = part && at > 0 ? `${part}${configured.slice(at)}` : configured;
  if (!name && addr === configured) return from;
  const brand = /^\s*"?([^"<]+?)"?\s*</.exec(from)?.[1] ?? 'Helmspace';
  // A display name is one line of a header: quotes, backslashes and every control character (not only CR and LF) go.
  return `"${(name ? `${name} via ${brand}` : brand).replace(/["\\\x00-\x1f\x7f]/g, '')}" <${addr}>`;
}

/** A subject is one header line too: control characters, line breaks among them, become spaces. */
export const subjectLine = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();

export function resendMailer(apiKey: string, from: string, f: typeof fetch = fetch): Mailer {
  return {
    async send(m) {
      const res = await f('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: fromFor(from, m.fromName, m.fromLocal), to: [m.to], subject: subjectLine(m.subject), text: m.text, html: m.html }),
      });
      if (!res.ok) throw new Error(`Resend failed: ${res.status} ${await res.text()}`);
    },
  };
}

export interface AwsCredentials { accessKeyId: string; secretAccessKey: string; sessionToken?: string }

export interface SesOptions {
  region: string;
  from: string;
  /**
   * Called for every email, so short-lived role credentials (an EC2 instance profile, an ECS task role) stay fresh:
   * pass a provider that caches and refreshes. A Worker passes its static key pair.
   */
  credentials: () => Promise<AwsCredentials>;
  /** An SES configuration set, for event publishing or a dedicated IP pool. */
  configurationSet?: string;
  fetch?: typeof fetch;
}

/** Amazon SES, through its v2 HTTP API (SendEmail, simple content). The From domain must be verified in SES. */
export function sesMailer(o: SesOptions): Mailer {
  const url = `https://email.${o.region}.amazonaws.com/v2/email/outbound-emails`;
  return {
    async send(m) {
      const aws = new AwsClient({ ...(await o.credentials()), region: o.region, service: 'ses' });
      const body = {
        FromEmailAddress: encodeDisplayName(fromFor(o.from, m.fromName, m.fromLocal)),
        Destination: { ToAddresses: [m.to] },
        Content: {
          Simple: {
            Subject: { Data: subjectLine(m.subject), Charset: 'UTF-8' },
            Body: { Text: { Data: m.text, Charset: 'UTF-8' }, Html: { Data: m.html, Charset: 'UTF-8' } },
          },
        },
        ...(o.configurationSet ? { ConfigurationSetName: o.configurationSet } : {}),
      };
      const req = await aws.sign(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const res = await (o.fetch ?? fetch)(req);
      if (!res.ok) throw new Error(`SES failed: ${res.status} ${await res.text()}`);
    },
  };
}

/**
 * SES takes a display name with characters outside ASCII ("José via Helmspace") only as a MIME encoded word.
 * Plain ASCII names pass through as they are.
 */
export function encodeDisplayName(from: string): string {
  const m = /^"(.*)"\s*(<[^>]+>)$/.exec(from);
  if (!m || /^[\x20-\x7e]*$/.test(m[1]!)) return from;
  const bytes = new TextEncoder().encode(m[1]!);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `=?UTF-8?B?${btoa(bin)}?= ${m[2]}`;
}

/** Logs emails instead of sending them; with `sink`, collects them silently (tests). */
export function consoleMailer(sink?: MailMessage[]): Mailer {
  return {
    async send(m) {
      if (sink) sink.push(m);
      else console.log(`[email] to=${m.to} subject=${m.subject}\n${m.text}`);
    },
  };
}
