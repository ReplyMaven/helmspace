import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { api, ApiError, type Me } from './api';
import { ToastHost } from './toast';
import { ErrorBoundary } from './components/ErrorBoundary';
import { BrandMark, RunningIcon } from './components/icons';
import { Shell, useSignOut } from './components/Shell';
import { CreateWorkspaceDialog } from './components/Workspace';
import { AuthLayout } from './components/AuthLayout';
import { SiteMeta } from './components/Meta';
import { keys, useActorMap, useInfo, useMe, useRealtime, useSite, WorkspaceCtx } from './data';
import { InboxPage } from './pages/Inbox';
import { Login, Setup } from './pages/Login';
import { ProjectsPage } from './pages/Projects';
import { ScheduledPage } from './pages/Scheduled';
import { SettingsPage } from './pages/settings';
import { TaskPage } from './pages/task';
import { TasksPage } from './pages/Tasks';
import { useDesktopNotifications } from './notifications';
import { taskNav } from './shortcuts';

/** helmspace.sh's product page: its own chunk, fetched only where the server turns it on. */
const Landing = lazy(() => import('./pages/landing/Landing'));
const ContactSales = lazy(() => import('./pages/landing/ContactSales'));
const SharedTaskPage = lazy(() => import('./pages/Shared').then((m) => ({ default: m.SharedTaskPage })));

export function App() {
  return (
    <>
    <SiteMeta />
    <ToastHost />
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/setup" element={<Setup />} />
      <Route path="/contact-sales" element={<SitePage><ContactSales /></SitePage>} />
      {/* A task shared with a public link: no sign-in. */}
      <Route path="/s/:token" element={<Suspense fallback={null}><SharedTaskPage /></Suspense>} />
      <Route path="/s/:token/:ref" element={<Suspense fallback={null}><SharedTaskPage /></Suspense>} />
      <Route path="/w/:ws" element={<Workspace />}>
        <Route index element={<Navigate to="tasks" replace />} />
        <Route path="inbox" element={<Shell active="inbox"><InboxPage /></Shell>} />
        <Route path="attention" element={<Shell active="attention"><TasksPage view="attention" /></Shell>} />
        <Route path="tasks" element={<Shell active="tasks"><TasksPage view="all" /></Shell>} />
        <Route path="projects" element={<Shell active="projects"><ProjectsPage /></Shell>} />
        <Route path="projects/:projectId" element={<Shell active="project"><TasksPage view="project" /></Shell>} />
        <Route path="scheduled" element={<Shell active="scheduled"><ScheduledPage /></Shell>} />
        <Route path="t/:ref" element={<TaskPage />} />
        <Route path="settings" element={<Navigate to="agents" replace />} />
        <Route path="settings/:section" element={<SettingsPage />} />
      </Route>
      <Route path="/" element={<Root />} />
      <Route path="*" element={<OpenApp />} />
    </Routes>
    </>
  );
}

function Loading() {
  return (
    <div className="au center" role="status" aria-live="polite">
      <span className="pulse" style={{ display: 'flex' }}><BrandMark size={28} /></span>
      <span className="sr">Loading Helmspace…</span>
    </div>
  );
}

/** `/`: helmspace.sh's product page, signed in or not. Where the server has no product page, it opens the app. */
function Root() {
  const site = useSite();
  // Asked for alongside, so the app opens without waiting on one after the other (and the site's header knows).
  useMe();
  if (site.isPending) return <Loading />;
  if (site.data?.landing) return <Suspense fallback={<Loading />}><Landing /></Suspense>;
  return <OpenApp />;
}

/** The way into the app (/app, and any address it does not know): your last workspace, or sign in. */
function OpenApp() {
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (isUnauthorized(me.error)) return <Navigate to="/login" replace />;
  if (!me.data) return <Problem message="Helmspace is not reachable right now. Try again in a moment." />;
  const last = lastWorkspace();
  const first = me.data.workspaces.find((w) => w.slug === last) ?? me.data.workspaces[0];
  if (!first) return <NoWorkspace me={me.data} refresh={() => void me.refetch()} checking={me.isFetching} />;
  return <Navigate to={`/w/${first.slug}/tasks`} replace />;
}

/** One of helmspace.sh's own pages: shown only where the server turns the landing page on, signed in or not. */
function SitePage({ children }: { children: ReactNode }) {
  const site = useSite();
  if (site.isPending) return <Loading />;
  if (!site.data?.landing) return <Navigate to="/" replace />;
  return <Suspense fallback={<Loading />}>{children}</Suspense>;
}

const isUnauthorized = (e: unknown) => e instanceof ApiError && e.status === 401;

function Screen({ title, children, actions, wide }: { title: string; children: ReactNode; actions?: ReactNode; wide?: boolean }) {
  return (
    <AuthLayout wide={wide}>
      <div className="au-head">
        <h1 className="au-title">{title}</h1>
        {children}
      </div>
      {actions}
    </AuthLayout>
  );
}

function Problem({ message }: { message: string }) {
  return (
    <Screen title="Helmspace hit a problem" actions={<div className="au-actions"><button type="button" className="btn btn-primary" onClick={() => location.reload()}>Reload</button></div>}>
      <p className="au-body" role="alert">{message}</p>
    </Screen>
  );
}

/** Signed in, not a member anywhere: waiting on a request, declined, or never asked. */
function NoWorkspace({ me, refresh, checking }: { me: Me; refresh: () => void; checking: boolean }) {
  const signOut = useSignOut();
  const pending = me.requests.find((r) => r.status === 'pending');
  // Waiting for an admin: check again now and then, so approval opens the workspace without a reload.
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(refresh, 20_000);
    return () => clearInterval(t);
  }, [pending, refresh]);
  const declined = !pending && me.requests.some((r) => r.status === 'declined');
  const [creating, setCreating] = useState(false);
  const other = <button type="button" className="au-link" onClick={() => void signOut()}>Use another email</button>;
  if (pending) {
    return (
      <Screen wide title={`Waiting to join ${pending.workspaceName}`}
        actions={<div className="au-links"><button type="button" className="au-link" onClick={refresh} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</button>{other}</div>}>
        <p className="au-body au-wait" role="status"><RunningIcon small /><span>Waiting for approval</span></p>
        <YourName me={me} />
      </Screen>
    );
  }
  return (
    <Screen title={declined ? 'Your request was declined' : 'No workspace yet'}
      actions={<>
        <div className="au-actions"><button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>New workspace</button></div>
        <div className="au-links">{other}</div>
        {creating && <CreateWorkspaceDialog onClose={() => setCreating(false)} />}
      </>}>
      <p className="au-body">
        {declined
          ? <>Your request to join was declined. Start a workspace of your own, or ask an admin to invite <b>{me.user.email}</b>.</>
          : <>You’re signed in as <b>{me.user.email}</b>. Start a workspace of your own, or ask an admin to invite this email to theirs.</>}
      </p>
    </Screen>
  );
}

/** People who asked to join through their email domain never typed a name. */
function YourName({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [name, setName] = useState(me.user.name);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const trimmed = name.trim();
  const changed = trimmed !== '' && trimmed !== me.user.name;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!changed) return;
    setState('saving');
    try {
      await api.patch('/api/me', { name: trimmed });
      await qc.invalidateQueries({ queryKey: keys.me });
      setState('saved');
    } catch {
      setState('error');
    }
  };
  return (
    <form className="au-name" onSubmit={(e) => void save(e)}>
      <label className="au-label" htmlFor="au-name">Your name</label>
      <div className="au-name-row">
        <input id="au-name" className="au-input" maxLength={100} autoComplete="name" value={name}
          onChange={(e) => { setName(e.target.value); if (state !== 'saving') setState('idle'); }} />
        <button type="submit" className="btn btn-secondary lg" disabled={!changed || state === 'saving'}>{state === 'saving' ? 'Saving…' : 'Save'}</button>
      </div>
      {state === 'error'
        ? <p className="au-error" role="alert">Could not save your name. Try again.</p>
        : <p className="au-hint" role="status">{state === 'saved' && !changed ? 'Saved' : ''}</p>}
    </form>
  );
}

function Workspace() {
  const { ws = '' } = useParams();
  if (!/^[a-z0-9-]{1,64}$/.test(ws)) return <Navigate to="/app" replace />;
  // Keyed: another workspace starts fresh, so no list, draft or field still shows the last one's.
  return <WorkspaceData key={ws} ws={ws} />;
}

/** The workspace you were last in, so signing in (or opening the app) lands there. */
const LAST_WS = 'helmspace:last-workspace';
function lastWorkspace(): string | null {
  try { return localStorage.getItem(LAST_WS); } catch { return null; }
}

function WorkspaceData({ ws }: { ws: string }) {
  const me = useMe();
  const info = useInfo(ws);
  useEffect(() => {
    if (!info.data) return;
    try { localStorage.setItem(LAST_WS, info.data.slug); } catch { /* private window: land on the first one */ }
  }, [info.data]);
  const actors = useActorMap(info.data);
  useRealtime(ws);
  useDesktopNotifications(ws, me.data, actors);
  // Escape on a task page asks the list it lands on to refocus that task; landing anywhere else drops the request.
  // This runs after the new page's own effects, so a list has already taken it.
  const { key } = useLocation();
  useEffect(() => { taskNav.returnTo = null; }, [key]);
  if (me.isPending || info.isPending) return <Loading />;
  // Only a real 401 means signed out. A failed refetch (a deploy, a blip) keeps the cached data on screen.
  if (isUnauthorized(me.error) || isUnauthorized(info.error)) return <Navigate to="/login" replace />;
  if (!me.data) return <Problem message="Helmspace is not reachable right now. Try again in a moment." />;
  if (!info.data) {
    return (
      <Screen title="Cannot open this workspace" actions={<div className="au-actions"><a href="/app" className="btn btn-primary">Go to your workspace</a></div>}>
        <p className="au-body">{info.error?.message ?? 'It may have been renamed, or you are no longer a member.'}</p>
      </Screen>
    );
  }
  return (
    <WorkspaceCtx.Provider value={{ ws, info: info.data, me: me.data, actors }}>
      <ErrorBoundary fallback={<Problem message="This page hit an error. Reload to try again." />}><Outlet /></ErrorBoundary>
    </WorkspaceCtx.Provider>
  );
}
