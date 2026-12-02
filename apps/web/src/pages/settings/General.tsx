import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, wsPath } from '../../api';
import { ImagePick, useImageUpload } from '../../components/ImagePick';
import { WorkspaceMark } from '../../components/Workspace';
import { Switch } from '../../components/controls';
import { I, Icon } from '../../components/icons';
import { keys, useWs, useWsMutation } from '../../data';
import { errorMessage, isAdmin } from '../../lib';
import { toast } from '../../toast';
import { Section, Title, useSettle } from './ui';

export function General() {
  const { ws, info } = useWs();
  const admin = isAdmin(info.you.role);
  const [name, setName] = useState(info.name);
  const [key, setKey] = useState(info.settings.key);
  const [error, setError] = useState('');
  const settle = useSettle();
  const save = useWsMutation(ws, (patch: Record<string, unknown>) => api.patch(wsPath(ws, '/settings'), patch));
  const run = (patch: Record<string, unknown>) => save.mutateAsync(patch).then(settle).then(() => toast('Saved')).catch((e) => toast(errorMessage(e, 'Could not save')));
  const dirty = name.trim() !== info.name || key !== info.settings.key;
  const submit = async () => {
    setError('');
    if (key.length < 2) return setError('The task prefix needs 2 to 6 letters.');
    try {
      await save.mutateAsync({ name: name.trim(), key });
      await settle();
      toast(key !== info.settings.key ? `Saved. Tasks are now ${key}-1, ${key}-2 and so on.` : 'Saved');
    } catch (e) {
      setError(errorMessage(e, 'Could not save'));
    }
  };
  return (
    <>
      <Title title="General" />
      <Section title="Workspace">
        <form className="s-card" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="s-body">
            <WorkspaceLogo admin={admin} />
            <div className="s-field">
              <label className="s-label" htmlFor="wsname">Workspace name</label>
              <input id="wsname" className="s-input" value={name} disabled={!admin} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="s-field">
              <label className="s-label" htmlFor="wskey">Task prefix</label>
              <input id="wskey" className="s-input mono" value={key} disabled={!admin} maxLength={6} aria-describedby="wskey-note" aria-invalid={!!error || undefined}
                onChange={(e) => { setError(''); setKey(e.target.value.toUpperCase().replace(/[^A-Z]/g, '')); }} style={{ width: 120, flex: 'none' }} />
              <span id="wskey-note" className="s-note">2 to 6 letters.</span>
            </div>
            {error && <p className="error-text" role="alert">{error}</p>}
          </div>
          {admin && (
            <div className="s-foot">
              <span className="spacer" />
              <button className="btn btn-primary" disabled={save.isPending || !dirty || !name.trim() || !key}>Save</button>
            </div>
          )}
        </form>
      </Section>
      <Section title="Access">
        <div className="s-card">
          <ToggleRow label="Members can connect agents" on={info.settings.membersCanConnectAgents} disabled={!admin}
            onChange={(v) => void run({ membersCanConnectAgents: v })} />
          <ToggleRow label="Anyone with an email can join" on={info.settings.openSignups} disabled={!admin}
            onChange={(v) => void run({ openSignups: v })} />
          <ToggleRow label="People can share tasks with a public link" on={info.settings.publicLinks} disabled={!admin}
            onChange={(v) => void run({ publicLinks: v })} />
          <AccessDomains domains={info.settings.accessDomains ?? []} admin={admin}
            save={(accessDomains) => save.mutateAsync({ accessDomains }).then(settle)} />
        </div>
      </Section>
    </>
  );
}

function ToggleRow({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="s-row">
      <span className="s-row-text">{label}</span>
      <Switch label={label} on={on} onChange={onChange} disabled={disabled} />
    </div>
  );
}

function AccessDomains({ domains, admin, save }: { domains: string[]; admin: boolean; save: (next: string[]) => Promise<unknown> }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const update = async (next: string[], ok: string) => {
    setBusy(true);
    setError('');
    try {
      await save(next);
      toast(ok);
      return true;
    } catch (e) {
      setError(errorMessage(e, 'Could not save'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const d = draft.trim().toLowerCase().replace(/^.*@/, '');
    if (!d) return setDraft('');
    if (domains.includes(d)) { setDraft(''); return setError(`@${d} is already on the list.`); }
    if (await update([...domains, d], `People at @${d} can now ask to join`)) setDraft('');
  };
  return (
    <div className="s-row s-row-stack">
      <span className="s-row-text">People at these email domains can ask to join</span>
      {domains.length > 0 && (
        <ul className="s-chips" aria-label="Email domains">
          {domains.map((d) => (
            <li key={d} className="s-chip mono">
              @{d}
              {admin && (
                <button type="button" aria-label={`Stop requests from ${d}`} title={`Stop requests from @${d}`} disabled={busy} onClick={() => void update(domains.filter((x) => x !== d), `Removed @${d}`)}><Icon d={I.x} size={12} /></button>
              )}
            </li>
          ))}
        </ul>
      )}
      {admin && (
        <form onSubmit={add} className="s-domain-form">
          <div style={{ display: 'flex', gap: 6 }}>
            <label className="sr" htmlFor="domain">Email domain</label>
            <input id="domain" className="s-input mono" placeholder="company.com" value={draft} aria-invalid={!!error || undefined} aria-describedby={error ? 'domain-error' : undefined}
              onChange={(e) => { setDraft(e.target.value); setError(''); }} />
            <button className="btn btn-secondary lg" disabled={busy || !draft.trim()}>Add domain</button>
          </div>
          {error && <p id="domain-error" className="error-text" role="alert">{error}</p>}
        </form>
      )}
      {!admin && domains.length === 0 && <span className="s-sub">No domains yet.</span>}
    </div>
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
