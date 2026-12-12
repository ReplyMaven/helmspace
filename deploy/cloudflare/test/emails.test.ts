import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { encodeDisplayName, fromFor, sesMailer } from '../../../packages/mail/src';
import { C, markdown, R } from '../../../packages/core/src/services/email-kit';
import { sentMail } from '../src';
import { advance, bootstrap, call, connectAgent, mcpClient, ok, runScheduled, setNow, signIn, T0 } from './helpers';

const MIN = 60_000;
const to = (addr: string) => sentMail.filter((m) => m.to === addr);

/** Olivia owns Acme; Sam is a member. The clock is pinned, so the five-minute wait is exact. */
async function team() {
  setNow(T0);
  const { ws, owner, ownerActorId } = await bootstrap();
  await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
  const sam = await signIn('sam@acme.test', 'Sam Ortiz');
  const samActorId = (await ok(`/api/w/${ws}`, { token: sam })).you.actorId as string;
  sentMail.length = 0;
  return { ws, owner, ownerActorId, sam, samActorId };
}

describe('Email tokens', () => {
  it('match the app’s tokens of the same name', () => {
    const app = (name: string) => new RegExp(`\\s--${name}:\\s*([^;]+);`).exec(env.APP_CSS)?.[1]?.trim();
    const kebab = (k: string) => k.replace(/([A-Z])/g, '-$1').replace(/(\d)/, '-$1').toLowerCase();
    for (const [k, v] of Object.entries(C)) expect([k, app(kebab(k))]).toEqual([k, v]);
    for (const [k, v] of Object.entries(R)) expect([k, app(k === 'base' ? 'r' : `r-${k}`)]).toEqual([k, `${v}px`]);
  });
});

describe('Email text', () => {
  it('reads a message the way the app shows it: line breaks, a list right after a line, headings, bare links', () => {
    const m = markdown('**What I checked**\n- Gmail thread\n- Your draft\nLine one\nLine two\n\n### Next\nSee https://example.com/x.', { names: () => 'Aki', max: 1000 });
    expect(m.html).toMatch(/<strong[^>]*>What I checked<\/strong><\/p>.*<ul[^>]*><li[^>]*>Gmail thread<\/li><li[^>]*>Your draft<\/li><\/ul>/s);
    expect(m.html).toContain('Line one<br>Line two');
    expect(m.html).toContain('<strong style="font-weight:600">Next</strong>');
    expect(m.html).toContain('<a href="https://example.com/x"');
    expect(m.text).toBe('What I checked\n\n- Gmail thread\n- Your draft\n\nLine one\nLine two\n\nNext\n\nSee https://example.com/x.');
  });
});

describe('Sender address', () => {
  const from = 'Helmspace <helmspace@notifications.helmspace.test>';

  it('sends a workspace’s email from its slug, at the configured sender’s domain', () => {
    expect(fromFor(from)).toBe(from);
    expect(fromFor(from, 'Olivia')).toBe('"Olivia via Helmspace" <helmspace@notifications.helmspace.test>');
    expect(fromFor(from, 'Olivia', 'acme-marketing')).toBe('"Olivia via Helmspace" <acme-marketing@notifications.helmspace.test>');
    expect(fromFor(from, undefined, 'acme')).toBe('"Helmspace" <acme@notifications.helmspace.test>');
    expect(fromFor('hi@x.co', undefined, 'acme')).toBe('"Helmspace" <acme@x.co>');
  });

  it('never puts anything but a-z, 0-9 and hyphens before the @', () => {
    expect(fromFor(from, undefined, ' Acme Co!!<x@evil.com> ')).toBe('"Helmspace" <acme-co-x-evil-com@notifications.helmspace.test>');
    // Nothing usable left: the configured address as it is.
    expect(fromFor(from, undefined, '!!!')).toBe(from);
  });

  it('invites and task emails carry the workspace’s slug; sign-in codes do not', async () => {
    const { ws, owner } = await bootstrap();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
    expect(to('sam@acme.test').at(-1)?.fromLocal).toBe(ws);
    await ok('/api/auth/code', { body: { email: 'sam@acme.test' } });
    expect(to('sam@acme.test').at(-1)?.subject).toMatch(/\d{6}/);
    expect(to('sam@acme.test').at(-1)?.fromLocal).toBeUndefined();
  });
});

describe('Amazon SES', () => {
  const creds = async () => ({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', sessionToken: 'role-session' });

  it('sends one signed SendEmail call from the workspace’s address', async () => {
    const seen: Request[] = [];
    const ses = sesMailer({
      region: 'eu-west-1', from: 'Helmspace <helmspace@notifications.helmspace.test>', credentials: creds, configurationSet: 'helmspace',
      fetch: async (input, init) => { seen.push(new Request(input, init)); return new Response('{"MessageId":"m1"}'); },
    });
    await ses.send({ to: 'sam@acme.test', fromName: 'Olivia', fromLocal: 'acme', subject: 'Olivia assigned you MKT-1', text: 'Plain', html: '<p>Rich</p>' });
    const req = seen[0]!;
    expect(req.url).toBe('https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails');
    expect(req.method).toBe('POST');
    expect(req.headers.get('Authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/eu-west-1\/ses\/aws4_request, SignedHeaders=[^,]+, Signature=[0-9a-f]{64}$/);
    expect(req.headers.get('X-Amz-Security-Token')).toBe('role-session');
    expect(await req.json()).toEqual({
      FromEmailAddress: '"Olivia via Helmspace" <acme@notifications.helmspace.test>',
      Destination: { ToAddresses: ['sam@acme.test'] },
      Content: { Simple: {
        Subject: { Data: 'Olivia assigned you MKT-1', Charset: 'UTF-8' },
        Body: { Text: { Data: 'Plain', Charset: 'UTF-8' }, Html: { Data: '<p>Rich</p>', Charset: 'UTF-8' } },
      } },
      ConfigurationSetName: 'helmspace',
    });
  });

  it('fails loudly when SES refuses, so the caller logs it', async () => {
    const ses = sesMailer({ region: 'us-east-1', from: 'hi@x.co', credentials: creds, fetch: async () => new Response('MessageRejected', { status: 400 }) });
    await expect(ses.send({ to: 'a@b.co', subject: 's', text: 't', html: 'h' })).rejects.toThrow('SES failed: 400 MessageRejected');
  });

  it('encodes a display name outside ASCII as a MIME word, and leaves ASCII alone', () => {
    expect(encodeDisplayName('"José via Helmspace" <acme@x.co>')).toBe('=?UTF-8?B?Sm9zw6kgdmlhIEhlbG1zcGFjZQ==?= <acme@x.co>');
    expect(encodeDisplayName('"Olivia via Helmspace" <acme@x.co>')).toBe('"Olivia via Helmspace" <acme@x.co>');
    expect(encodeDisplayName('hi@x.co')).toBe('hi@x.co');
  });
});

describe('Desktop notifications', () => {
  it('the counts tell a new item from old, even on a task already unread', async () => {
    const { ws, owner, sam, samActorId } = await team();
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Check the copy', assigneeIds: [samActorId] } });
    const before = await ok(`/api/w/${ws}/counts`, { token: sam });
    await ok(`/api/w/${ws}/tasks/${task.id}/comments`, { token: owner, body: { body: `@[actor:${samActorId}] the hero line` } });
    const after = await ok(`/api/w/${ws}/counts`, { token: sam });
    expect(after.inboxUnread).toBe(before.inboxUnread);
    expect(after.inboxLatest).toBeGreaterThan(before.inboxLatest);
  });
});

describe('Task emails', () => {
  it('waits five minutes, then emails a person once about what is still unread', async () => {
    const { ws, owner, samActorId } = await team();
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Scan the sitemap', description: 'List the **missing** URLs.', priority: 2, assigneeIds: [samActorId] } });

    advance(4 * MIN);
    await runScheduled();
    expect(to('sam@acme.test')).toHaveLength(0);

    advance(2 * MIN);
    await runScheduled();
    const [mail] = to('sam@acme.test');
    expect(mail?.subject).toBe(`Olivia assigned you ${task.ref}`);
    expect(mail?.fromName).toBe('Olivia');
    expect(mail?.fromLocal).toBe(ws);
    expect(mail?.html).toContain('Scan the sitemap');
    expect(mail?.html).toContain('<strong style="font-weight:600">missing</strong>');
    expect(mail?.html).toContain('High');
    expect(mail?.text).toContain(`/w/${ws}/t/${task.ref}`);

    advance(10 * MIN);
    await runScheduled();
    expect(to('sam@acme.test')).toHaveLength(1);
  });

  it('sends nothing for what was read in time, for starter tasks, or for a kind the person turned off', async () => {
    const { ws, owner, ownerActorId, sam, samActorId } = await team();
    // The owner's starter tasks are assigned to her: they never email.
    const read = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Read in the app', assigneeIds: [samActorId] } });
    const inbox = await ok(`/api/w/${ws}/inbox`, { token: sam });
    await ok(`/api/w/${ws}/inbox/read`, { token: sam, body: { itemIds: inbox.filter((i: any) => i.task?.id === read.id).map((i: any) => i.id) } });

    // Sam turns off emails about assignments, and desktop ones about mentions; mentions still email.
    await ok('/api/me', { method: 'PATCH', token: sam, body: { notifications: { 'email.assigned': false, 'desktop.mentioned': false } } });
    await ok('/api/me', { method: 'PATCH', token: sam, body: { notifications: { 'email.assigned': false } } });
    expect((await ok('/api/me', { token: sam })).user.notificationsOff).toEqual(['email.assigned', 'desktop.mentioned']);
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Muted', assigneeIds: [samActorId] } });
    const other = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Loud', assigneeIds: [ownerActorId] } });
    await ok(`/api/w/${ws}/tasks/${other.id}/comments`, { token: owner, body: { body: `@[actor:${samActorId}] can you look?` } });

    advance(6 * MIN);
    await runScheduled();
    expect(sentMail.map((m) => m.subject)).toEqual([`Olivia mentioned you on ${other.ref}`]);

    // Turned back on, new assignments email again; what came while it was off stays in the inbox only.
    await ok('/api/me', { method: 'PATCH', token: sam, body: { notifications: { 'email.assigned': true } } });
    expect((await ok('/api/me', { token: sam })).user.notificationsOff).toEqual(['desktop.mentioned']);
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Loud too', assigneeIds: [samActorId] } });
    advance(6 * MIN);
    await runScheduled();
    expect(to('sam@acme.test').map((m) => m.subject).at(-1)).toMatch(/^Olivia assigned you MKT-\d+$/);
    expect(to('sam@acme.test')).toHaveLength(2);
    // Unknown keys are refused.
    expect((await call('/api/me', { method: 'PATCH', token: sam, body: { notifications: { 'email.everything': false } } })).status).toBe(400);
  });

  it('tells the person an agent needs them, with its question', async () => {
    const { ws, owner } = await team();
    const claude = await connectAgent(ws, owner, 'Claude');
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Pick the hook', assigneeIds: [claude.actorId] } });
    const { mustTool } = await mcpClient(ws, claude.token);
    await mustTool('request_review', { taskId: task.ref, message: 'Lead with page weight or with blocking scripts?\n\n- 3.3 MB page\n- 41 scripts' });

    advance(6 * MIN);
    await runScheduled();
    const [mail] = to('owner@acme.test');
    expect(mail?.subject).toBe(`Claude needs you on ${task.ref}`);
    expect(mail?.fromName).toBe('Claude');
    expect(mail?.html).toContain('needs you');
    expect(mail?.html).toContain('<li style="margin:0 0 4px">41 scripts</li>');
    expect(mail?.html).toContain('/email/claude.png');
    expect(mail?.text).toContain('Lead with page weight or with blocking scripts?');
  });

  it('groups several comments on one task into one email, newest three shown', async () => {
    const { ws, owner, ownerActorId } = await team();
    const claude = await connectAgent(ws, owner, 'Claude');
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Draft the post' } });
    const { mustTool } = await mcpClient(ws, claude.token);
    for (const n of [1, 2, 3, 4]) await mustTool('add_comment', { taskId: task.ref, body: `Draft ${n} is up, @[actor:${ownerActorId}].` });

    advance(6 * MIN);
    await runScheduled();
    const mails = to('owner@acme.test');
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toBe(`4 new comments on ${task.ref}`);
    expect(mails[0]!.html).toContain('1 earlier comment');
    expect(mails[0]!.html).not.toContain('Draft 1 is up');
    expect(mails[0]!.html).toContain('Draft 4 is up, <span class="c-mention" style="color:#1769aa;font-weight:500">@Olivia</span>.');
  });

  it('says an agent finished, with its summary, and escapes what agents write', async () => {
    const { ws, owner, ownerActorId } = await team();
    const claude = await connectAgent(ws, owner, 'Claude');
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Write it up', assigneeIds: [ownerActorId, claude.actorId] } });
    const { mustTool } = await mcpClient(ws, claude.token);
    await mustTool('complete_task', { taskId: task.ref, summary: 'Done. <script>alert(1)</script> See [the sheet](https://example.com/s).' });

    advance(6 * MIN);
    await runScheduled();
    const [mail] = to('owner@acme.test');
    expect(mail?.subject).toBe(`Claude finished ${task.ref}, for your review`);
    expect(mail?.html).toContain('finished it, for your review');
    expect(mail?.html).toContain(`Review ${task.ref}`);
    expect(mail?.html).not.toContain('<script>');
    expect(mail?.html).toContain('&lt;script&gt;');
    expect(mail?.html).toContain('<a href="https://example.com/s"');
  });

  it('dresses the sign-in code and invite emails in the same layout', async () => {
    const { ws, owner } = await bootstrap();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'priya@acme.test' } });
    const [invite] = to('priya@acme.test');
    expect(invite?.subject).toBe('Olivia invited you to Acme Marketing');
    expect(invite?.fromName).toBe('Olivia');
    expect(invite?.html).toContain('Join Acme Marketing');
    expect(invite?.text).toContain('/login?email=priya%40acme.test');
    // Light, with a dark mode for clients that follow the system.
    expect(invite?.html).toContain('<meta name="color-scheme" content="light dark">');
    expect(invite?.html).toContain('@media (prefers-color-scheme: dark)');

    await signIn('priya@acme.test', 'Priya');
    const code = to('priya@acme.test').find((m) => /is your Helmspace code$/.test(m.subject));
    expect(code?.html).toContain('Your sign-in code');
  });
});
