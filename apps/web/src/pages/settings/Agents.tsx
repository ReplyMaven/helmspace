import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, wsPath, type Agent } from '../../api';
import { AppTile, OwnedAgent } from '../../components/Avatar';
import { useConfirm } from '../../components/Confirm';
import { LoadError } from '../../components/Empty';
import { HandIcon, I, Icon } from '../../components/icons';
import { RowMenu } from '../../components/RowMenu';
import { useShell } from '../../components/Shell';
import { WAKE_APPS, WakeupDialog } from '../../components/WakeupSetup';
import { useAgents, useWs, useWsMutation } from '../../data';
import { APP_NAMES, canConnectAgents, errorMessage, isAdmin, joinNames, webUrl, when } from '../../lib';
import { toast } from '../../toast';
import { RowText, Title, useSettle } from './ui';

const EVENT_LABELS: Record<string, string> = { 'task.assigned': 'assignments', 'task.mentioned': 'mentions', 'task.commented': 'comments', 'review.answered': 'review answers' };
const DELIVERY_ERRORS: Record<string, string> = {
  connection_refused: 'cannot reach its app', timeout: 'its app does not answer in time', tls_error: 'its app has a certificate problem',
  http_4xx: 'its app turns them down', http_5xx: 'its app has an error', redirect: 'its app redirects them',
};

const LINK_ERRORS: Record<string, string> = {
  key_rejected: 'the link didn’t accept the key', forbidden: 'the account can’t use this link', not_found: 'the link doesn’t exist anymore',
  paused: 'the routine is paused', redirect: 'the link redirects somewhere else', http_4xx: 'the link turns them down', http_5xx: 'the link’s server has errors',
  connection_refused: 'Helmspace can’t reach the link', tls_error: 'Helmspace can’t reach the link securely', timeout: 'the link doesn’t answer in time',
};
const ANSWER_WINDOW = 30 * 60_000;

function clock(ms: number): string {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

interface WakeLine { text: string; warn: boolean; fix?: boolean; session?: string | null }

/**
 * Agents that start on their own: with a wake-up link (or a broken one), or because their app subscribed to MCP Events.
 * The rest get no line here; Settings offers the link for apps that can take one.
 */
function wakeLine(agent: Agent): WakeLine | null {
  const k = agent.wakeup;
  if (k) {
    if (k.failedSince) return { text: `Wake-ups failing since ${clock(k.failedSince)}: ${LINK_ERRORS[k.lastError ?? ''] ?? 'the call failed'}.`, warn: true, fix: true };
    const unanswered = !!k.lastSentAt && (!k.checkedInAt || k.checkedInAt < k.lastSentAt) && Date.now() - k.lastSentAt > ANSWER_WINDOW;
    if (unanswered) return { text: `Woken ${when(k.lastSentAt!)} but it hasn’t checked in.`, warn: true, fix: true };
    if (k.lastError === 'rate_limited') return { text: 'Starts when it gets work · waiting out its app’s hourly limit', warn: false };
    return { text: k.lastSentAt ? `Starts when it gets work · last started ${when(k.lastSentAt)}` : 'Starts when it gets work', warn: false, session: k.kind === 'claude_routine' ? webUrl(k.lastSessionUrl) : null };
  }
  const w = agent.watching;
  if (!w) return null;
  if (w.failedSince) return { text: `Wake-ups failing: ${DELIVERY_ERRORS[w.lastError ?? ''] ?? 'delivery failed'}`, warn: true };
  return { text: `Starts on its own for ${joinNames(w.events.map((e) => EVENT_LABELS[e] ?? e))}`, warn: false };
}

/** Agents grouped under the app sign-in they work through: each group is one connection, with its own Add an agent. */
export function Agents() {
  const { ws, info } = useWs();
  const shell = useShell();
  const agents = useAgents(ws);
  const list = agents.data ?? [];
  // An added agent whose connection you can't see (someone else's) stands as its own group.
  const roots = list.filter((a) => !a.connectionId || !list.some((r) => r.id === a.connectionId));
  return (
    <>
      <Title title="Agents" />
      {agents.error && !agents.data && <LoadError what="agents" error={agents.error} onRetry={() => void agents.refetch()} />}
      {agents.isPending && <div className="s-card"><div className="s-row s-empty">Loading…</div></div>}
      {agents.data && list.length === 0 && (
        <div className="s-card">
          <div className="s-row s-empty">
            <span className="s-empty-tile" aria-hidden="true"><Icon d={I.link} size={14} /></span>
            <RowText title="No agents connected yet" />
          </div>
        </div>
      )}
      {roots.map((root) => <Connection key={root.id} root={root} agents={[root, ...list.filter((a) => a.connectionId === root.id)]} />)}
      {canConnectAgents(info) && (
        <button type="button" className="btn btn-primary lg" style={{ alignSelf: 'flex-start' }} onClick={() => shell.connectAgent()}>
          <Icon d={I.plus} size={14} sw={1.6} />Connect an agent
        </button>
      )}
    </>
  );
}

/** One app sign-in: "Grok Bot · Connected by you · Nov 26", its agents, and Add an agent. */
function Connection({ root, agents }: { root: Agent; agents: Agent[] }) {
  const { info, me } = useWs();
  const shell = useShell();
  const app = APP_NAMES[root.app] ?? 'Another app';
  const by = root.approvedById === me.user.id ? 'you' : root.approvedBy;
  const canAdd = !root.connectionId && root.status === 'active' && (isAdmin(info.you.role) || root.approvedById === me.user.id);
  return (
    <section className="s-section s-conn" aria-label={app}>
      <div className="s-conn-head">
        <AppTile app={root.app} size={30} />
        <span className="s-row-text">
          <h2 className="ellipsis">{app}</h2>
          <span className="s-sub ellipsis">Connected by {by} · {when(root.created_at)}</span>
        </span>
        {canAdd && (
          <button type="button" className="btn btn-ghost" onClick={() => shell.connectAgent({ app: root.app, addTo: root.id })}>
            <Icon d={I.plus} size={12} sw={1.6} />Add an agent
          </button>
        )}
      </div>
      <div className="s-card">
        {agents.map((a) => <AgentRow key={a.id} agent={a} connection={a.id === root.id && !a.connectionId ? agents.slice(1) : null} />)}
      </div>
    </section>
  );
}

/** `connection` is set on the agent that holds an app's sign-in: the agents added under it, which go with it. */
function AgentRow({ agent, connection }: { agent: Agent; connection: Agent[] | null }) {
  const { ws, info, me, actors } = useWs();
  const [renaming, setRenaming] = useState(false);
  const [settingWake, setSettingWake] = useState(false);
  const [name, setName] = useState(agent.display_name);
  const canManage = isAdmin(info.you.role) || agent.approvedById === me.user.id;
  const owner = info.actors.find((a) => a.kind === 'user' && a.id === actors.get(agent.actorId)?.ownerId) ?? null;
  const app = agent.app !== 'other' && APP_NAMES[agent.app] ? APP_NAMES[agent.app] : 'its app';
  const settle = useSettle();
  const [confirm, confirmDialog] = useConfirm();
  const change = useWsMutation(ws, (fn: () => Promise<unknown>) => fn());
  const run = (fn: () => Promise<unknown>, ok: string) => change.mutateAsync(fn).then(settle).then(() => toast(ok)).catch((e) => toast(errorMessage(e)));
  const commit = () => {
    setRenaming(false);
    const next = name.trim();
    if (next && next !== agent.display_name) void run(() => api.patch(wsPath(ws, `/agents/${agent.id}`), { name: next }), `Renamed to ${next}`);
    else setName(agent.display_name);
  };
  const wake = agent.status === 'active' ? wakeLine(agent) : null;
  const canWake = canManage && agent.status === 'active' && WAKE_APPS.has(agent.app);
  // Claude and Grok Bot agents get the offer in the row; any agent that can take a link has it in the menu.
  const offerWake = canWake && !agent.wakeup && !agent.watching && (agent.app === 'claude' || agent.app === 'grokbot');
  return (
    <div className="s-row">
      <OwnedAgent agent={{ id: agent.actorId, name: agent.display_name, kind: 'agent', app: agent.app }} owner={owner} size={30} ring="var(--bg-raised)" />
      <span className="s-row-text">
        {renaming ? (
          <form onSubmit={(e) => { e.preventDefault(); commit(); }}>
            <input className="s-input" autoFocus maxLength={80} aria-label={`New name for ${agent.display_name}`} value={name} onChange={(e) => setName(e.target.value)} onBlur={commit}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setName(agent.display_name); setRenaming(false); } }} style={{ height: 28, padding: '0 8px', marginLeft: -9 }} />
          </form>
        ) : <span className="ellipsis">{change.isPending && name.trim() ? name.trim() : agent.display_name}</span>}
        {wake && (
          <span className={wake.warn ? 's-wake warn' : 's-wake'}>
            {wake.warn && <span className="s-wake-hand"><HandIcon size={12} /></span>}
            <span>
              {wake.text}
              {wake.session && <> · <a className="s-wake-link" href={wake.session} target="_blank" rel="noreferrer">Open session<Icon d={I.external} size={10} sw={1.6} /></a></>}
              {wake.fix && canWake && <> <button type="button" className="s-wake-link strong" onClick={() => setSettingWake(true)}>Fix</button></>}
            </span>
          </span>
        )}
        {offerWake && <button type="button" className="s-wake-link offer" onClick={() => setSettingWake(true)}>Start it when it gets work</button>}
      </span>
      <span className="hide-sm" style={{ flex: 'none', width: 120, textAlign: 'right', fontSize: 12, color: agent.status === 'suspended' ? 'var(--attention-text)' : 'var(--text-4)' }}>
        {agent.status === 'suspended' ? 'Paused · reconnect' : agent.last_seen_at ? `Active ${when(agent.last_seen_at)}` : 'Not active yet'}
      </span>
      {canManage ? (
        <RowMenu label={`Options for ${agent.display_name}`}>
          {(close) => (
            <>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); setName(agent.display_name); setRenaming(true); }}>Rename</button>
              <Link to={`/w/${ws}/tasks?assignee=${agent.actorId}`} role="menuitem" className="menu-item" onClick={close}>Show its tasks</Link>
              {canWake && !agent.wakeup && (
                <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); setSettingWake(true); }}>Start it when it gets work…</button>
              )}
              {canWake && agent.wakeup && (
                <>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); setSettingWake(true); }}>Change wake-up link…</button>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void run(() => api.del(wsPath(ws, `/agents/${agent.id}/wakeup`)), `${agent.display_name} no longer starts on its own`); }}>Turn off wake-ups</button>
                </>
              )}
              <span className="menu-sep" />
              {connection ? (
                <button type="button" role="menuitem" className="menu-item danger" onClick={() => {
                  close();
                  const all = [agent, ...connection].map((a) => a.display_name);
                  void confirm({
                    title: `Disconnect ${app === 'its app' ? agent.display_name : app}?`, action: 'Disconnect',
                    body: <>{joinNames(all)} {all.length > 1 ? 'lose' : 'loses'} access to {info.name} right away and can no longer be assigned tasks. Their tasks and history stay. To bring {all.length > 1 ? 'them' : 'it'} back, connect {app} again.</>,
                  }).then((ok) => { if (ok) void run(() => api.del(wsPath(ws, `/agents/${agent.id}`)), `Disconnected ${app === 'its app' ? agent.display_name : app}`); });
                }}>{app === 'its app' ? 'Disconnect…' : `Disconnect ${app}…`}</button>
              ) : (
                <button type="button" role="menuitem" className="menu-item danger" onClick={() => {
                  close();
                  void confirm({ title: `Remove ${agent.display_name}?`, action: 'Remove', body: <>It can no longer work in {info.name} or be assigned tasks. Its tasks and history stay. The other agents on {app} keep working.</> })
                    .then((ok) => { if (ok) void run(() => api.del(wsPath(ws, `/agents/${agent.id}`)), `Removed ${agent.display_name}`); });
                }}>Remove…</button>
              )}
            </>
          )}
        </RowMenu>
      ) : <span className="s-more-space" aria-hidden="true" />}
      {confirmDialog}
      {settingWake && <WakeupDialog agent={agent} onClose={() => setSettingWake(false)} />}
    </div>
  );
}
