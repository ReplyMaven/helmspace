import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { api, wsPath } from '../../api';
import { ImagePick, useImageUpload } from '../../components/ImagePick';
import { PrefixField, prefixProblem, WorkspaceMark } from '../../components/Workspace';
import { keys, useWs } from '../../data';
import { useAsyncForm, useFocusAfterRemove, useWsAction } from '../../hooks';
import { isAdmin } from '../../lib';
import { toast } from '../../toast';
import { Button, Card, Chip, ErrorText, Field, ListRow, PageTitle, RemovableChip, RowText, Section, TextInput } from '../../ui';
import { InlineForm, RowNote, SwitchRow, useSettle } from './ui';

export function General() {
  const { ws, info } = useWs();
  const admin = isAdmin(info.you.role);
  const [name, setName] = useState(info.name);
  const [key, setKey] = useState(info.settings.key);
  const settle = useSettle();
  const patch = (body: Record<string, unknown>) => api.patch(wsPath(ws, '/settings'), body);
  const dirty = name.trim() !== info.name || key !== info.settings.key;
  const form = useAsyncForm(async () => {
    const renumbered = key !== info.settings.key;
    await patch({ name: name.trim(), key });
    await settle();
    return renumbered ? key : null;
  }, { fallback: 'Could not save', onDone: (k) => toast(k ? `Saved. Tasks are now ${k}-1, ${k}-2 and so on.` : 'Saved') });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const why = prefixProblem(key);
    if (why) return form.setError(why);
    void form.submit();
  };
  return (
    <>
      <PageTitle>General</PageTitle>
      <Section title="Workspace">
        <form onSubmit={onSubmit}>
          <Card foot={admin && <><span className="spacer" /><Button type="submit" variant="primary" disabled={form.busy || !dirty || !name.trim() || !key}>Save</Button></>}>
            <div className="s-body">
              <WorkspaceLogo admin={admin} />
              <Field label="Workspace name">
                {(w) => <TextInput {...w} value={name} disabled={!admin} onChange={(e) => setName(e.target.value)} />}
              </Field>
              <PrefixField value={key} disabled={!admin} invalid={!!form.error} hint="2 to 6 letters."
                onChange={(v) => { form.clearError(); setKey(v); }} />
              {form.error && <ErrorText>{form.error}</ErrorText>}
            </div>
          </Card>
        </form>
      </Section>
      <Section title="Access">
        <Card>
          <SwitchRow title="Members can connect agents" value={info.settings.membersCanConnectAgents} disabled={!admin} ok="Saved"
            save={(v) => patch({ membersCanConnectAgents: v })} />
          <SwitchRow title="Anyone with an email can join" value={info.settings.openSignups} disabled={!admin} ok="Saved"
            save={(v) => patch({ openSignups: v })} />
          <SwitchRow title="People can share tasks with a public link" value={info.settings.publicLinks} disabled={!admin} ok="Saved"
            save={(v) => patch({ publicLinks: v })} />
          <AccessDomains domains={info.settings.accessDomains ?? []} admin={admin} save={(accessDomains) => patch({ accessDomains })} />
        </Card>
      </Section>
    </>
  );
}

function AccessDomains({ domains, admin, save }: { domains: string[]; admin: boolean; save: (next: string[]) => Promise<unknown> }) {
  const [draft, setDraft] = useState('');
  const settle = useSettle();
  const { run, pending } = useWsAction();
  const box = useRef<HTMLDivElement>(null);
  // After a domain goes, focus moves to the next one's ×, or on to the field once there are none after it.
  const focusAfterRemove = useFocusAfterRemove(box, '.s-chips .x-btn, .s-domain-form input');
  const domain = draft.trim().toLowerCase().replace(/^.*@/, '');
  const add = useAsyncForm(async () => {
    await save([...domains, domain]);
    await settle();
    return domain;
  }, { fallback: 'Could not save', onDone: (d) => { setDraft(''); toast(`People at @${d} can now ask to join`); } });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!domain) return setDraft('');
    if (domains.includes(domain)) {
      setDraft('');
      return add.setError(`@${domain} is already on the list.`);
    }
    void add.submit();
  };
  const remove = (d: string, i: number) => {
    focusAfterRemove(i);
    void run(() => save(domains.filter((x) => x !== d)), { ok: `Removed @${d}`, settle: true });
  };
  return (
    <ListRow density="lg" className="s-stack" ref={box}>
      <RowText title="People at these email domains can ask to join" />
      {domains.length > 0 && (
        <ul className="s-chips" aria-label="Email domains">
          {domains.map((d, i) => (
            <li key={d}>
              {admin
                ? <RemovableChip className="mono" label={`@${d}`} removeLabel={`Stop requests from @${d}`} disabled={pending || add.busy} onRemove={() => remove(d, i)} />
                : <Chip className="mono">@{d}</Chip>}
            </li>
          ))}
        </ul>
      )}
      {admin && (
        <InlineForm label="Email domain" hideLabel error={add.error} className="s-domain-form" onSubmit={onSubmit}>
          {(w) => (
            <>
              <TextInput {...w} mono placeholder="company.com" value={draft} onChange={(e) => { setDraft(e.target.value); add.clearError(); }} />
              <Button type="submit" size="lg" disabled={add.busy || !draft.trim()}>Add domain</Button>
            </>
          )}
        </InlineForm>
      )}
      {!admin && domains.length === 0 && <RowNote>No domains yet.</RowNote>}
    </ListRow>
  );
}

/** The logo people see in the sidebar and the workspace switcher; without one, the workspace's first letter. */
function WorkspaceLogo({ admin }: { admin: boolean }) {
  const { ws, info } = useWs();
  const qc = useQueryClient();
  // The switcher lists every workspace you're in, so it refetches too.
  const logo = useImageUpload(wsPath(ws, '/logo'), 'the logo', () => Promise.all([qc.invalidateQueries({ queryKey: keys.ws(ws) }), qc.invalidateQueries({ queryKey: keys.me })]));
  const mark = <WorkspaceMark ws={info} size={56} />;
  if (!admin) return mark;
  return <ImagePick what="logo" image={mark} has={!!info.logoUrl} busy={logo.isPending} onPick={(f) => logo.mutate(f)} onRemove={() => logo.mutate(null)} />;
}
