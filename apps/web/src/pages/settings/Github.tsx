import { useState, type FormEvent } from 'react';
import { api, wsPath, type GithubSettings } from '../../api';
import { AppTile } from '../../components/Avatar';
import { useConfirm } from '../../components/Confirm';
import { Switch } from '../../components/controls';
import { CopyField } from '../../components/CopyField';
import { LoadError } from '../../components/Empty';
import { useGithub, useWs, useWsMutation } from '../../data';
import { errorMessage, fullTime, isAdmin, when } from '../../lib';
import { toast } from '../../toast';
import { RowText, Section, Title, useSettle } from './ui';

/**
 * Settings › GitHub. Linking works without anything here (a pull request's link in a comment, or a task's ref in its
 * title or branch); connecting adds GitHub's webhook, which keeps every link current and finishes tasks on merge.
 */
export function Github() {
  const { ws, info } = useWs();
  const admin = isAdmin(info.you.role);
  const gh = useGithub(ws);
  const settle = useSettle();
  const [confirm, confirmDialog] = useConfirm();
  const save = useWsMutation(ws, (patch: Record<string, unknown>) => api.put<GithubSettings>(wsPath(ws, '/github'), patch));
  const rotate = useWsMutation(ws, () => api.post<GithubSettings>(wsPath(ws, '/github/rotate'), {}));
  const disconnect = useWsMutation(ws, () => api.del(wsPath(ws, '/github')));
  const run = (p: Promise<unknown>, ok: string) => p.then(settle).then(() => toast(ok)).catch((e) => toast(errorMessage(e, 'Could not save')));
  const key = info.settings.key;

  // Once GitHub delivers, the setup steps fold away; they come back for adding the webhook to another repository.
  const [steps, setSteps] = useState(false);

  const head = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Title title="GitHub" />
      <p className="s-note" style={{ fontSize: 13, color: 'var(--text-3)' }}>
        Put a task’s ref in a pull request’s title or branch (<span className="mono">{key}-12</span>, <span className="mono">{key.toLowerCase()}-12-fix-login</span>),
        or paste a pull request or issue link in a task or a comment. It shows on the task, and agents see it in get_task.
      </p>
    </div>
  );

  if (gh.error && !gh.data) return <>{head}<LoadError what="GitHub settings" error={gh.error} onRetry={() => void gh.refetch()} /></>;
  const s = gh.data;
  const showSteps = admin && !!s && (!s.lastDeliveryAt || steps);
  return (
    <>
      {head}
      {!s ? <div className="s-card"><div className="s-row s-empty">Loading…</div></div> : !s.connected ? (
        <Section title="Connection">
          <div className="s-card">
            <div className="s-row">
              <AppTile app="github" size={30} />
              <RowText title="Not connected" sub="Links to public repositories still show their title and state." />
              {admin
                ? <button type="button" className="btn btn-primary" disabled={save.isPending} onClick={() => void run(save.mutateAsync({}), 'GitHub connected. Add the webhook next.')}>Connect GitHub</button>
                : <span className="s-sub" style={{ flex: 'none', paddingRight: 8 }}>An owner or admin connects it.</span>}
            </div>
          </div>
        </Section>
      ) : (
        <>
          <Section title="Webhook">
            <div className="s-card">
              <div className="s-row">
                <AppTile app="github" size={30} />
                <RowText title={s.lastDeliveryAt ? 'Connected' : 'Waiting for GitHub'}
                  sub={s.lastDeliveryAt
                    ? <span title={fullTime(s.lastDeliveryAt)}>Last delivery {when(s.lastDeliveryAt)}{s.lastEvent ? ` · ${s.lastEvent.replace(/_/g, ' ')}` : ''}</span>
                    : 'Add the webhook below. GitHub sends a test delivery when you save it.'} />
                {s.lastDeliveryAt && <span className="wk-connected" style={{ flex: 'none' }}><i />Receiving</span>}
                {admin && s.lastDeliveryAt && (
                  <button type="button" className="btn btn-ghost" aria-expanded={steps} onClick={() => setSteps((v) => !v)}>{steps ? 'Hide setup' : 'Setup'}</button>
                )}
              </div>
              {showSteps && <WebhookSteps s={s} />}
              {!admin && !s.lastDeliveryAt && (
                <div className="s-row"><span className="s-sub">An owner or admin adds the webhook in GitHub.</span></div>
              )}
            </div>
          </Section>
          <Section title="Options">
            <div className="s-card">
              <div className="s-row">
                <RowText title="Mark a task Done when its pull request merges" sub="Once all of its pull requests are merged or closed, and no person still has a criterion to check." />
                <Switch label="Mark a task Done when its pull request merges" on={s.closeOnMerge} disabled={!admin || save.isPending}
                  onChange={(v) => void run(save.mutateAsync({ closeOnMerge: v }), v ? 'Tasks close when their pull requests merge' : 'Tasks stay open when pull requests merge')} />
              </div>
              <TokenRow s={s} admin={admin} save={(token) => save.mutateAsync({ token }).then(settle)} />
            </div>
          </Section>
          {admin && (
            <Section title="Connection">
              <div className="s-card">
                <div className="s-row">
                  <RowText title="New webhook secret" sub="GitHub’s deliveries are refused until the webhook has the new one." />
                  <button type="button" className="btn btn-secondary" disabled={rotate.isPending} onClick={async () => {
                    if (!(await confirm({ title: 'Make a new webhook secret?', action: 'Make a new secret', body: 'Paste it into the webhook in GitHub right after. Until then, its deliveries are refused.' }))) return;
                    void run(rotate.mutateAsync(), 'New secret made. Paste it into the webhook in GitHub.');
                  }}>New secret</button>
                </div>
                <div className="s-row">
                  <RowText title="Disconnect GitHub" sub="Deliveries stop and the secret and token are forgotten. Links stay on their tasks." />
                  <button type="button" className="btn btn-danger" disabled={disconnect.isPending} onClick={async () => {
                    if (!(await confirm({ title: 'Disconnect GitHub?', action: 'Disconnect', body: 'Remove the webhook in GitHub too. Links stay on their tasks but stop updating.' }))) return;
                    void run(disconnect.mutateAsync(), 'GitHub disconnected');
                  }}>Disconnect</button>
                </div>
              </div>
            </Section>
          )}
        </>
      )}
      {confirmDialog}
    </>
  );
}

/** What to fill in on GitHub's Add webhook form, in its order. */
function WebhookSteps({ s }: { s: GithubSettings }) {
  return (
    <div className="s-body">
      <ol className="wk-steps">
        <li className="wk-step">
          <span className="wk-num" aria-hidden="true">1</span>
          <div className="wk-body">In GitHub, open the repository’s or organization’s Settings › Webhooks › Add webhook.</div>
        </li>
        <li className="wk-step">
          <span className="wk-num" aria-hidden="true">2</span>
          <div className="wk-body">
            <span>Paste this as the Payload URL, and set Content type to <span className="mono">application/json</span>.</span>
            <CopyField text={s.webhookUrl} label="Payload URL" />
          </div>
        </li>
        <li className="wk-step">
          <span className="wk-num" aria-hidden="true">3</span>
          <div className="wk-body">
            <span>Paste this as the Secret.</span>
            {s.secret && <CopyField text={s.secret} label="Webhook secret" />}
          </div>
        </li>
        <li className="wk-step">
          <span className="wk-num" aria-hidden="true">4</span>
          <div className="wk-body">Under Which events, choose Let me select individual events, tick Pull requests and Issues, and save.</div>
        </li>
      </ol>
    </div>
  );
}

/** A token is only for reading private repositories' links when they are pasted; the webhook needs none. */
function TokenRow({ s, admin, save }: { s: GithubSettings; admin: boolean; save: (token: string | null) => Promise<unknown> }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    setBusy(true);
    setError('');
    try {
      await save(draft.trim());
      setDraft('');
      toast('Token saved');
    } catch (err) {
      setError(errorMessage(err, 'Could not save the token'));
    } finally {
      setBusy(false);
    }
  };
  const sub = 'Read-only access to Pull requests and Issues, so pasted private links from repositories connected here show their title.';
  if (s.hasToken || !admin) {
    return (
      <div className="s-row">
        <RowText title="Private repositories" sub={s.hasToken ? 'A token is saved for pasted private links from repositories connected here.' : sub} />
        {admin && s.hasToken && (
          <button type="button" className="btn btn-ghost danger" disabled={busy} onClick={() => {
            setBusy(true);
            save(null).then(() => toast('Token removed')).catch((err) => toast(errorMessage(err, 'Could not remove the token'))).finally(() => setBusy(false));
          }}>Remove token</button>
        )}
      </div>
    );
  }
  return (
    <div className="s-row s-row-stack">
      <RowText title="Private repositories" sub={sub} />
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <label className="sr" htmlFor="gh-token">GitHub token</label>
          <input id="gh-token" className="s-input mono" type="password" autoComplete="off" spellCheck={false} placeholder="github_pat_…" value={draft}
            aria-invalid={!!error || undefined} aria-describedby={error ? 'gh-token-error' : undefined} onChange={(e) => { setDraft(e.target.value); setError(''); }} />
          <button className="btn btn-secondary lg" disabled={busy || !draft.trim()}>Save token</button>
        </div>
        {error && <p id="gh-token-error" className="error-text" role="alert">{error}</p>}
      </form>
    </div>
  );
}
