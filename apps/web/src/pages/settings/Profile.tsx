import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api';
import { Avatar } from '../../components/Avatar';
import { ImagePick, useImageUpload } from '../../components/ImagePick';
import { useSignOut } from '../../components/Shell';
import { keys, useWs } from '../../data';
import { useAsyncForm } from '../../hooks';
import { NOTIFY_KINDS, notifyOn, useDesktopPermission, type DesktopPermission, type NotifyChannel } from '../../notifications';
import { toast } from '../../toast';
import { Button, Card, ErrorText, Field, ListRow, PageTitle, RowActions, RowText, Section, TextInput, useConfirm } from '../../ui';
import { SaveSwitch, useSettle } from './ui';

export function Profile() {
  const { me, info } = useWs();
  const signOut = useSignOut();
  const [name, setName] = useState(me.user.name);
  const qc = useQueryClient();
  const settle = useSettle();
  // Your name shows in every workspace you are in: yours, and this one's people.
  const form = useAsyncForm(async () => {
    await api.patch('/api/me', { name: name.trim() });
    await Promise.all([qc.invalidateQueries({ queryKey: keys.me }), settle()]);
  }, { fallback: 'Could not save', onDone: () => toast('Saved') });
  // Your photo shows in every workspace you are in, so all of them refetch.
  const photo = useImageUpload('/api/me/avatar', 'your photo', () => Promise.all([qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: ['w'] })]));
  const [permission, askPermission] = useDesktopPermission();
  // Each switch shows its new state at once and holds it until your profile, refetched after the save, agrees.
  const notify = (key: string) => async (on: boolean) => {
    await api.patch('/api/me', { notifications: { [key]: on } });
    await qc.invalidateQueries({ queryKey: keys.me });
  };
  const allowed = permission === 'granted';
  const [confirm, confirmDialog] = useConfirm();
  return (
    <>
      <PageTitle>Profile</PageTitle>
      <Section title="You">
        <form onSubmit={form.onSubmit}>
          <Card foot={<><span className="spacer" /><Button type="submit" variant="primary" disabled={!name.trim() || name.trim() === me.user.name || form.busy}>Save</Button></>}>
            <div className="s-body">
              <ImagePick what="photo" has={!!me.user.avatarUrl} busy={photo.isPending} onPick={(f) => photo.mutate(f)} onRemove={() => photo.mutate(null)}
                image={<Avatar actor={{ id: info.you.actorId, name: name.trim() || me.user.name, kind: 'user', avatarUrl: me.user.avatarUrl }} size={64} />} />
              <Field label="Name">
                {(w) => <TextInput {...w} maxLength={100} autoComplete="name" value={name} onChange={(e) => { setName(e.target.value); form.clearError(); }} />}
              </Field>
              <Field label="Email">{(w) => <TextInput {...w} value={me.user.email} disabled />}</Field>
              {form.error && <ErrorText>{form.error}</ErrorText>}
            </div>
          </Card>
        </form>
      </Section>
      <Section title="Notifications">
        <Card>
          <ListRow density="lg">
            <RowText title="Desktop notifications" sub={DESKTOP[permission]} />
            {permission === 'default' && <RowActions><Button onClick={() => void askPermission()}>Turn on</Button></RowActions>}
          </ListRow>
          <ListRow className="s-cols-head" aria-hidden="true">
            <span className="grow" />
            <span className="s-cols"><span>Email</span><span>Desktop</span></span>
          </ListRow>
          {NOTIFY_KINDS.map(({ kind, label }) => (
            <ListRow key={kind} density="lg">
              <RowText title={label} />
              <span className="s-cols">
                {CHANNELS.map(({ channel, by }) => (
                  <span key={channel}>
                    <SaveSwitch label={`${label}, ${by}`} disabled={channel === 'desktop' && !allowed} fail="Could not change your notifications"
                      value={(channel === 'email' || allowed) && notifyOn(me, channel, kind)} save={notify(`${channel}.${kind}`)} />
                  </span>
                ))}
              </span>
            </ListRow>
          ))}
        </Card>
      </Section>
      <Section title="Sessions">
        <Card>
          <ListRow density="lg">
            <RowText title="Sign out of this browser" />
            <RowActions><Button onClick={() => void signOut(false)}>Sign out</Button></RowActions>
          </ListRow>
          <ListRow density="lg">
            <RowText title="Sign out everywhere" />
            <RowActions>
              <Button variant="ghost" danger onClick={() => {
                void confirm({ title: 'Sign out everywhere?', action: 'Sign out everywhere', body: 'This ends every session on every device and browser, including this one. Agents stay connected. You need a new code from your email to get back in.' })
                  .then((ok) => { if (ok) void signOut(true); });
              }}>Sign out everywhere</Button>
            </RowActions>
          </ListRow>
        </Card>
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
