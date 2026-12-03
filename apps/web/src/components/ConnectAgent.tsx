import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, wsPath, type Agent } from '../api';
import { refreshActive, useAgents, useWs } from '../data';
import { APP_NAMES, errorMessage, isAdmin, when } from '../lib';
import { toast } from '../toast';
import { AppTile, Avatar, OwnedAgent } from './Avatar';
import { CopyField } from './CopyField';
import { I, Icon, RunningIcon } from './icons';
import { Modal } from '../ui/Popover';
import { identityLine, WAKE_APPS, WakeupPanel } from './WakeupSetup';

/** Where the dialog opens: an app's page, or straight into adding an agent to a connection. */
export interface ConnectTarget { app?: string; addTo?: string }

/** In the order they are offered. Steps are what to do inside that app. */
const APPS: { id: string; steps: (ws: string) => string[] }[] = [
  { id: 'claude', steps: (ws) => ['In Claude, open Settings › Connectors.', 'Choose Add custom connector and paste the link below.', `Sign in to Helmspace when Claude asks, and allow access to ${ws}.`] },
  { id: 'grokbot', steps: () => ['In Grok Bot, open Connect apps.', 'Choose Add a custom connector › Remote HTTPS and paste the link below.', 'Sign in to Helmspace when asked.'] },
  { id: 'dots', steps: () => ['In ChatGPT, add Helmspace to your dot with the link below.', 'Sign in to Helmspace when asked.', 'Ask your dot to watch Helmspace for tasks assigned to it.'] },
  { id: 'muse', steps: () => ['In Muse, open Settings › Connectors.', 'Add Helmspace with the link below.', 'Sign in to Helmspace when asked.'] },
  { id: 'other', steps: () => ['In the app, add an MCP server and paste the link below.', 'Sign in to Helmspace when asked.'] },
];

function AppMark({ app, size }: { app: string; size: number }) {
  if (app === 'other') {
    return <span className="cn-plus" style={{ width: size, height: size, borderRadius: size >= 32 ? 10 : 7 }} aria-hidden="true"><Icon d={I.plus} size={Math.round(size * 0.42)} sw={1.6} /></span>;
  }
  return <AppTile app={app} size={size} />;
}

/**
 * Connects an app, or, once it is connected, shows its agents and adds more under the same sign-in. When a new app
 * signs in, or an added agent is ready, the dialog hands over to New task with it assigned.
 */
export function ConnectAgentDialog({ onClose, onConnected, target = {} }: { onClose: () => void; onConnected: (agent: Agent) => void; target?: ConnectTarget }) {
  const { ws, info, me } = useWs();
  const qc = useQueryClient();
  const [app, setApp] = useState<string | null>(target.app ?? null);
  /** The agent whose wake-up link is being set up: one that just connected (`fresh`), or one picked from the list. */
  const [waking, setWaking] = useState<{ agent: Agent; fresh: boolean } | null>(null);
  /** The connection an agent is being added to; the key starts a fresh form for "Add another agent". */
  const [adding, setAdding] = useState<{ id: string; key: number } | null>(target.addTo ? { id: target.addTo, key: 0 } : null);
  /** The sign-in steps, shown again for an app that is connected (to sign in again). */
  const [signIn, setSignIn] = useState(false);
  const known = useRef<Set<string> | null>(null);
  // While someone follows the steps, look for the new agent every few seconds (realtime nudges also refresh it).
  const agents = useAgents(ws, { staleTime: 5_000, refetchInterval: app && !waking && !adding ? 3_000 : false });
  const list = agents.data ?? [];

  useEffect(() => {
    if (!agents.data) return;
    if (!known.current) {
      known.current = new Set(agents.data.map((a) => a.id));
      return;
    }
    // Agents added in this dialog arrive with a connection; only a new sign-in counts here.
    for (const a of agents.data) if (a.connectionId) known.current.add(a.id);
    const fresh = agents.data.find((a) => !known.current!.has(a.id) && a.status === 'active');
    if (!fresh) return;
    known.current.add(fresh.id);
    // The assignee list comes from the workspace's actors: refresh them so the new agent can be picked right away.
    void refreshActive(qc, ws).then(() => {
      // Apps Helmspace can wake get that step next, in the same window; the rest go straight to a task.
      if (WAKE_APPS.has(fresh.app)) {
        setApp(fresh.app);
        setWaking({ agent: fresh, fresh: true });
        return;
      }
      toast(`${fresh.display_name} connected`);
      onConnected(fresh);
    });
  }, [agents.data, qc, ws, onConnected]);
  const connected = (id: string) => list.filter((a) => a.status === 'active' && (id === 'other' ? !APPS.some((x) => x.id === a.app) || a.app === 'other' : a.app === id));
  /** Your sign-ins to this app: the agents that hold one. */
  const mine = (id: string) => connected(id).filter((a) => !a.connectionId && a.approvedById === me.user.id);
  const family = (root: Agent) => [root, ...list.filter((a) => a.connectionId === root.id && a.status !== 'revoked')];
  const addingTo = adding ? list.find((a) => a.id === adding.id) : undefined;
  const nameOf = (id: string) => (id === 'other' ? 'Another app' : APP_NAMES[id] ?? id);
  const current = APPS.find((a) => a.id === app);
  /** The agents already connected from that app, when their names say more than the app's own. */
  const names = (id: string, on: Agent[]) => on.map((x) => x.display_name).filter((n) => n !== nameOf(id) && n !== APP_NAMES[id]).join(', ');
  /** Agents from this app that the viewer can set wake-ups for. */
  const wakeable = (id: string) => (WAKE_APPS.has(id) ? connected(id).filter((a) => isAdmin(info.you.role) || a.approvedById === me.user.id) : []);
  const wakeState = (a: Agent) => {
    const k = a.wakeup;
    if (k?.failedSince) return { text: 'Wake-ups failing', warn: true };
    if (k) return { text: k.lastSentAt ? `Starts when it gets work · last started ${when(k.lastSentAt)}` : 'Starts when it gets work', warn: false };
    if (a.watching) return { text: 'Starts on its own', warn: false };
    return { text: 'Doesn’t start on its own yet', warn: false };
  };

  const close = (
    <button type="button" className="cn-close" aria-label="Close" onClick={onClose}><Icon d={I.x} size={14} sw={1.6} /></button>
  );

  return (
    <Modal open onClose={onClose} label="Connect an agent" width={current ? 780 : 600} className="cn">
      {!current ? (
        <div className="cn-pick">
          {close}
          <div className="cn-head">
            <h2>Connect an agent</h2>
          </div>
          <div className="cn-grid">
            {APPS.map((a) => {
              const on = connected(a.id);
              const who = names(a.id, on);
              return (
                <button key={a.id} type="button" className="cn-tile" onClick={() => setApp(a.id)} data-autofocus={a.id === 'claude' ? true : undefined}>
                  {on.length > 0 && <span className="cn-on"><i aria-hidden="true" />{on.length === 1 ? 'Connected' : `${on.length} connected`}</span>}
                  <AppMark app={a.id} size={40} />
                  <span className="cn-tile-text">
                    <span className="cn-tile-name">{nameOf(a.id)}</span>
                    {who && <span className="cn-tile-cap">{who}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="cn-split">
          <div className="cn-side">
            <div className="cn-side-title">Connect an agent</div>
            <div role="tablist" aria-orientation="vertical" aria-label="Agent app" className="cn-list">
              {APPS.map((a) => (
                <button key={a.id} type="button" role="tab" aria-selected={a.id === app} className="cn-row" onClick={() => { setApp(a.id); setWaking(null); setAdding(null); setSignIn(false); }}>
                  <AppMark app={a.id} size={24} />
                  <span className="cn-row-name">{nameOf(a.id)}</span>
                  {connected(a.id).length > 0 && <span className="cn-row-count" aria-label={`${connected(a.id).length} connected`}>{connected(a.id).length}</span>}
                </button>
              ))}
            </div>
          </div>
          <div role="tabpanel" className="cn-main">
            {close}
            {adding && addingTo ? (
              <AddAgent key={adding.key} connection={addingTo} onBack={() => setAdding(null)} onTask={onConnected}
                onAnother={() => setAdding({ id: addingTo.id, key: adding.key + 1 })} />
            ) : waking ? (
              waking.fresh ? (
                <WakeupPanel agent={waking.agent} connected onSkip={() => onConnected(waking.agent)} onDone={() => onConnected(waking.agent)} doneLabel={`Give ${waking.agent.display_name} a task`} />
              ) : (
                <WakeupPanel agent={waking.agent} onSkip={() => setWaking(null)} onDone={() => setWaking(null)} doneLabel="Done" skipLabel="Back" />
              )
            ) : mine(current.id).length > 0 && !signIn ? (
              <ConnectedApp app={current.id} root={mine(current.id)[0]!} agents={family(mine(current.id)[0]!)} wakeState={wakeState}
                onWake={(a) => setWaking({ agent: a, fresh: false })} onAdd={(root) => setAdding({ id: root.id, key: 0 })} onSignIn={() => setSignIn(true)} />
            ) : (
              <>
                <h2>{current.id === 'other' ? 'Connect your custom agent' : `Connect ${nameOf(current.id)}`}</h2>
                <ol className="cn-steps">
                  {current.steps(info.name).map((s) => <li key={s}>{s}</li>)}
                </ol>
                <CopyField key={current.id} text={info.mcpUrl} label="Helmspace link" />
                {wakeable(current.id).length > 0 && (
                  <section className="cn-wake" aria-labelledby="cn-wake-h">
                    <h3 id="cn-wake-h">Connected</h3>
                    <div className="cn-wake-list">
                      {wakeable(current.id).map((a) => {
                        const st = wakeState(a);
                        return (
                          <div key={a.id} className="cn-wake-row">
                            <Avatar actor={{ id: a.actorId, name: a.display_name, kind: 'agent', app: a.app }} size={24} />
                            <span className="cn-wake-text">
                              <span className="ellipsis">{a.display_name}</span>
                              <span className={st.warn ? 'cn-wake-sub warn' : 'cn-wake-sub'}>{st.text}</span>
                            </span>
                            <button type="button" className="btn btn-secondary" onClick={() => setWaking({ agent: a, fresh: false })}>
                              {a.wakeup ? (a.wakeup.failedSince ? 'Fix' : 'Change') : 'Set up'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
                <div className="cn-wait" role="status">
                  <RunningIcon small />
                  <span>Waiting for {current.id === 'other' ? 'your agent' : nameOf(current.id)} to sign in…</span>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

/** An app you are signed in to: its agents, and adding another under the same sign-in. */
function ConnectedApp({ app, root, agents, wakeState, onWake, onAdd, onSignIn }: {
  app: string; root: Agent; agents: Agent[]; wakeState: (a: Agent) => { text: string; warn: boolean };
  onWake: (a: Agent) => void; onAdd: (root: Agent) => void; onSignIn: () => void;
}) {
  const { info } = useWs();
  const me = info.actors.find((a) => a.id === info.you.actorId);
  const name = APP_NAMES[app] ?? 'Another app';
  const canWake = WAKE_APPS.has(app);
  return (
    <>
      <div className="cn-title">
        <h2>{name}</h2>
        <span className="cn-state"><i aria-hidden="true" />Connected by you · {new Date(root.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
      </div>
      <section className="cn-wake" aria-labelledby="cn-agents-h">
        <h3 id="cn-agents-h">Agents</h3>
        <div className="cn-wake-list">
          {agents.map((a) => {
            const st = wakeState(a);
            return (
              <div key={a.id} className="cn-wake-row">
                <OwnedAgent agent={{ id: a.actorId, name: a.display_name, kind: 'agent', app: a.app }} owner={me} size={28} ring="var(--bg-foot)" />
                <span className="cn-wake-text">
                  <span className="ellipsis">{a.display_name}</span>
                  <span className={st.warn ? 'cn-wake-sub warn' : 'cn-wake-sub'}>{canWake ? st.text : a.last_seen_at ? `Active ${when(a.last_seen_at)}` : 'Not active yet'}</span>
                </span>
                {canWake && (
                  <button type="button" className="btn btn-secondary" onClick={() => onWake(a)}>{a.wakeup ? (a.wakeup.failedSince ? 'Fix' : 'Change') : 'Set up'}</button>
                )}
              </div>
            );
          })}
          <button type="button" className="cn-wake-row cn-add" onClick={() => onAdd(root)}>
            <span className="cn-add-tile" aria-hidden="true"><Icon d={I.plus} size={13} sw={1.6} /></span>
            <span>Add an agent</span>
          </button>
        </div>
      </section>
      <div className="cn-foot">
        <button type="button" className="btn btn-ghost cn-quiet" onClick={onSignIn}>Sign in to {name} again</button>
      </div>
    </>
  );
}

/** "Grok Bot / Add an agent": the app goes back, the step you are on stays bright. */
function Crumbs({ app, onBack, children }: { app: string; onBack: () => void; children: ReactNode }) {
  return (
    <nav className="cn-crumbs" aria-label="Breadcrumb">
      <button type="button" onClick={onBack}>{APP_NAMES[app] ?? 'Another app'}</button>
      <span aria-hidden="true">/</span>
      <h2>{children}</h2>
    </nav>
  );
}

/**
 * Adds an agent under an app's sign-in: name it, give it the line that names it (with its wake-up routine, for apps
 * Helmspace can wake), then wait for it to check in. It exists from the moment it's named; a later edit renames it.
 */
function AddAgent({ connection, onBack, onTask, onAnother }: { connection: Agent; onBack: () => void; onTask: (a: Agent) => void; onAnother: () => void }) {
  const { ws, info } = useWs();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [madeId, setMadeId] = useState<string | null>(null);
  const made = useRef<{ id: string; name: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const wakes = WAKE_APPS.has(connection.app);
  const agents = useAgents(ws, { staleTime: 2_000, refetchInterval: madeId ? 3_000 : false });
  const created = agents.data?.find((a) => a.id === madeId) ?? null;
  const clean = name.trim();
  const shown = clean || 'your agent';
  const me = info.actors.find((a) => a.id === info.you.actorId);
  const app = APP_NAMES[connection.app] ?? 'the app';
  const routine = connection.app === 'claude';
  // A fresh form ("Add another agent") starts in the name field, as the dialog does when it opens.
  useEffect(() => {
    const raf = requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(raf);
  }, []);

  /** Makes the agent (or renames it to what the field says now). Null when there is no name yet or it was refused. */
  const save = useCallback(async (): Promise<{ id: string } | null> => {
    if (!clean) {
      if (made.current) setName(made.current.name);
      else { setError('Name it first.'); input.current?.focus(); }
      return made.current;
    }
    try {
      if (!made.current) {
        const r = await api.post<{ agentId: string }>(wsPath(ws, `/agents/${connection.id}/agents`), { name: clean });
        made.current = { id: r.agentId, name: clean };
        setMadeId(r.agentId);
      } else if (made.current.name !== clean) {
        await api.patch(wsPath(ws, `/agents/${made.current.id}`), { name: clean });
        made.current = { ...made.current, name: clean };
      }
      setError('');
      void refreshActive(qc, ws);
      return made.current;
    } catch (e) {
      setError(errorMessage(e, 'Could not add the agent'));
      return null;
    }
  }, [clean, ws, connection.id, qc]);
  // Leaving the field and clicking Copy both save. One at a time, or the second makes the agent again and is told the name is taken.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const commit = useCallback(() => {
    const run = saving.current.then(save);
    saving.current = run;
    return run;
  }, [save]);

  /** Copying the line needs a name in it; the agent is made right then, so its first call finds it. */
  const named = () => {
    if (!clean) { setError('Name it first.'); input.current?.focus(); return false; }
    void commit();
    return true;
  };
  const head = <Crumbs app={connection.app} onBack={onBack}>{routine ? 'Add a routine as an agent' : 'Add an agent'}</Crumbs>;
  const nameStep = {
    label: <label htmlFor="cn-add-name">Name it</label>,
    body: (
      <div className="cn-name">
        <OwnedAgent agent={{ id: madeId ?? 'new', name: clean || '?', kind: 'agent', app: connection.app }} owner={me} size={36} ring="var(--bg-dialog)" />
        <input id="cn-add-name" ref={input} className="cn-name-input" value={name} maxLength={80} autoComplete="off" data-autofocus
          placeholder={routine ? 'What the routine does, like SEO digest' : 'Like Researcher'}
          aria-invalid={!!error} aria-describedby={error ? 'cn-add-error' : undefined}
          onChange={(e) => { setName(e.target.value); setError(''); }} onBlur={() => { if (clean || made.current) void commit(); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void commit(); } }} />
        {error && <p id="cn-add-error" className="wk-error" role="alert">{error}</p>}
      </div>
    ),
  };
  const ready = (s: { checkedIn: boolean; checkedInAt: number | null }) => created && (
    <AddedReady agent={created} wakes={wakes} checkedIn={s.checkedIn} checkedInAt={s.checkedInAt} onBack={onBack} onTask={() => onTask(created)} onAnother={onAnother} />
  );

  if (wakes) {
    const draft = created ?? ({ ...connection, id: madeId ?? '', actorId: '', display_name: shown, connectionId: connection.id, wakeup: null, watching: null, last_seen_at: null } as Agent);
    return (
      <WakeupPanel agent={draft} head={head} identity={clean ? identityLine(clean) : undefined} before={nameStep} ensureAgent={commit} beforeCopy={named}
        ready={(s) => ready(s)} onSkip={() => void commit().then((a) => { if (a) onBack(); })}
        onDone={() => created && onTask(created)} doneLabel={`Give ${shown} a task`} skipLabel="Set up wake-ups later" />
    );
  }
  // Apps Helmspace doesn't wake: the line in its instructions, then its first call.
  if (created?.last_seen_at) return <>{ready({ checkedIn: false, checkedInAt: null })}</>;
  return (
    <>
      {head}
      <ol className="wk-steps">
        <li className="wk-step"><span className="wk-num" aria-hidden="true">1</span><div className="wk-body">{nameStep.label}{nameStep.body}</div></li>
        <li className="wk-step">
          <span className="wk-num" aria-hidden="true">2</span>
          <div className="wk-body">
            <span>Add this line to its instructions in {app}.</span>
            <CopyField text={identityLine(clean || '…')} beforeCopy={named} />
          </div>
        </li>
      </ol>
      <div className="wk-foot">
        <span className="wk-status" role="status"><RunningIcon small /><span>{madeId ? `Waiting for ${shown} to make its first call…` : 'Name it to start'}</span></span>
      </div>
    </>
  );
}

/** "Grok Bot / Researcher": it named itself on a call, and (for apps Helmspace wakes) its test run checked in. */
function AddedReady({ agent, wakes, checkedIn, checkedInAt, onBack, onTask, onAnother }: {
  agent: Agent; wakes: boolean; checkedIn: boolean; checkedInAt: number | null; onBack: () => void; onTask: () => void; onAnother: () => void;
}) {
  const { info } = useWs();
  const me = info.actors.find((a) => a.id === info.you.actorId);
  const signed = !!agent.last_seen_at;
  const seen = checkedIn && checkedInAt ? checkedInAt : agent.last_seen_at;
  const tick = <Icon d={I.check} size={14} sw={1.8} color="var(--done)" />;
  return (
    <>
      <Crumbs app={agent.app} onBack={onBack}>{agent.display_name}</Crumbs>
      <div className="cn-wake-list">
        <div className="cn-wake-row tall">
          <OwnedAgent agent={{ id: agent.actorId, name: agent.display_name, kind: 'agent', app: agent.app }} owner={me} size={32} ring="var(--bg-foot)" />
          <span className="cn-wake-text">
            <span className="ellipsis">{agent.display_name}</span>
            <span className="cn-wake-sub">Your agent in {APP_NAMES[agent.app] ?? 'its app'}</span>
          </span>
          <span className="cn-state" role="status">
            {seen ? <><i aria-hidden="true" />Checked in {when(seen)}</> : <><RunningIcon small />Waiting for its first run…</>}
          </span>
        </div>
        <div className="cn-wake-row">
          <span className="cn-check">{signed ? tick : <RunningIcon small />}</span>
          <span className="cn-wake-text">
            <span>Signs its work as {agent.display_name}</span>
            <span className="cn-wake-sub">{signed ? 'Its first call to Helmspace used that name' : 'Waiting for its first call'}</span>
          </span>
        </div>
        {wakes && (
          <div className="cn-wake-row">
            <span className="cn-check">{checkedIn ? tick : <RunningIcon small />}</span>
            <span className="cn-wake-text">
              <span>Starts when it gets work</span>
              <span className="cn-wake-sub">{checkedIn && checkedInAt ? `A test run reached it ${when(checkedInAt)}` : 'Waiting for the test run to check in'}</span>
            </span>
          </div>
        )}
      </div>
      <div className="cn-actions">
        <button type="button" className="btn btn-primary lg" onClick={onTask} data-autofocus>Give {agent.display_name} a task</button>
        <button type="button" className="btn btn-secondary lg" onClick={onAnother}>Add another agent</button>
      </div>
    </>
  );
}
