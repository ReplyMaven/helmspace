import { useState } from 'react';
import { api, wsPath, type Role } from '../../api';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/icons';
import { RowMenu } from '../../components/RowMenu';
import { useAccessRequests, useInvites, useMembers, useWs } from '../../data';
import { useAsyncForm, useQueryView, useWsAction } from '../../hooks';
import { isAdmin, when } from '../../lib';
import { toast } from '../../toast';
import { Button, Card, CardLoading, ListRow, LoadError, MenuItem, PageTitle, RowActions, RowText, Section, Select, TextInput, useConfirm } from '../../ui';
import { InlineForm, MenuSlot, RowNote, useSettle } from './ui';

const MAIL = 'M2.5 4h11v8.5h-11zM2.5 4.5L8 9l5.5-4.5';
const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' };
const roleOptions = (withOwner: boolean) => [
  ...(withOwner ? [{ value: 'owner' as Role, label: 'Owner', hint: 'Everything' }] : []),
  { value: 'admin' as Role, label: 'Admin', hint: 'Settings, people' },
  { value: 'member' as Role, label: 'Member', hint: 'Tasks' },
];
const asRole = (r: Role) => (r === 'admin' ? 'an admin' : r === 'owner' ? 'an owner' : 'a member');

export function Members() {
  const { ws, info } = useWs();
  const admin = isAdmin(info.you.role);
  const membersQ = useMembers(ws);
  const members = membersQ.data ?? [];
  const view = useQueryView(membersQ);
  const invitesQ = useInvites(ws, admin);
  const requestsQ = useAccessRequests(ws, admin);
  const invites = useQueryView(invitesQ) === 'ready' ? invitesQ.data ?? [] : [];
  const requests = useQueryView(requestsQ) === 'ready' ? requestsQ.data ?? [] : [];
  const { run, pending } = useWsAction();
  const [confirm, confirmDialog] = useConfirm();
  return (
    <>
      <PageTitle>Members</PageTitle>
      {admin && <Invite />}
      {admin && requests.length > 0 && (
        <Section title="Asking to join" count={requests.length}>
          <Card>
            {requests.map((r) => (
              <ListRow key={r.id} density="lg">
                <Avatar actor={{ id: r.id, name: r.name, kind: 'user', avatarUrl: r.avatarUrl }} size={30} />
                <RowText title={r.name} sub={`${r.email} · asked ${when(r.created_at)}`} />
                <RowActions>
                  <Button disabled={pending} aria-label={`Decline ${r.name}`}
                    onClick={() => void run(() => api.post(wsPath(ws, `/access-requests/${r.id}`), { decision: 'decline' }), { ok: `Declined ${r.name}`, settle: true })}>Decline</Button>
                  <Button variant="primary" disabled={pending} aria-label={`Approve ${r.name}`}
                    onClick={() => void run(() => api.post(wsPath(ws, `/access-requests/${r.id}`), { decision: 'approve' }), { ok: `${r.name} joined as a member`, settle: true })}>Approve</Button>
                </RowActions>
              </ListRow>
            ))}
          </Card>
        </Section>
      )}
      <Section title="People" count={membersQ.data ? members.length : undefined}>
        {view === 'error' && <LoadError what="members" error={membersQ.error!} onRetry={() => void membersQ.refetch()} />}
        {view === 'loading' && <Card><CardLoading label="Loading members…" /></Card>}
        {view === 'ready' && (
          <Card>
            {members.map((m) => {
              const isMe = m.actorId === info.you.actorId;
              const canEdit = admin && !isMe && (m.role !== 'owner' || info.you.role === 'owner');
              return (
                <ListRow key={m.id} density="lg">
                  <Avatar actor={{ id: m.actorId, name: m.name, kind: 'user', avatarUrl: m.avatarUrl }} size={30} />
                  <RowText title={<>{m.name}{isMe && <span className="muted"> (you)</span>}</>} sub={m.email} />
                  <span className="s-role">
                    {canEdit ? (
                      <Select<Role> size="sm" label={`Role of ${m.name}`} value={m.role} options={roleOptions(info.you.role === 'owner')}
                        onChange={(next) => { if (next !== m.role) void run(() => api.patch(wsPath(ws, `/members/${m.id}`), { role: next }), { ok: `${m.name} is now ${asRole(next)}`, settle: true }); }} />
                    ) : <RowNote>{ROLE_LABEL[m.role]}</RowNote>}
                  </span>
                  <MenuSlot>
                    {canEdit && (
                      <RowMenu label={`Options for ${m.name}`}>
                        {(close) => (
                          <MenuItem danger label={`Remove from ${info.name}…`} onSelect={() => {
                            close();
                            void confirm({ title: `Remove ${m.name}?`, action: 'Remove', body: <>{m.name} loses access to {info.name} right away. Their tasks and comments stay. Agents they connected are paused until an admin reconnects them.</> })
                              .then((ok) => { if (ok) void run(() => api.del(wsPath(ws, `/members/${m.id}`)), { ok: `Removed ${m.name}`, settle: true }); });
                          }} />
                        )}
                      </RowMenu>
                    )}
                  </MenuSlot>
                </ListRow>
              );
            })}
          </Card>
        )}
      </Section>
      {admin && invites.length > 0 && (
        <Section title="Pending invites" count={invites.length}>
          <Card>
            {invites.map((i) => (
              <ListRow key={i.id} density="lg">
                <span className="s-invite-tile" aria-hidden="true"><Icon d={MAIL} size={14} /></span>
                <RowText title={i.email} sub={`${ROLE_LABEL[i.role]} · invited by ${i.invitedBy} ${when(i.created_at)}`} />
                <RowMenu label={`Options for the invite to ${i.email}`}>
                  {(close) => (
                    <MenuItem danger label="Withdraw invite" onSelect={() => { close(); void run(() => api.del(wsPath(ws, `/invites/${i.id}`)), { ok: `Withdrew the invite to ${i.email}`, settle: true }); }} />
                  )}
                </RowMenu>
              </ListRow>
            ))}
          </Card>
        </Section>
      )}
      {confirmDialog}
    </>
  );
}

/** An email and the role it joins as. */
function Invite() {
  const { ws } = useWs();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const settle = useSettle();
  const form = useAsyncForm(async () => {
    const sent = { email: email.trim(), role };
    await api.post(wsPath(ws, '/invites'), sent);
    await settle();
    return sent;
  }, {
    fallback: 'Could not invite',
    onDone: (sent) => { toast(`Invited ${sent.email} as ${asRole(sent.role)}`); setEmail(''); setRole('member'); },
  });
  return (
    <Section title="Invite people">
      <Card>
        <InlineForm label="Email" error={form.error} className="s-body" rowClassName="s-invite" onSubmit={form.onSubmit}>
          {(w) => (
            <>
              <TextInput {...w} type="email" required placeholder="name@company.com" value={email} onChange={(e) => { setEmail(e.target.value); form.clearError(); }} />
              <span className="s-invite-role">
                <Select<'member' | 'admin'> label="Role" value={role} onChange={setRole}
                  options={[{ value: 'member', label: 'Member', hint: 'Tasks' }, { value: 'admin', label: 'Admin', hint: 'Settings, people' }]} />
              </span>
              <Button type="submit" variant="primary" size="lg" disabled={form.busy || !email.trim()}>{form.busy ? 'Sending…' : 'Send invite'}</Button>
            </>
          )}
        </InlineForm>
      </Card>
    </Section>
  );
}
