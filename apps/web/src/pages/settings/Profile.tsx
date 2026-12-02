import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Me } from '../../api';
import { Avatar } from '../../components/Avatar';
import { useConfirm } from '../../components/Confirm';
import { Switch } from '../../components/controls';
import { ImagePick, useImageUpload } from '../../components/ImagePick';
import { useSignOut } from '../../components/Shell';
import { keys, useWs, useWsMutation } from '../../data';
import { errorMessage } from '../../lib';
import { NOTIFY_KINDS, notifyOn, useDesktopPermission, type DesktopPermission, type NotifyChannel } from '../../notifications';
import { toast } from '../../toast';
import { RowText, Section, Title } from './ui';

export function Profile() {
  const { me, ws, info } = useWs();
  const signOut = useSignOut();
  const [name, setName] = useState(me.user.name);
  const qc = useQueryClient();
  const save = useWsMutation(ws, () => api.patch('/api/me', { name: name.trim() }), { onSuccess: () => void qc.invalidateQueries({ queryKey: keys.me }) });
  // Your photo shows in every workspace you are in, so all of them refetch.
  const photo = useImageUpload('/api/me/avatar', 'your photo', () => Promise.all([qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: ['w'] })]));
  const [permission, askPermission] = useDesktopPermission();
  // Flips at once; the last of several quick flips refetches, so an earlier answer never flips a later one back.
  const notify = useMutation({
    mutationKey: ['notifications'],
    mutationFn: ({ key, on }: { key: string; on: boolean }) => api.patch('/api/me', { notifications: { [key]: on } }),
    onMutate: ({ key, on }) => qc.setQueryData<Me>(keys.me, (m) => m && {
      ...m, user: { ...m.user, notificationsOff: on ? m.user.notificationsOff.filter((k) => k !== key) : [...new Set([...m.user.notificationsOff, key])] },
    }),
    onError: (err) => toast(errorMessage(err, 'Could not change your notifications')),
    onSettled: () => { if (qc.isMutating({ mutationKey: ['notifications'] }) <= 1) void qc.invalidateQueries({ queryKey: keys.me }); },
  });
  const allowed = permission === 'granted';
  const [confirm, confirmDialog] = useConfirm();
  return (
    <>
      <Title title="Profile" />
      <Section title="You">
        <form className="s-card" onSubmit={(e) => { e.preventDefault(); save.mutateAsync(undefined).then(() => toast('Saved')).catch((err) => toast(errorMessage(err, 'Could not save'))); }}>
          <div className="s-body">
            <ImagePick what="photo" has={!!me.user.avatarUrl} busy={photo.isPending} onPick={(f) => photo.mutate(f)} onRemove={() => photo.mutate(null)}
              image={<Avatar actor={{ id: info.you.actorId, name: name.trim() || me.user.name, kind: 'user', avatarUrl: me.user.avatarUrl }} size={64} />} />
            <div className="s-field">
              <label className="s-label" htmlFor="pname">Name</label>
              <input id="pname" className="s-input" maxLength={100} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="s-field">
              <label className="s-label" htmlFor="pemail">Email</label>
              <input id="pemail" className="s-input" value={me.user.email} disabled />
            </div>
          </div>
          <div className="s-foot">
            <span className="spacer" />
            <button className="btn btn-primary" disabled={!name.trim() || name.trim() === me.user.name || save.isPending}>Save</button>
          </div>
        </form>
      </Section>
      <Section title="Notifications">
        <div className="s-card">
          <div className="s-row">
            <RowText title="Desktop notifications" sub={DESKTOP[permission]} />
            {permission === 'default' && (
              <span style={{ flex: 'none', paddingRight: 8 }}><button type="button" className="btn btn-secondary" onClick={() => void askPermission()}>Turn on</button></span>
            )}
          </div>
          <div className="s-row s-row-head" aria-hidden="true">
            <span className="s-row-text" />
            <span className="s-cols"><span>Email</span><span>Desktop</span></span>
          </div>
          {NOTIFY_KINDS.map(({ kind, label }) => (
            <div className="s-row" key={kind}>
              <RowText title={label} />
              <span className="s-cols">
                {CHANNELS.map(({ channel, by }) => (
                  <span key={channel}>
                    <Switch label={`${label}, ${by}`} disabled={channel === 'desktop' && !allowed}
                      on={(channel === 'email' || allowed) && notifyOn(me, channel, kind)} onChange={(on) => notify.mutate({ key: `${channel}.${kind}`, on })} />
                  </span>
                ))}
              </span>
            </div>
          ))}
        </div>
      </Section>
      <Section title="Sessions">
        <div className="s-card">
          <div className="s-row">
            <RowText title="Sign out of this browser" />
            <span style={{ flex: 'none', paddingRight: 8 }}><button type="button" className="btn btn-secondary" onClick={() => void signOut(false)}>Sign out</button></span>
          </div>
          <div className="s-row">
            <RowText title="Sign out everywhere" />
            <span style={{ flex: 'none', paddingRight: 8 }}>
              <button type="button" className="btn btn-ghost danger" onClick={() => {
                void confirm({ title: 'Sign out everywhere?', action: 'Sign out everywhere', body: 'This ends every session on every device and browser, including this one. Agents stay connected. You need a new code from your email to get back in.' })
                  .then((ok) => { if (ok) void signOut(true); });
              }}>Sign out everywhere</button>
            </span>
          </div>
        </div>
      </Section>
      {confirmDialog}
    </>
  );
}

const CHANNELS: { channel: NotifyChannel; by: string }[] = [{ channel: 'email', by: 'by email' }, { channel: 'desktop', by: 'on the desktop' }];

const DESKTOP: Record<DesktopPermission, string> = {
  default: 'Show them on this computer while Helmspace is open',
  granted: 'On in this browser while Helmspace is open',
  denied: 'Blocked in this browser’s site settings',
  unsupported: 'This browser can’t show them',
};
