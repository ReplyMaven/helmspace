import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, type Agent } from '../api';
import { toast } from '../toast';
import { canOpen, keys, useCounts, useProjects, useWs } from '../data';
import { canConnectAgents } from '../lib';
import { HandIcon, I, Icon } from './icons';
import { CommandPalette } from './CommandPalette';
import { NewTaskDialog, type TaskDefaults } from './NewTask';
import { NewProjectDialog, ProjectSettingsDialog } from './ProjectDialog';
import { ConnectAgentDialog, type ConnectTarget } from './ConnectAgent';
import { AppTile } from './Avatar';
import { ProjectIcon, ProjectMark } from './ProjectIcon';
import { isClosed, OnHoldMark } from './ProjectStatus';
import { Button, Count, Crumbs, IconButton, Kbd, MenuHeading, MenuItem, MenuList, MenuSep, NavGroup, NavItem, Popover, PrivateMark, shortcutHint, usePopover } from '../ui';
import { ShortcutsHelp } from './ShortcutsHelp';
import { CreateWorkspaceDialog, WorkspaceMark } from './Workspace';
import { useHotkeys } from '../shortcuts';
import { REPO } from '../pages/landing/site';

interface ShellActions {
  newTask: (defaults?: TaskDefaults) => void;
  search: () => void;
  /** Core flows open over the current page, never by sending you to Settings. */
  newProject: () => void;
  /** A project's settings: its look, name, brief and who can see it. */
  projectSettings: (projectId: string) => void;
  /** Connect an agent; with a target, open on that app or straight into adding an agent to a connection. */
  connectAgent: (target?: ConnectTarget) => void;
  openNav: () => void;
  shortcuts: () => void;
  /** Start a workspace of your own. */
  createWorkspace: () => void;
  /** What C creates on the current page; see useNewTaskHere. */
  setHere: (defaults: TaskDefaults) => void;
  /** What C does instead on a page with its own quick add (the Inbox); see useQuickAddHere. */
  setQuickAdd: (focus: (() => void) | null) => void;
}
const ShellCtx = createContext<ShellActions>({ newTask: () => {}, search: () => {}, newProject: () => {}, projectSettings: () => {}, connectAgent: () => {}, openNav: () => {}, shortcuts: () => {}, createWorkspace: () => {}, setHere: () => {}, setQuickAdd: () => {} });
export const useShell = () => useContext(ShellCtx);

/** What C creates on this page: a sub-task of the open task, a task in the open project. Elsewhere, a plain task. */
export function useNewTaskHere(defaults: TaskDefaults | null) {
  const { setHere } = useShell();
  const key = JSON.stringify(defaults ?? {});
  useEffect(() => {
    setHere(JSON.parse(key) as TaskDefaults);
    return () => setHere({});
  }, [key, setHere]);
}

/** On a page with its own quick-add box, C goes to it rather than opening the New task dialog. */
export function useQuickAddHere(focus: () => void) {
  const { setQuickAdd } = useShell();
  const ref = useRef(focus);
  ref.current = focus;
  useEffect(() => {
    setQuickAdd(() => ref.current());
    return () => setQuickAdd(null);
  }, [setQuickAdd]);
}

type Active = 'inbox' | 'attention' | 'tasks' | 'scheduled' | 'projects' | 'project' | 'settings' | 'task';

/** The workspace frame: sidebar, global shortcuts (C new task, ⌘K search, ⌘, settings, ? all shortcuts) and the dialogs that open over any page. */
export function Shell({ active, children, sidebar = true }: { active: Active; children: ReactNode; sidebar?: boolean }) {
  const navigate = useNavigate();
  const { ws } = useWs();
  const [newTask, setNewTask] = useState<TaskDefaults | null>(null);
  const [palette, setPalette] = useState(false);
  const [dialog, setDialog] = useState<null | 'project' | 'agent' | 'shortcuts' | 'workspace'>(null);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [connectTarget, setConnectTarget] = useState<ConnectTarget>({});
  const [nav, setNav] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const here = useRef<TaskDefaults>({});
  const quickAdd = useRef<(() => void) | null>(null);
  const { pathname } = useLocation();
  useEffect(() => setNav(false), [pathname]);
  // Escape and the scrim hand focus back to the menu button; following a link leaves it on the new page.
  // The button can take focus only once the page is no longer inert, so that waits for the render.
  const restoreFocus = useRef(false);
  const dismissNav = useCallback(() => {
    restoreFocus.current = true;
    setNav(false);
  }, []);
  useEffect(() => {
    if (nav || !restoreFocus.current) return;
    restoreFocus.current = false;
    opener.current?.focus({ preventScroll: true });
  }, [nav]);

  // Anything that opens over the page closes the slide-in sidebar first.
  const actions = useMemo<ShellActions>(() => ({
    newTask: (d = {}) => { setNav(false); setNewTask(d); },
    search: () => { setNav(false); setPalette(true); },
    newProject: () => { setNav(false); setDialog('project'); },
    projectSettings: (id) => { setNav(false); setSettingsFor(id); },
    connectAgent: (target = {}) => { setNav(false); setConnectTarget(target); setDialog('agent'); },
    openNav: () => { opener.current = document.activeElement as HTMLElement | null; setNav(true); },
    shortcuts: () => { setNav(false); setDialog('shortcuts'); },
    createWorkspace: () => { setNav(false); setDialog('workspace'); },
    setHere: (d) => { here.current = d; },
    setQuickAdd: (focus) => { quickAdd.current = focus; },
  }), []);
  const closePalette = useCallback(() => setPalette(false), []);
  const closeDialog = useCallback(() => setDialog(null), []);
  // Right after an agent connects, go straight to giving it its first task.
  const onConnected = useCallback((agent: Agent) => { setDialog(null); setNewTask({ assigneeIds: [agent.actorId] }); }, []);

  // C and ? are page keys: quiet while you type or a dialog is open. The ⌘ chords work anywhere, and ⌘K closes the
  // palette it opened.
  useHotkeys({
    c: () => {
      if (quickAdd.current) quickAdd.current();
      else setNewTask(here.current);
    },
    '?': () => setDialog('shortcuts'),
  });
  useHotkeys({
    'mod+k': () => setPalette((p) => !p),
    'mod+,': () => { void navigate(`/w/${ws}/settings/agents`); },
  }, { anywhere: true });

  const slid = sidebar && nav;
  return (
    <ShellCtx.Provider value={actions}>
      <div className={nav ? 'app nav-open' : 'app'}>
        {sidebar && <Sidebar active={active} slid={slid} onDismiss={dismissNav} />}
        {slid && <div className="sb-scrim" aria-hidden="true" onClick={dismissNav} />}
        <div className="shell-page" inert={slid || undefined}>{children}</div>
      </div>
      <NewTaskDialog open={newTask !== null} defaults={newTask ?? {}} onClose={() => setNewTask(null)} />
      {palette && <CommandPalette onClose={closePalette} />}
      {dialog === 'project' && <NewProjectDialog onClose={closeDialog} />}
      {settingsFor && <ProjectSettingsDialog projectId={settingsFor} onClose={() => setSettingsFor(null)} />}
      {dialog === 'agent' && <ConnectAgentDialog onClose={closeDialog} onConnected={onConnected} target={connectTarget} />}
      {dialog === 'shortcuts' && <ShortcutsHelp onClose={closeDialog} />}
      {dialog === 'workspace' && <CreateWorkspaceDialog onClose={closeDialog} />}
    </ShellCtx.Provider>
  );
}

const NAV: { key: Active; label: string; to: string; icon: ReactNode; unit: string }[] = [
  { key: 'inbox', label: 'Inbox', to: 'inbox', icon: <Icon d={I.inbox} />, unit: 'unread' },
  { key: 'attention', label: 'Needs attention', to: 'attention', icon: <HandIcon size={16} sw={2.1} color="currentColor" />, unit: 'tasks' },
  { key: 'tasks', label: 'All tasks', to: 'tasks', icon: <Icon d={I.list} />, unit: 'tasks' },
  { key: 'scheduled', label: 'Scheduled', to: 'scheduled', icon: <Icon d={I.clock} />, unit: 'schedules' },
];

function Sidebar({ active, slid, onDismiss }: { active: Active; slid: boolean; onDismiss: () => void }) {
  const { ws, info } = useWs();
  const ref = useRef<HTMLElement>(null);
  // The slid-in drawer takes focus, and Escape closes it (unless a menu or dialog over it takes the key).
  useEffect(() => {
    if (slid) ref.current?.querySelector<HTMLElement>('.nav-item[aria-current="page"], .nav-item')?.focus({ preventScroll: true });
  }, [slid]);
  useHotkeys({ escape: () => (slid ? onDismiss() : false) });
  const counts = useCounts(ws).data;
  const projects = useProjects(ws);
  // Completed and canceled projects leave the sidebar; the Projects page still has them.
  const open = (projects.data ?? []).filter((p) => !p.archived_at && canOpen(p) && !isClosed(p.status));
  const { projectId } = useParams();
  const shell = useShell();
  const count: Partial<Record<Active, number | undefined>> = {
    inbox: counts?.inboxUnread, attention: counts?.needsAttention, tasks: counts?.openTasks, scheduled: counts?.schedules,
  };
  return (
    <nav ref={ref} aria-label="Workspace" className="sidebar sb reveal-host">
      <div className="sb-top">
        <WorkspaceMenu name={info.name} />
        <IconButton className="sb-icon" label={`Search (${shortcutHint('search')})`} title={`Search  ${shortcutHint('search')}`} icon={I.search} iconSize={16} sw={1.4} onClick={shell.search} />
        <IconButton className="sb-icon" label={`New task (${shortcutHint('newTask')})`} title={`New task  ${shortcutHint('newTask')}`} icon={I.compose} iconSize={16} sw={1.4} onClick={() => shell.newTask()} />
      </div>

      <NavGroup>
        {NAV.map((n) => (
          <NavItem key={n.key} to={`/w/${ws}/${n.to}`} icon={n.icon} label={n.label} active={active === n.key}
            count={count[n.key]} countLabel={(c) => `${c} ${n.unit}`} />
        ))}
      </NavGroup>

      {projects.data && (
        <NavGroup
          heading={(
            <Link to={`/w/${ws}/projects`} className={`sb-heading-link${active === 'projects' ? ' active' : ''}`} aria-current={active === 'projects' ? 'page' : undefined}>
              Projects<Icon d={I.chevRight} size={10} sw={1.6} />
            </Link>
          )}
          action={<IconButton size="sm" reveal label="New project" icon={I.plus} iconSize={12} sw={1.6} onClick={shell.newProject} />}>
          {open.map((p) => (
            <NavItem key={p.id} to={`/w/${ws}/projects/${p.id}`} className="sb-project" active={active === 'project' && projectId === p.id} title={p.name}
              count={counts?.projects[p.id]} countLabel={(c) => `${c} open tasks`}
              icon={<span className="sb-pico"><ProjectMark project={p} size={15} /></span>}
              label={<><span className="ellipsis">{p.name}</span>{p.private && <PrivateMark />}</>}
              action={<IconButton size="sm" label={`Settings for ${p.name}`} icon={I.gear} iconSize={14} sw={1.3} onClick={() => shell.projectSettings(p.id)} />}>
              {p.status === 'on_hold' && <OnHoldMark />}
            </NavItem>
          ))}
          {open.length === 0 && (
            <button type="button" className="nav-item sb-add" onClick={shell.newProject}>
              <span className="sb-pico"><ProjectIcon icon={null} color="var(--text-5)" size={15} /></span>
              <span className="nav-label">New project</span>
            </button>
          )}
        </NavGroup>
      )}

      {canConnectAgents(info) && (
        <button type="button" className="nav-item sb-connect" onClick={() => shell.connectAgent()}>
          <span className="sb-logos" aria-hidden="true">{['claude', 'grokbot', 'dots'].map((a) => <AppTile key={a} app={a} size={18} />)}</span>
          <span className="nav-label">Connect an agent</span>
          <Icon d={I.plus} size={14} sw={1.6} color="var(--text-4)" />
        </button>
      )}
    </nav>
  );
}

function WorkspaceMenu({ name }: { name: string }) {
  const { me, ws, info } = useWs();
  const requests = useCounts(ws).data?.accessRequests ?? 0;
  const pop = usePopover();
  const shell = useShell();
  const signOut = useSignOut();
  return (
    <>
      <button ref={pop.anchor} type="button" className="sb-ws" aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle} title={name}>
        <WorkspaceMark ws={info} />
        <span className="sb-ws-name">{name}</span>
        {requests > 0 && <span className="sb-ws-dot" title="People asking to join"><span className="sr">{requests} people asking to join</span></span>}
        <Icon d={I.chevDown} size={12} sw={1.5} color="var(--text-4)" />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Workspace" width={260} className="ws-menu">
        <MenuList>
          <MenuHeading>{me.user.email}</MenuHeading>
          {me.workspaces.map((w) => (
            <MenuItem key={w.id} to={`/w/${w.slug}/tasks`} role="menuitemradio" checked={w.slug === ws} onSelect={pop.close}
              icon={<WorkspaceMark ws={w.slug === ws ? info : w} size={18} />} label={<span className="ellipsis">{w.name}</span>} />
          ))}
          <MenuItem icon={<span className="ws-mark add"><Icon d={I.plus} size={11} sw={1.6} /></span>} label="New workspace"
            onSelect={() => { pop.close(); shell.createWorkspace(); }} />
          <MenuSep />
          <MenuItem to={`/w/${ws}/settings/${requests ? 'members' : 'agents'}`} label="Settings" onSelect={pop.close}
            hint={requests > 0 ? <Count n={`${requests} asking to join`} tone="attn" /> : undefined} kbd={requests > 0 ? undefined : 'settings'} />
          <MenuItem to={`/w/${ws}/settings/profile`} label="Your profile" onSelect={pop.close} />
          <MenuItem label="Keyboard shortcuts" kbd="help" onSelect={() => { pop.close(); shell.shortcuts(); }} />
          {/* Helmspace is AGPL: whoever runs it offers its source to the people using it. */}
          <MenuItem href={REPO} label="Source code" hint={<Icon d={I.external} size={12} sw={1.5} />} onSelect={pop.close} />
          <MenuSep />
          <MenuItem label="Sign out" onSelect={() => void signOut()} />
        </MenuList>
      </Popover>
    </>
  );
}

/** Workspace / title, then the page's views (a project's tabs), then its own controls on the right. */
export function PageHeader({ title, icon, afterTitle, tabs, children }: {
  title: ReactNode; icon?: ReactNode; afterTitle?: ReactNode; tabs?: ReactNode; children?: ReactNode;
}) {
  const { info } = useWs();
  const shell = useShell();
  return (
    <header className="topbar">
      <IconButton className="show-sm" label="Open menu" title={false} icon={I.menu} iconSize={16} onClick={shell.openNav} />
      <div className="topbar-title">
        <Crumbs heading="h1" items={[{ label: info.name, hideSm: true }, { label: title, icon }]} />
        {afterTitle}
      </div>
      {tabs}
      <span className="spacer" />
      {children}
    </header>
  );
}

/**
 * Search and New task; on a phone both are icons, New task wearing the sidebar's compose icon. A narrow desktop bar
 * switches to the same icons (shell.css, the top bar's container steps). `shortcut={false}` on a page where C goes to
 * its own quick add instead (the Inbox), so the button does not claim the key.
 */
export function HeaderActions({ projectId, shortcut = true }: { projectId?: string; shortcut?: boolean }) {
  const shell = useShell();
  const newTask = () => shell.newTask(projectId ? { projectId } : {});
  return (
    <>
      <button type="button" className="hdr-search hide-sm" onClick={shell.search} aria-label={`Search or run a command (${shortcutHint('search')})`}>
        <Icon d={I.search} size={14} />
        <span>Search or run a command</span>
        <Kbd shortcut="search" />
      </button>
      <IconButton className="show-sm hdr-search-icon" label="Search" title={false} icon={I.search} iconSize={16} onClick={shell.search} />
      <Button variant="primary" icon={I.plus} className="hide-sm hdr-new" kbd={shortcut ? 'newTask' : undefined} aria-keyshortcuts={shortcut ? 'C' : undefined} onClick={newTask}>
        New task
      </Button>
      <IconButton className="show-sm hdr-new-icon" label="New task" title={false} icon={I.compose} iconSize={16} onClick={newTask} />
    </>
  );
}

/** Signs out of this browser (or every session), drops all cached data and goes to sign-in. */
export function useSignOut() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return async (everywhere = false) => {
    try {
      await api.post(everywhere ? '/api/auth/signout-everywhere' : '/api/auth/signout');
    } catch (e) {
      // A 401 means the session was already gone, which is what signing out wants.
      if (!(e instanceof ApiError && e.status === 401)) return toast('Could not sign out. Try again.');
    }
    qc.clear();
    void qc.invalidateQueries({ queryKey: keys.me });
    navigate('/login', { replace: true });
  };
}
