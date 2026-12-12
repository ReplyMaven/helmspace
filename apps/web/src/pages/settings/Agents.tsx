import { useId, useState, type ReactNode } from 'react';
import { api, wsPath, type AccessLevel, type Agent } from '../../api';
import { AppTile, OwnedAgent } from '../../components/Avatar';
import { HandIcon, I, Icon } from '../../components/icons';
import { RowMenu } from '../../components/RowMenu';
import { useShell } from '../../components/Shell';
import { MACHINE_APPS, WAKE_APPS, WakeupDialog } from '../../components/WakeupSetup';
import { runnerOutdated, useAgents, useRunnerVersion, useWs } from '../../data';
import { useInlineEdit, useQueryView, useWsAction } from '../../hooks';
import { APP_NAMES, canConnectAgents, isAdmin, joinNames, webUrl, when } from '../../lib';
import { Button, Card, CardEmpty, CardLoading, LinkButton, ListRow, LoadError, MenuItem, MenuSep, PageTitle, RowText, Select, StatusDot, TextInput, useConfirm } from '../../ui';
import { MenuSlot, RowNote } from './ui';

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

/** What an agent's machine may let its sessions do, as the link page says it too. */
const ACCESS_OPTIONS: { value: AccessLevel; label: string; hint: string }[] = [
  { value: 'auto', label: 'Auto', hint: 'Asks before anything risky' },
  { value: 'edit', label: 'Edit files', hint: 'Asks before running commands' },
  { value: 'read', label: 'Read only', hint: 'Asks before any change' },
];

function clock(ms: number): string {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

interface WakeLine { text: string; warn: boolean; fix?: boolean; update?: boolean; session?: string | null }

/**
 * Agents that start on their own: with a wake-up link (or a broken one), or because their app subscribed to MCP Events.
 * The rest get no line here; Settings offers the link for apps that can take one.
 */
function wakeLine(agent: Agent, runner: string | null | undefined): WakeLine | null {
  const r = agent.runner;
  if (r) {
    const failing = r.failedSince ? `Sessions failing on ${r.machine} since ${clock(r.failedSince)}: ${r.lastError ?? 'the session could not start'}` : null;
    // A machine that is off is ordinary; it is a problem once work is waiting for it, or its last session failed.
    if (!r.online && failing) return { text: failing, warn: true, fix: true };
    if (!r.online) {
      const since = `offline since ${clock(r.lastSeenAt ?? r.connectedAt)}`;
      return r.waiting ? { text: `${r.machine} has been ${since} · work is waiting.`, warn: true, fix: true } : { text: `Starts on ${r.machine} when it gets work · ${since}`, warn: false };
    }
    if (failing) return { text: failing, warn: true, fix: true };
    // Its sessions still run when they can't show in its native harness: the line says why, to fix on the machine.
    if (r.showInHarness && r.harnessNote) return { text: `Can’t show in its native harness: ${r.harnessNote}.`, warn: true };
    const shown = r.showInHarness ? ` · shown in its native harness${r.harnessByCommand !== null ? ', set by its command' : ''}` : '';
    if (runnerOutdated(r, runner)) return { text: `Starts on ${r.machine} when it gets work${shown} · a newer runner is out`, warn: false, update: true };
    return { text: `Starts on ${r.machine} when it gets work${shown}${r.lastStartedAt ? ` · last started ${when(r.lastStartedAt)}` : ''}`, warn: false };
  }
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
  // A machine's Online/Offline changes with no activity in the workspace to announce it: look again now and then.
  const agents = useAgents(ws, { refetchInterval: (q) => (q.state.data?.some((a) => a.runner) ? 30_000 : false) });
  const view = useQueryView(agents);
  const list = agents.data ?? [];
  // An added agent whose connection you can't see (someone else's) stands as its own group.
  const roots = list.filter((a) => !a.connectionId || !list.some((r) => r.id === a.connectionId));
  return (
    <>
      <PageTitle>Agents</PageTitle>
      {view === 'error' && <LoadError what="agents" error={agents.error!} onRetry={() => void agents.refetch()} />}
      {view === 'loading' && <Card><CardLoading label="Loading agents…" /></Card>}
      {view === 'empty' && <Card><CardEmpty icon={<Icon d={I.link} size={14} />} title="No agents connected yet" /></Card>}
      {roots.map((root) => <Connection key={root.id} root={root} agents={[root, ...list.filter((a) => a.connectionId === root.id)]} />)}
      {canConnectAgents(info) && (
        <div>
          <Button variant="primary" size="lg" icon={I.plus} onClick={() => shell.connectAgent()}>Connect an agent</Button>
        </div>
      )}
    </>
  );
}

/** One app sign-in: "Grok Bot · Connected by you · Nov 26", its agents, and Add an agent. */
function Connection({ root, agents }: { root: Agent; agents: Agent[] }) {
  const { me } = useWs();
  const shell = useShell();
  const heading = useId();
  const app = APP_NAMES[root.app] ?? 'Another app';
  const by = root.approvedById === me.user.id ? 'you' : root.approvedBy;
  const canAdd = !root.connectionId && root.status === 'active' && root.approvedById === me.user.id;
  return (
    <section className="s-conn" aria-labelledby={heading}>
      <div className="s-conn-head">
        <AppTile app={root.app} size={30} />
        <RowText title={<span id={heading} role="heading" aria-level={2}>{app}</span>} sub={`Connected by ${by} · ${when(root.created_at)}`} />
        {canAdd && <Button variant="ghost" icon={I.plus} onClick={() => shell.connectAgent({ app: root.app, addTo: root.id })}>Add an agent</Button>}
      </div>
      <Card>
        {agents.map((a) => <AgentRow key={a.id} agent={a} connection={a.id === root.id && !a.connectionId ? agents.slice(1) : null} />)}
      </Card>
    </section>
  );
}

/** `connection` is set on the agent that holds an app's sign-in: the agents added under it, which go with it. */
function AgentRow({ agent, connection }: { agent: Agent; connection: Agent[] | null }) {
  const { ws, info, me, actors } = useWs();
  const [settingWake, setSettingWake] = useState(false);
  // An agent is its person's to name and to start; an admin can remove anyone's.
  const own = agent.approvedById === me.user.id;
  const canRemove = own || isAdmin(info.you.role);
  const owner = info.actors.find((a) => a.kind === 'user' && a.id === actors.get(agent.actorId)?.ownerId) ?? null;
  const app = agent.app !== 'other' && APP_NAMES[agent.app] ? APP_NAMES[agent.app] : 'its app';
  const { run } = useWsAction();
  const [confirm, confirmDialog] = useConfirm();
  // Renamed in place from the menu: the field shows only while renaming.
  const name = useInlineEdit<HTMLInputElement>({
    value: agent.display_name,
    onSave: (next) => api.patch(wsPath(ws, `/agents/${agent.id}`), { name: next }),
    selectOnFocus: true,
    ok: (next) => `Renamed to ${next}`,
  });
  const runner = useRunnerVersion().data;
  const wake = agent.status === 'active' ? wakeLine(agent, runner) : null;
  const canWake = own && agent.status === 'active' && WAKE_APPS.has(agent.app);
  // Claude and Grok Bot agents get the offer in the row; any agent that can take a link has it in the menu.
  const offerWake = canWake && !agent.wakeup && !agent.runner && !agent.watching && (agent.app === 'claude' || agent.app === 'grokbot');
  const starts = !!agent.wakeup || !!agent.runner;
  const sub = wake ? (
    <span className="s-wake">
      {wake.warn && <span className="s-wake-hand"><HandIcon size={12} /></span>}
      <span>
        {wake.text}
        {wake.session && <> · <LinkButton variant="link" href={wake.session}>Open session<Icon d={I.external} size={10} sw={1.6} /></LinkButton></>}
        {wake.fix && canWake && <> <Button variant="link" onClick={() => setSettingWake(true)}>Fix</Button></>}
        {wake.update && canWake && <> <Button variant="link" onClick={() => setSettingWake(true)}>Update</Button></>}
      </span>
    </span>
  ) : offerWake ? <Button variant="link" onClick={() => setSettingWake(true)}>Start it when it gets work</Button> : undefined;
  const remove = (title: string, action: string, body: ReactNode, ok: string) => {
    void confirm({ title, action, body }).then((yes) => { if (yes) void run(() => api.del(wsPath(ws, `/agents/${agent.id}`)), { ok, settle: true }); });
  };
  return (
    <ListRow density="lg">
      <OwnedAgent agent={{ id: agent.actorId, name: agent.display_name, kind: 'agent', app: agent.app }} owner={owner} size={30} ring="var(--bg-raised)" />
      <RowText className="s-agent-text" warn={wake?.warn} sub={sub}
        title={name.editing ? <TextInput variant="inline" maxLength={80} aria-label={`New name for ${agent.display_name}`} {...name.fieldProps} />
          : agent.runner && agent.status === 'active' ? <span className="s-agent-name">{name.shown}<StatusDot tone={agent.runner.online ? 'done' : 'muted'} label={agent.runner.online ? 'Online' : 'Offline'} /></span>
            : name.shown} />
      {own && agent.status === 'active' && agent.runner && (
        <span className="s-access">
          <Select<AccessLevel> size="sm" label={`What ${agent.display_name} may do on ${agent.runner.machine}`} value={agent.runner.accessLevel} options={ACCESS_OPTIONS}
            onChange={(next) => {
              const label = ACCESS_OPTIONS.find((o) => o.value === next)!.label;
              void run(() => api.patch(wsPath(ws, `/agents/${agent.id}/runner`), { accessLevel: next }), { ok: `${agent.display_name} on ${agent.runner!.machine}: ${label}, from its next session`, settle: true });
            }} />
        </span>
      )}
      {!(agent.runner && agent.status === 'active') && (
        <RowNote warn={agent.status === 'suspended'} className="hide-sm s-agent-state">
          {agent.status === 'suspended' ? 'Paused · reconnect' : agent.last_seen_at ? `Active ${when(agent.last_seen_at)}` : 'Not active yet'}
        </RowNote>
      )}
      <MenuSlot>
        {canRemove && (
          <RowMenu label={`Options for ${agent.display_name}`}>
            {(close) => (
              <>
                {own && <MenuItem label="Rename" onSelect={() => { close(); name.start('all'); }} />}
                <MenuItem label="Show its tasks" to={`/w/${ws}/tasks?assignee=${agent.actorId}`} onSelect={close} />
                {canWake && !starts && <MenuItem label="Start it when it gets work…" onSelect={() => { close(); setSettingWake(true); }} />}
                {canWake && agent.runner && (
                  <>
                    <MenuItem label="Move to another machine…" onSelect={() => { close(); setSettingWake(true); }} />
                    <MenuItem label={`Stop starting it on ${agent.runner.machine}`} onSelect={() => {
                      close();
                      void run(() => api.del(wsPath(ws, `/agents/${agent.id}/runner`)), { ok: `${agent.display_name} no longer starts on ${agent.runner!.machine}`, settle: true });
                    }} />
                    {agent.runner.harnessView && (
                      // The runner's command can decide it instead: then this shows what it decided, and can't change it.
                      <MenuItem label="Show in its native harness" checked={agent.runner.showInHarness} disabled={agent.runner.harnessByCommand !== null}
                        title={agent.runner.harnessByCommand !== null ? 'Set by the command that runs it' : undefined}
                        onSelect={() => {
                          close();
                          const show = !agent.runner!.showInHarness;
                          void run(() => api.patch(wsPath(ws, `/agents/${agent.id}/runner`), { showInHarness: show }), {
                            ok: show ? `${agent.display_name}’s sessions show in its native harness, from the next one` : `${agent.display_name}’s sessions stay out of its native harness, from the next one`, settle: true,
                          });
                        }} />
                    )}
                  </>
                )}
                {canWake && agent.wakeup && (
                  <>
                    <MenuItem label={MACHINE_APPS.has(agent.app) ? 'Change where it starts…' : 'Change wake-up link…'} onSelect={() => { close(); setSettingWake(true); }} />
                    <MenuItem label="Turn off wake-ups" onSelect={() => {
                      close();
                      void run(() => api.del(wsPath(ws, `/agents/${agent.id}/wakeup`)), { ok: `${agent.display_name} no longer starts on its own`, settle: true });
                    }} />
                  </>
                )}
                <MenuSep />
                {connection ? (
                  <MenuItem danger label={app === 'its app' ? 'Disconnect…' : `Disconnect ${app}…`} onSelect={() => {
                    close();
                    const all = [agent, ...connection].map((a) => a.display_name);
                    remove(`Disconnect ${app === 'its app' ? agent.display_name : app}?`, 'Disconnect',
                      <>{joinNames(all)} {all.length > 1 ? 'lose' : 'loses'} access to {info.name} right away and can no longer be assigned tasks. Their tasks and history stay. To bring {all.length > 1 ? 'them' : 'it'} back, connect {app} again.</>,
                      `Disconnected ${app === 'its app' ? agent.display_name : app}`);
                  }} />
                ) : (
                  <MenuItem danger label="Remove…" onSelect={() => {
                    close();
                    remove(`Remove ${agent.display_name}?`, 'Remove',
                      <>It can no longer work in {info.name} or be assigned tasks. Its tasks and history stay. The other agents on {app} keep working.</>,
                      `Removed ${agent.display_name}`);
                  }} />
                )}
              </>
            )}
          </RowMenu>
        )}
      </MenuSlot>
      {confirmDialog}
      {settingWake && <WakeupDialog agent={agent} onClose={() => setSettingWake(false)} />}
    </ListRow>
  );
}
