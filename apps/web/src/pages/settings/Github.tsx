import { useState } from 'react';
import { api, wsPath, type GithubSettings } from '../../api';
import { AppTile } from '../../components/Avatar';
import { CopyField } from '../../components/CopyField';
import { useGithub, useWs } from '../../data';
import { useAsyncForm, useQueryView, useWsAction } from '../../hooks';
import { fullTime, isAdmin, when } from '../../lib';
import { toast } from '../../toast';
import { Button, Card, CardLoading, ListRow, LoadError, PageTitle, RowActions, RowText, Section, StatusDot, TextInput, useConfirm } from '../../ui';
import { InlineForm, RowNote, SwitchRow, useSettle } from './ui';

/**
 * Settings › GitHub. Linking works without anything here (a pull request's link in a comment, or a task's ref in its
 * title or branch); connecting adds GitHub's webhook, which keeps every link current and finishes tasks on merge.
 */
export function Github() {
  const { ws, info } = useWs();
  const admin = isAdmin(info.you.role);
  const gh = useGithub(ws);
  const view = useQueryView(gh);
  const { run, pending } = useWsAction();
  const [confirm, confirmDialog] = useConfirm();
  const put = (patch: Record<string, unknown>) => api.put<GithubSettings>(wsPath(ws, '/github'), patch);
  const key = info.settings.key;

  // Once GitHub delivers, the setup steps fold away; they come back for adding the webhook to another repository.
  const [steps, setSteps] = useState(false);

  const head = (
    <div className="s-intro">
      <PageTitle>GitHub</PageTitle>
      <p className="s-lede">
        Put a task’s ref in a pull request’s title or branch (<span className="mono">{key}-12</span>, <span className="mono">{key.toLowerCase()}-12-fix-login</span>),
        or paste a pull request or issue link in a task or a comment. It shows on the task, and agents see it in get_task.
      </p>
    </div>
  );

  if (view === 'error') return <>{head}<LoadError what="GitHub settings" error={gh.error!} onRetry={() => void gh.refetch()} /></>;
  const s = gh.data;
  const showSteps = admin && !!s && (!s.lastDeliveryAt || steps);
  return (
    <>
      {head}
      {!s ? <Card><CardLoading label="Loading GitHub settings…" rows={1} /></Card> : !s.connected ? (
        <Section title="Connection">
          <Card>
            <ListRow density="lg">
              <AppTile app="github" size={30} />
              <RowText title="Not connected" sub="Links to public repositories still show their title and state." />
              {admin
                ? <Button variant="primary" disabled={pending} onClick={() => void run(() => put({}), { ok: 'GitHub connected. Add the webhook next.', settle: true })}>Connect GitHub</Button>
                : <RowNote>An owner or admin connects it.</RowNote>}
            </ListRow>
          </Card>
        </Section>
      ) : (
        <>
          <Section title="Webhook">
            <Card>
              <ListRow density="lg">
                <AppTile app="github" size={30} />
                <RowText title={s.lastDeliveryAt ? 'Connected' : 'Waiting for GitHub'}
                  sub={s.lastDeliveryAt
                    ? <span title={fullTime(s.lastDeliveryAt)}>Last delivery {when(s.lastDeliveryAt)}{s.lastEvent ? ` · ${s.lastEvent.replace(/_/g, ' ')}` : ''}</span>
                    : 'Add the webhook below. GitHub sends a test delivery when you save it.'} />
                {s.lastDeliveryAt && <StatusDot tone="done" label="Receiving" />}
                {admin && s.lastDeliveryAt && (
                  <Button variant="ghost" aria-expanded={steps} onClick={() => setSteps((v) => !v)}>{steps ? 'Hide setup' : 'Setup'}</Button>
                )}
              </ListRow>
              {showSteps && <WebhookSteps s={s} />}
              {!admin && !s.lastDeliveryAt && (
                <ListRow density="lg"><RowNote>An owner or admin adds the webhook in GitHub.</RowNote></ListRow>
              )}
            </Card>
          </Section>
          <Section title="Options">
            <Card>
              <SwitchRow title="Mark a task Done when its pull request merges" sub="Once all of its pull requests are merged or closed, and no person still has a criterion to check."
                value={s.closeOnMerge} disabled={!admin} save={(v) => put({ closeOnMerge: v })}
                ok={(v) => (v ? 'Tasks close when their pull requests merge' : 'Tasks stay open when pull requests merge')} />
              <TokenRow s={s} admin={admin} save={(token) => put({ token })} />
            </Card>
          </Section>
          {admin && (
            <Section title="Connection">
              <Card>
                <ListRow density="lg">
                  <RowText title="New webhook secret" sub="GitHub’s deliveries are refused until the webhook has the new one." />
                  <RowActions>
                    <Button disabled={pending} onClick={async () => {
                      if (!(await confirm({ title: 'Make a new webhook secret?', action: 'Make a new secret', body: 'Paste it into the webhook in GitHub right after. Until then, its deliveries are refused.' }))) return;
                      void run(() => api.post<GithubSettings>(wsPath(ws, '/github/rotate'), {}), { ok: 'New secret made. Paste it into the webhook in GitHub.', settle: true });
                    }}>New secret</Button>
                  </RowActions>
                </ListRow>
                <ListRow density="lg">
                  <RowText title="Disconnect GitHub" sub="Deliveries stop and the secret and token are forgotten. Links stay on their tasks." />
                  <RowActions>
                    <Button variant="danger" disabled={pending} onClick={async () => {
                      if (!(await confirm({ title: 'Disconnect GitHub?', action: 'Disconnect', body: 'Remove the webhook in GitHub too. Links stay on their tasks but stop updating.' }))) return;
                      void run(() => api.del(wsPath(ws, '/github')), { ok: 'GitHub disconnected', settle: true });
                    }}>Disconnect</Button>
                  </RowActions>
                </ListRow>
              </Card>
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
  const settle = useSettle();
  const { run, pending } = useWsAction();
  const form = useAsyncForm(async () => {
    await save(draft.trim());
    await settle();
  }, { fallback: 'Could not save the token', onDone: () => { setDraft(''); toast('Token saved'); } });
  const sub = 'Read-only access to Pull requests and Issues, so pasted private links from repositories connected here show their title.';
  if (s.hasToken || !admin) {
    return (
      <ListRow density="lg">
        <RowText title="Private repositories" sub={s.hasToken ? 'A token is saved for pasted private links from repositories connected here.' : sub} />
        {admin && s.hasToken && (
          <RowActions>
            <Button variant="ghost" danger disabled={pending}
              onClick={() => void run(() => save(null), { ok: 'Token removed', fail: 'Could not remove the token', settle: true })}>Remove token</Button>
          </RowActions>
        )}
      </ListRow>
    );
  }
  return (
    <ListRow density="lg" className="s-stack">
      <RowText title="Private repositories" sub={sub} />
      <InlineForm label="GitHub token" hideLabel error={form.error} onSubmit={(e) => { e.preventDefault(); if (draft.trim()) void form.submit(); }}>
        {(w) => (
          <>
            <TextInput {...w} mono type="password" autoComplete="off" spellCheck={false} placeholder="github_pat_…" value={draft}
              onChange={(e) => { setDraft(e.target.value); form.clearError(); }} />
            <Button type="submit" size="lg" disabled={form.busy || !draft.trim()}>Save token</Button>
          </>
        )}
      </InlineForm>
    </ListRow>
  );
}
