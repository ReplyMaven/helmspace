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
import { NewProjectDialog } from './NewProject';
import { ConnectAgentDialog, type ConnectTarget } from './ConnectAgent';
import { MenuList } from './pickers';
import { AppTile } from './Avatar';
import { ProjectIcon, ProjectMark } from './ProjectIcon';
import { isClosed, OnHoldMark } from './ProjectStatus';
import { Popover, usePopover } from '../ui/Popover';
import { ShortcutsHelp } from './ShortcutsHelp';
import { CreateWorkspaceDialog, WorkspaceMark } from './Workspace';
import { isTyping, keyName, overlayOpen } from '../shortcuts';
import { REPO } from '../pages/landing/site';

interface ShellActions {
  newTask: (defaults?: TaskDefaults) => void;
  search: () => void;
  /** Core flows open over the current page, never by sending you to Settings. */
  newProject: () => void;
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
const ShellCtx = createContext<ShellActions>({ newTask: () => {}, search: () => {}, newProject: () => {}, connectAgent: () => {}, openNav: () => {}, shortcuts: () => {}, createWorkspace: () => {}, setHere: () => {}, setQuickAdd: () => {} });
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const name = keyName(e);
      const free = !isTyping(e.target) && !overlayOpen();
      if (name === 'mod+k') {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (name === 'mod+,') {
        e.preventDefault();
        navigate(`/w/${ws}/settings/agents`);
      } else if (free && !e.repeat && name === 'c') {
        e.preventDefault();
        if (quickAdd.current) quickAdd.current();
        else setNewTask(here.current);
      } else if (free && name === '?') {
        e.preventDefault();
        setDialog('shortcuts');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [navigate, ws]);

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
      {dialog === 'agent' && <ConnectAgentDialog onClose={closeDialog} onConnected={onConnected} target={connectTarget} />}
      {dialog === 'shortcuts' && <ShortcutsHelp onClose={closeDialog} />}
      {dialog === 'workspace' && <CreateWorkspaceDialog onClose={closeDialog} />}
    </ShellCtx.Provider>
  );
}

const NAV: { key: Active; label: string; to: string; icon: ReactNode }[] = [
  { key: 'inbox', label: 'Inbox', to: 'inbox', icon: <Icon d={I.inbox} /> },
  { key: 'attention', label: 'Needs attention', to: 'attention', icon: <HandIcon size={16} sw={2.1} color="currentColor" /> },
  { key: 'tasks', label: 'All tasks', to: 'tasks', icon: <Icon d={I.list} /> },
  { key: 'scheduled', label: 'Scheduled', to: 'scheduled', icon: <Icon d={I.clock} /> },
];

function Sidebar({ active, slid, onDismiss }: { active: Active; slid: boolean; onDismiss: () => void }) {
  const { ws, info } = useWs();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!slid) return;
    ref.current?.querySelector<HTMLElement>('.nav-item[aria-current="page"], .nav-item')?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('[data-popover], [data-modal]')) onDismiss(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [slid, onDismiss]);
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
    <nav ref={ref} aria-label="Workspace" className="sidebar sb">
      <div className="sb-top">
        <WorkspaceMenu name={info.name} />
        <button type="button" className="sb-icon" aria-label="Search (⌘K)" title="Search  ⌘K" onClick={shell.search}><Icon d={I.search} /></button>
        <button type="button" className="sb-icon" aria-label="New task (C)" title="New task  C" onClick={() => shell.newTask()}><Icon d={I.compose} /></button>
      </div>

      <div className="sb-group">
        {NAV.map((n) => {
          const on = active === n.key;
          const c = count[n.key];
          return (
            <Link key={n.key} to={`/w/${ws}/${n.to}`} className={`nav-item${on ? ' active' : ''}`} aria-current={on ? 'page' : undefined}>
              {n.icon}
              <span className="nav-label">{n.label}</span>
              {!!c && <span className="nav-count">{c}<span className="sr">{n.key === 'inbox' ? ' unread' : n.key === 'scheduled' ? ' schedules' : ' tasks'}</span></span>}
            </Link>
          );
        })}
      </div>

      {projects.data && (
        <div className="sb-group">
          <div className="nav-heading sb-heading-row">
            <Link to={`/w/${ws}/projects`} className={`sb-heading-link${active === 'projects' ? ' active' : ''}`} aria-current={active === 'projects' ? 'page' : undefined}>
              Projects<Icon d={I.chevRight} size={10} sw={1.6} />
            </Link>
            <button type="button" className="sb-heading-add" aria-label="New project" title="New project" onClick={shell.newProject}><Icon d={I.plus} size={12} sw={1.6} /></button>
          </div>
          {open.map((p) => {
            const on = active === 'project' && projectId === p.id;
            const c = counts?.projects[p.id];
            return (
              <Link key={p.id} to={`/w/${ws}/projects/${p.id}`} className={`nav-item sb-project${on ? ' active' : ''}`} aria-current={on ? 'page' : undefined}>
                <span className="sb-pico"><ProjectMark project={p} size={15} /></span>
                <span className="nav-label sb-name" title={p.name}><span className="ellipsis">{p.name}</span>{p.private && <span className="sb-lock"><Icon d={I.lock} size={11} sw={1.5} /><span className="sr"> (private)</span></span>}</span>
                {p.status === 'on_hold' && <OnHoldMark />}
                {!!c && <span className="nav-count">{c}<span className="sr"> open tasks</span></span>}
              </Link>
            );
          })}
          {open.length === 0 && (
            <button type="button" className="nav-item sb-add" onClick={shell.newProject}>
              <span className="sb-pico"><ProjectIcon icon={null} color="var(--text-5)" size={15} /></span>
              <span className="nav-label">New project</span>
            </button>
          )}
        </div>
      )}

      {canConnectAgents(info) && (
        <button type="button" className="nav-item sb-connect" style={{ marginTop: 'auto' }} onClick={() => shell.connectAgent()}>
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
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Workspace" width={260}>
        <MenuList>
          <span className="menu-heading ellipsis">{me.user.email}</span>
          {me.workspaces.map((w) => (
            <Link key={w.id} to={`/w/${w.slug}/tasks`} className="menu-item" role="menuitemradio" aria-checked={w.slug === ws} onClick={pop.close}>
              <WorkspaceMark ws={w.slug === ws ? info : w} size={18} />
              <span className="ellipsis grow">{w.name}</span>
              {w.slug === ws && <Icon d={I.check} size={14} sw={1.6} color="var(--text-3)" />}
            </Link>
          ))}
          <button type="button" className="menu-item" role="menuitem" onClick={() => { pop.close(); shell.createWorkspace(); }}>
            <span className="ws-mark add" aria-hidden="true" style={{ width: 18, height: 18 }}><Icon d={I.plus} size={11} sw={1.6} /></span>
            <span className="grow">New workspace</span>
          </button>
          <span className="menu-sep" />
          <Link to={`/w/${ws}/settings/${requests ? 'members' : 'agents'}`} className="menu-item" role="menuitem" onClick={pop.close}>
            <span className="grow">Settings</span>
            {requests > 0 ? <span className="nav-count attn" title="People asking to join">{requests} asking to join</span> : <kbd>⌘,</kbd>}
          </Link>
          <Link to={`/w/${ws}/settings/profile`} className="menu-item" role="menuitem" onClick={pop.close}>
            <span className="grow">Your profile</span>
          </Link>
          <button type="button" className="menu-item" role="menuitem" onClick={() => { pop.close(); shell.shortcuts(); }}>
            <span className="grow">Keyboard shortcuts</span>
            <kbd>?</kbd>
          </button>
          {/* Helmspace is AGPL: whoever runs it offers its source to the people using it. */}
          <a href={REPO} target="_blank" rel="noreferrer" className="menu-item" role="menuitem" onClick={pop.close}>
            <span className="grow">Source code</span>
            <Icon d={I.external} size={12} sw={1.5} color="var(--text-4)" />
          </a>
          <span className="menu-sep" />
          <button type="button" className="menu-item" role="menuitem" onClick={() => void signOut()}>
            <span className="grow">Sign out</span>
          </button>
        </MenuList>
      </Popover>
    </>
  );
}

/** Workspace › title, then the page's own controls on the right. */
export function PageHeader({ title, icon, afterTitle, children }: { title: ReactNode; icon?: ReactNode; afterTitle?: ReactNode; children?: ReactNode }) {
  const { info } = useWs();
  const shell = useShell();
  return (
    <header className="topbar">
      <button type="button" className="icon-btn show-sm hdr-menu" aria-label="Open menu" onClick={shell.openNav}>
        <Icon d={I.menu} size={16} sw={1.5} />
      </button>
      <div className="crumbs">
        <span className="hide-sm" style={{ whiteSpace: 'nowrap' }}>{info.name}</span>
        <span className="hide-sm crumb-sep"><Icon d={I.chevRight} size={12} sw={1.5} color="var(--text-6)" /></span>
        {icon}
        <h1>{title}</h1>
        {afterTitle}
      </div>
      <span className="spacer" />
      {children}
    </header>
  );
}

/**
 * Search and New task; on a phone both are icons, New task wearing the sidebar's compose icon. A narrow desktop bar
 * switches to the same icons (styles.css, the top bar's container steps). `shortcut={false}` on a page where C goes to
 * its own quick add instead (the Inbox), so the button does not claim the key.
 */
export function HeaderActions({ projectId, shortcut = true }: { projectId?: string; shortcut?: boolean }) {
  const shell = useShell();
  return (
    <>
      <button type="button" className="hdr-search hide-sm" onClick={shell.search} aria-label="Search or run a command (⌘K)">
        <Icon d={I.search} size={14} />
        <span>Search or run a command</span>
        <kbd>⌘K</kbd>
      </button>
      <button type="button" className="icon-btn show-sm hdr-search-icon" onClick={shell.search} aria-label="Search">
        <Icon d={I.search} size={16} />
      </button>
      <button type="button" className="btn btn-primary hide-sm hdr-new" onClick={() => shell.newTask(projectId ? { projectId } : {})} aria-keyshortcuts={shortcut ? 'C' : undefined}>
        <Icon d={I.plus} size={14} sw={1.6} />New task{shortcut && <kbd aria-hidden="true">C</kbd>}
      </button>
      <button type="button" className="icon-btn show-sm hdr-new-icon" onClick={() => shell.newTask(projectId ? { projectId } : {})} aria-label="New task">
        <Icon d={I.compose} size={16} />
      </button>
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
