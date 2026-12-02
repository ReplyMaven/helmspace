import { useState, type FormEvent } from 'react';
import { api, wsPath, type Role } from '../../api';
import { Avatar } from '../../components/Avatar';
import { useConfirm } from '../../components/Confirm';
import { Select } from '../../components/controls';
import { LoadError } from '../../components/Empty';
import { Icon } from '../../components/icons';
import { RowMenu } from '../../components/RowMenu';
import { useAccessRequests, useInvites, useMembers, useWs, useWsMutation } from '../../data';
import { errorMessage, isAdmin, when } from '../../lib';
import { toast } from '../../toast';
import { RowText, Section, Title, useSettle } from './ui';

const MAIL = 'M2.5 4h11v8.5h-11zM2.5 4.5L8 9l5.5-4.5';
const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' };
const roleOptions = (withOwner: boolean) => [
  ...(withOwner ? [{ value: 'owner' as Role, label: 'Owner', hint: 'Everything' }] : []),
  { value: 'admin' as Role, label: 'Admin', hint: 'Settings, people' },
  { value: 'member' as Role, label: 'Member', hint: 'Tasks' },
];

export function Members() {
  const { ws, info } = useWs();
  const admin = isAdmin(info.you.role);
  const membersQ = useMembers(ws);
  const members = membersQ.data ?? [];
  const invites = useInvites(ws, admin).data ?? [];
  const requests = useAccessRequests(ws, admin).data ?? [];
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [inviteError, setInviteError] = useState('');
  const settle = useSettle();
  const [confirm, confirmDialog] = useConfirm();
  const invite = useWsMutation(ws, () => api.post(wsPath(ws, '/invites'), { email: email.trim(), role }));
  const change = useWsMutation(ws, (fn: () => Promise<unknown>) => fn());
  const run = (fn: () => Promise<unknown>, ok?: string) => change.mutateAsync(fn).then(settle).then(() => ok && toast(ok)).catch((e) => toast(errorMessage(e)));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setInviteError('');
    try {
      await invite.mutateAsync(undefined);
      await settle();
      toast(`Invited ${email.trim()} as ${role === 'admin' ? 'an admin' : 'a member'}`);
      setEmail('');
      setRole('member');
    } catch (err) {
      setInviteError(errorMessage(err, 'Could not invite'));
    }
  };
  return (
    <>
      <Title title="Members" />
      {admin && (
        <Section title="Invite people">
          <form className="s-card" onSubmit={submit}>
            <div className="s-body" style={{ gap: 6 }}>
              <label className="s-label" htmlFor="invite">Email</label>
              <div className="s-invite">
                <input id="invite" className="s-input" type="email" required placeholder="name@company.com" value={email} aria-invalid={!!inviteError || undefined}
                  onChange={(e) => { setEmail(e.target.value); setInviteError(''); }} />
                <span className="s-invite-role">
                  <Select<'member' | 'admin'> label="Role" value={role} onChange={setRole}
                    options={[{ value: 'member', label: 'Member', hint: 'Tasks' }, { value: 'admin', label: 'Admin', hint: 'Settings, people' }]} />
                </span>
                <button className="btn btn-primary lg" disabled={invite.isPending || !email.trim()}>{invite.isPending ? 'Sending…' : 'Send invite'}</button>
              </div>
              {inviteError && <p className="error-text" role="alert">{inviteError}</p>}
            </div>
          </form>
        </Section>
      )}
      {admin && requests.length > 0 && (
        <Section title="Asking to join" count={requests.length}>
          <div className="s-card">
            {requests.map((r) => (
              <div key={r.id} className="s-row">
                <Avatar actor={{ id: r.id, name: r.name, kind: 'user', avatarUrl: r.avatarUrl }} size={30} />
                <RowText title={r.name} sub={`${r.email} · asked ${when(r.created_at)}`} />
                <span style={{ display: 'flex', gap: 6, flex: 'none', paddingRight: 8 }}>
                  <button type="button" className="btn btn-secondary" disabled={change.isPending} aria-label={`Decline ${r.name}`}
                    onClick={() => void run(() => api.post(wsPath(ws, `/access-requests/${r.id}`), { decision: 'decline' }), `Declined ${r.name}`)}>Decline</button>
                  <button type="button" className="btn btn-primary" disabled={change.isPending} aria-label={`Approve ${r.name}`}
                    onClick={() => void run(() => api.post(wsPath(ws, `/access-requests/${r.id}`), { decision: 'approve' }), `${r.name} joined as a member`)}>Approve</button>
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}
      <Section title="People" count={membersQ.data ? members.length : undefined}>
        {membersQ.error && !membersQ.data && <LoadError what="members" error={membersQ.error} onRetry={() => void membersQ.refetch()} />}
        {membersQ.isPending && <div className="s-card"><div className="s-row s-empty">Loading…</div></div>}
        {members.length > 0 && (
          <div className="s-card">
            {members.map((m) => {
              const isMe = m.actorId === info.you.actorId;
              const canEdit = admin && !isMe && (m.role !== 'owner' || info.you.role === 'owner');
              return (
                <div key={m.id} className="s-row">
                  <Avatar actor={{ id: m.actorId, name: m.name, kind: 'user', avatarUrl: m.avatarUrl }} size={30} />
                  <RowText title={<>{m.name}{isMe && <span style={{ color: 'var(--text-4)' }}> (you)</span>}</>} sub={m.email} />
                  <span className="s-role">
                    {canEdit ? (
                      <Select<Role> size="sm" label={`Role of ${m.name}`} value={m.role} options={roleOptions(info.you.role === 'owner')}
                        onChange={(next) => { if (next !== m.role) void run(() => api.patch(wsPath(ws, `/members/${m.id}`), { role: next }), `${m.name} is now ${next === 'admin' ? 'an admin' : next === 'owner' ? 'an owner' : 'a member'}`); }} />
                    ) : <span className="s-sub">{ROLE_LABEL[m.role]}</span>}
                  </span>
                  {canEdit ? (
                    <RowMenu label={`Options for ${m.name}`}>
                      {(close) => (
                        <button type="button" role="menuitem" className="menu-item danger" onClick={() => {
                          close();
                          void confirm({ title: `Remove ${m.name}?`, action: 'Remove', body: <>{m.name} loses access to {info.name} right away. Their tasks and comments stay. Agents they connected are paused until an admin reconnects them.</> })
                            .then((ok) => { if (ok) void run(() => api.del(wsPath(ws, `/members/${m.id}`)), `Removed ${m.name}`); });
                        }}>Remove from {info.name}…</button>
                      )}
                    </RowMenu>
                  ) : <span className="s-more-space" aria-hidden="true" />}
                </div>
              );
            })}
          </div>
        )}
      </Section>
      {admin && invites.length > 0 && (
        <Section title="Pending invites" count={invites.length}>
          <div className="s-card">
            {invites.map((i) => (
              <div key={i.id} className="s-row">
                <span className="s-invite-tile" aria-hidden="true"><Icon d={MAIL} size={14} /></span>
                <RowText title={i.email} sub={`${ROLE_LABEL[i.role]} · invited by ${i.invitedBy} ${when(i.created_at)}`} />
                <RowMenu label={`Options for the invite to ${i.email}`}>
                  {(close) => (
                    <button type="button" role="menuitem" className="menu-item danger" onClick={() => { close(); void run(() => api.del(wsPath(ws, `/invites/${i.id}`)), `Withdrew the invite to ${i.email}`); }}>Withdraw invite</button>
                  )}
                </RowMenu>
              </div>
            ))}
          </div>
        </Section>
      )}
      {confirmDialog}
    </>
  );
}
