import { z } from 'zod';
import type { MailMessage } from '../ports';
import { escapeHtml as e } from '../util';
import { AV, avatar, brandLabel, buttons, codeDisplay, heading, page, para, personCard, S, small, stack, workspaceLabel, workspaceMark, type MailActor, type MailWorkspace } from './email-kit';

export const email = z.string().trim().toLowerCase().email().max(254);

export const domainOf = (addr: string) => addr.slice(addr.lastIndexOf('@') + 1).toLowerCase();

/** Anyone can get an address at these, so they cannot stand for an organization. */
const PUBLIC_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.net', 'gmx.de', 'web.de', 'mail.com', 'yandex.com', 'yandex.ru', 'zoho.com',
  'fastmail.com', 'hey.com', 'tutanota.com', 'tuta.io', 'qq.com', '163.com', '126.com', 'mail.ru', 'example.com', 'example.org', 'example.net',
]);
export const isPublicMailDomain = (d: string) => PUBLIC_MAIL.has(d.toLowerCase());

export function signInCodeMail(publicUrl: string, to: string, code: string): MailMessage {
  const host = new URL(publicUrl).host;
  return {
    to,
    subject: `${code} is your Helmspace code`,
    text: `Your Helmspace sign-in code is ${code}. It works for 10 minutes.\n\nDidn’t try to sign in to ${host}? You can ignore this email.`,
    html: page({
      title: 'Your sign-in code',
      preheader: 'It works for 10 minutes.',
      body: stack([
        brandLabel(publicUrl),
        heading('Your sign-in code'),
        codeDisplay(code),
        para('Enter it on the sign-in page. It works for 10 minutes.'),
      ]),
      footer: `Didn’t try to sign in to ${e(host)}? You can ignore this email.`,
    }),
  };
}

/** Who already works in a workspace: a few faces, and how many people and agents there are. */
export interface MailTeam { faces: MailActor[]; people: number; agents: number }

export function inviteMail(publicUrl: string, to: string, inviter: string, ws: MailWorkspace, team: MailTeam): MailMessage {
  const url = `${publicUrl}/login?email=${encodeURIComponent(to)}`;
  const count = [plural(team.people, 'person', 'people'), team.agents ? plural(team.agents, 'agent', 'agents') : ''].filter(Boolean).join(' and ')
    + (team.people + team.agents === 1 ? ' works' : ' work');
  const names = team.faces.filter((f) => f.kind === 'user').map((f) => f.name.split(' ')[0]!);
  const others = team.people - names.length;
  const who = [...names, ...(others > 0 ? [plural(others, 'other', 'others')] : []), ...(team.agents ? [plural(team.agents, 'agent', 'agents')] : [])];
  const faces = team.faces.map((f, i) => `<td style="padding:0 ${i === team.faces.length - 1 ? S[3] : S[1]}px 0 0">${avatar(f, AV.md, publicUrl)}</td>`).join('');
  return {
    to,
    fromName: inviter,
    fromLocal: ws.slug,
    subject: `${inviter} invited you to ${ws.name}`,
    text: `${inviter} invited you to ${ws.name} on Helmspace, where people and AI agents share one task list. ${count} there.\n\nJoin ${ws.name}: ${url}\nSign in as ${to}.`,
    html: page({
      title: `${inviter} invited you to ${ws.name}`,
      preheader: `${count} there.`,
      body: stack([
        workspaceMark(ws, AV.xl),
        stack([heading(`${inviter} invited you to ${ws.name}`), para(`${e(ws.name)} plans its work in Helmspace, where people and AI agents share one task list.`)], S[3]),
        team.faces.length > 0 && `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${faces}<td>${small(e(joinNames(who)))}</td></tr></table>`,
        stack([buttons({ label: `Join ${ws.name}`, url }), small(`Sign in as ${e(to)}`)], S[3]),
      ]),
      footer: `Sent by Helmspace for ${e(ws.name)}. Not expecting this? You can ignore it.`,
    }),
  };
}

export function accessRequestMail(publicUrl: string, to: string, requester: { id: string; name: string; email: string }, ws: MailWorkspace): MailMessage {
  const url = `${publicUrl}/w/${ws.slug}/settings/members`;
  return {
    to,
    fromLocal: ws.slug,
    subject: `${requester.name} asked to join ${ws.name}`,
    text: `${requester.name} (${requester.email}) asked to join ${ws.name}. They get in once an admin approves.\n\nApprove or decline: ${url}`,
    html: page({
      title: `${requester.name} asked to join ${ws.name}`,
      preheader: `${requester.email} is waiting for an admin.`,
      body: stack([
        workspaceLabel(ws),
        heading(`${requester.name} asked to join ${ws.name}`),
        personCard({ id: requester.id, name: requester.name, kind: 'user' }, requester.email, publicUrl),
        para(`People at ${e(domainOf(requester.email))} can ask to join. They get in once an admin approves.`),
        buttons({ label: 'Approve or decline', url }),
      ]),
      footer: `You get this as an admin of ${e(ws.name)} on Helmspace.`,
    }),
  };
}

export function accessApprovedMail(publicUrl: string, to: string, approver: string, ws: MailWorkspace): MailMessage {
  const url = `${publicUrl}/w/${ws.slug}`;
  return {
    to,
    fromLocal: ws.slug,
    subject: `You’re in ${ws.name}`,
    text: `${approver} approved your request to join ${ws.name}.\n\nOpen ${ws.name}: ${url}`,
    html: page({
      title: `You’re in ${ws.name}`,
      preheader: `${approver} approved your request to join.`,
      body: stack([
        workspaceMark(ws, AV.xl),
        stack([heading(`You’re in ${ws.name}`), para(`${e(approver)} approved your request. Your tasks, and anything assigned to you, are waiting there.`)], S[3]),
        buttons({ label: `Open ${ws.name}`, url }),
      ]),
      footer: `Sent by Helmspace for ${e(ws.name)}.`,
    }),
  };
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Maya", "Maya and Olivia", "Maya, Olivia and 4 agents". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
