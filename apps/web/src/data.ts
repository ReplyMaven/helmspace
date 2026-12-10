import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient, type UseMutationOptions } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo } from 'react';
import {
  api, wsPath, type ActivityItem, type ActorRef, type Agent, type Counts, type InboxEntry, type Invite, type Label, type Me, type Member,
  type GithubSettings, type Project, type ProjectDetail, type Schedule, type TaskDetail, type TaskSummary, type WorkspaceInfo, type AccessRequest } from './api';

/** Every query of a workspace lives under ['w', slug], so a realtime nudge can refresh all of them. */
export const keys = {
  me: ['me'] as const,
  setup: ['setup'] as const,
  ws: (ws: string) => ['w', ws] as const,
  info: (ws: string) => ['w', ws, 'info'] as const,
  actors: (ws: string) => ['w', ws, 'actors'] as const,
  counts: (ws: string) => ['w', ws, 'counts'] as const,
  tasks: (ws: string, filter: Record<string, string>) => ['w', ws, 'tasks', filter] as const,
  task: (ws: string, ref: string) => ['w', ws, 'task', ref] as const,
  activity: (ws: string, ref: string) => ['w', ws, 'activity', ref] as const,
  inbox: (ws: string) => ['w', ws, 'inbox'] as const,
  projects: (ws: string) => ['w', ws, 'projects'] as const,
  project: (ws: string, id: string) => ['w', ws, 'project', id] as const,
  labels: (ws: string) => ['w', ws, 'labels'] as const,
  labelsAll: (ws: string) => ['w', ws, 'labels', 'all'] as const,
  schedules: (ws: string) => ['w', ws, 'schedules'] as const,
  agents: (ws: string) => ['w', ws, 'agents'] as const,
  members: (ws: string) => ['w', ws, 'members'] as const,
  invites: (ws: string) => ['w', ws, 'invites'] as const,
  accessRequests: (ws: string) => ['w', ws, 'access-requests'] as const,
  search: (ws: string, q: string) => ['w', ws, 'search', q] as const,
  github: (ws: string) => ['w', ws, 'github'] as const,
};

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: () => api.get<Me>('/api/me'), retry: false, staleTime: 60_000 });
/** What this server shows a signed-out visitor at `/`: the product page (helmspace.sh) or sign-in. */
export const useSite = () => useQuery({ queryKey: ['site'], queryFn: () => api.get<{ landing: boolean; publicUrl: string }>('/api/site'), staleTime: Infinity, retry: false });
/**
 * The runner version this server hands out: packages/runner/pack.mjs writes it next to the runner, at /runner.json.
 * Null when it cannot tell (a server built without the runner).
 */
export const useRunnerVersion = () => useQuery({
  queryKey: ['runner-version'],
  queryFn: () => fetch('/runner.json', { cache: 'no-cache' }).then((r) => r.json()).then((j: { id?: unknown }) => (typeof j.id === 'string' ? j.id : null)).catch(() => null),
  staleTime: 10 * 60_000,
});

/**
 * Whether a machine's runner is older than the one this server hands out. Every runner since versions has sent one on
 * its first poll, so a machine that has polled and sent none runs one from before.
 */
export const runnerOutdated = (r: { version: string | null; connectedAt: number; lastSeenAt: number | null }, current: string | null | undefined) =>
  !!current && (r.version ? r.version !== current : (r.lastSeenAt ?? 0) > r.connectedAt);

export const useSetup = () => useQuery({ queryKey: keys.setup, queryFn: () => api.get<{ needed: boolean }>('/api/setup'), staleTime: 60_000 });

interface WorkspaceContext {
  ws: string;
  info: WorkspaceInfo;
  me: Me;
  actors: Map<string, ActorRef>;
}
export const WorkspaceCtx = createContext<WorkspaceContext | null>(null);
export function useWs(): WorkspaceContext {
  const ctx = useContext(WorkspaceCtx);
  if (!ctx) throw new Error('useWs outside a workspace');
  return ctx;
}

/** The workspace when there is one (a shared page has none). */
export const useWsMaybe = (): WorkspaceContext | null => useContext(WorkspaceCtx);

/** People who are still members and agents that are active: the only ones you can assign, mention or make owners. */
export const useActiveActors = (ws: string) =>
  useQuery({ queryKey: keys.actors(ws), queryFn: () => api.get<ActorRef[]>(wsPath(ws, '/actors')), staleTime: 30_000 });

export const useInfo = (ws: string) => useQuery({ queryKey: keys.info(ws), queryFn: () => api.get<WorkspaceInfo>(wsPath(ws)), staleTime: 30_000 });
export const useCounts = (ws: string) => useQuery({ queryKey: keys.counts(ws), queryFn: () => api.get<Counts>(wsPath(ws, '/counts')), staleTime: 15_000 });
/** Owners and admins are also sent private projects they are not in, so they can join them from the Projects page. */
export const canOpen = (p: Project) => p.member !== false;
export const useProjects = (ws: string) => useQuery({ queryKey: keys.projects(ws), queryFn: () => api.get<Project[]>(wsPath(ws, '/projects')), staleTime: 60_000 });
/** A project with its brief. Realtime nudges mark it stale when it changes, so a fetch ahead of time holds. */
const projectQuery = (ws: string, id: string) =>
  queryOptions({ queryKey: keys.project(ws, id), queryFn: () => api.get<ProjectDetail>(wsPath(ws, `/projects/${id}`)), staleTime: 30_000 });
export const useProject = (ws: string, id: string, enabled = true) => useQuery({ ...projectQuery(ws, id), enabled });
/** Loads a project's brief before its Overview asks for them. */
export const prefetchProject = (qc: QueryClient, ws: string, id: string) => void qc.prefetchQuery(projectQuery(ws, id));
export const useLabels = (ws: string) => useQuery({ queryKey: keys.labels(ws), queryFn: () => api.get<Label[]>(wsPath(ws, '/labels')), staleTime: 60_000 });
export const useAllLabels = (ws: string) =>
  useQuery({ queryKey: keys.labelsAll(ws), queryFn: () => api.get<(Label & { archived_at: number | null })[]>(wsPath(ws, '/labels?archived=true')) });
export const useAgents = (ws: string, opts: { staleTime?: number; refetchInterval?: number | false | ((q: { state: { data?: Agent[] } }) => number | false) } = {}) =>
  useQuery({ queryKey: keys.agents(ws), queryFn: () => api.get<Agent[]>(wsPath(ws, '/agents')), staleTime: 15_000, ...opts });
export const useMembers = (ws: string) => useQuery({ queryKey: keys.members(ws), queryFn: () => api.get<Member[]>(wsPath(ws, '/members')), staleTime: 30_000 });
export const useInvites = (ws: string, enabled: boolean) =>
  useQuery({ queryKey: keys.invites(ws), queryFn: () => api.get<Invite[]>(wsPath(ws, '/invites')), enabled });
export const useAccessRequests = (ws: string, enabled: boolean) =>
  useQuery({ queryKey: keys.accessRequests(ws), queryFn: () => api.get<AccessRequest[]>(wsPath(ws, '/access-requests')), enabled, staleTime: 15_000 });
export const useSchedules = (ws: string) => useQuery({ queryKey: keys.schedules(ws), queryFn: () => api.get<Schedule[]>(wsPath(ws, '/schedules')) });
export const useGithub = (ws: string) => useQuery({ queryKey: keys.github(ws), queryFn: () => api.get<GithubSettings>(wsPath(ws, '/github')) });
export const useInbox = (ws: string) => useQuery({ queryKey: keys.inbox(ws), queryFn: () => api.get<InboxEntry[]>(wsPath(ws, '/inbox')) });

/** Pages of 90 because D1 allows 100 bound values per query. `more` says whether some were left out. */
export function useTasks(ws: string, filter: Record<string, string>, opts: { maxPages?: number; enabled?: boolean } = {}) {
  const maxPages = opts.maxPages ?? 10;
  return useQuery({
    queryKey: [...keys.tasks(ws, filter), maxPages] as const,
    enabled: opts.enabled ?? true,
    queryFn: async () => {
      const tasks: TaskSummary[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < maxPages; i++) {
        const qs = new URLSearchParams({ ...filter, limit: '90', ...(cursor ? { cursor } : {}) });
        const page: { tasks: TaskSummary[]; nextCursor: string | null } = await api.get(wsPath(ws, `/tasks?${qs}`));
        tasks.push(...page.tasks);
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      return { tasks, more: cursor !== null };
    },
  });
}

const ACTIVITY_PAGE = 90;
export interface ActivityPage { items: ActivityItem[]; olderCursor: number | null }

/** The newest ACTIVITY_PAGE events before `before` (or the newest overall), oldest first. */
export const fetchActivity = (ws: string, ref: string, before?: number) =>
  api.get<ActivityPage>(wsPath(ws, `/tasks/${encodeURIComponent(ref)}/activity?limit=${ACTIVITY_PAGE}${before === undefined ? '' : `&before=${before}`}`));

/**
 * A task page's two requests. Realtime nudges mark them stale whenever the task changes, so a few seconds of
 * freshness only spares the second request when the page opens on data a hover already fetched.
 */
const taskQuery = (ws: string, ref: string) =>
  queryOptions({ queryKey: keys.task(ws, ref), queryFn: () => api.get<TaskDetail>(wsPath(ws, `/tasks/${encodeURIComponent(ref)}`)), staleTime: 10_000 });
const activityQuery = (ws: string, ref: string) => queryOptions({ queryKey: keys.activity(ws, ref), queryFn: () => fetchActivity(ws, ref), staleTime: 10_000 });

export const useTask = (ws: string, ref: string) => useQuery(taskQuery(ws, ref));
export const useActivity = (ws: string, ref: string) => useQuery(activityQuery(ws, ref));

/** Fetches a task and its activity together, before the page asks for them one after the other. */
export function prefetchTask(qc: QueryClient, ws: string, ref: string) {
  void qc.prefetchQuery(taskQuery(ws, ref));
  void qc.prefetchQuery(activityQuery(ws, ref));
}

let restTimer: number | undefined;
/**
 * Handlers for a link to a task: resting the pointer or keyboard focus on it starts loading the task, so it opens with
 * its data. Passing over it (sweeping the mouse, holding ↓) loads nothing.
 */
export const prefetchTaskOnHover = (qc: QueryClient, ws: string, ref: string) => {
  const rest = () => {
    window.clearTimeout(restTimer);
    restTimer = window.setTimeout(() => prefetchTask(qc, ws, ref), 80);
  };
  const leave = () => window.clearTimeout(restTimer);
  return { onMouseEnter: rest, onMouseLeave: leave, onFocus: rest, onBlur: leave };
};

/** Mutation that refreshes the workspace's data afterwards. */
export function useWsMutation<TVars, TResult = unknown>(ws: string, fn: (vars: TVars) => Promise<TResult>, options: Omit<UseMutationOptions<TResult, Error, TVars>, 'mutationFn'> = {}) {
  const qc = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: fn,
    onSuccess: (...args) => {
      void qc.invalidateQueries({ queryKey: keys.ws(ws) });
      return options.onSuccess?.(...args);
    },
  });
}

/** Refetch what is on screen, so a list already shows a change when the toast about it appears. */
export const refreshActive = (qc: QueryClient, ws: string) => qc.refetchQueries({ queryKey: keys.ws(ws), type: 'active' }).catch(() => undefined);

export function useActorMap(info: WorkspaceInfo | undefined) {
  return useMemo(() => new Map((info?.actors ?? []).map((a) => [a.id, a])), [info]);
}

/** The server nudges over a WebSocket whenever something changes, and we refetch. While the socket is down, we poll. */
export function useRealtime(ws: string) {
  const qc = useQueryClient();
  useEffect(() => {
    let socket: WebSocket | null = null;
    let closed = false;
    let retry = 0;
    let ping: number | undefined;
    let reconnect: number | undefined;
    let poll: number | undefined;
    let timer: number | undefined;
    let last = 0;
    const refetch = () => void qc.invalidateQueries({ queryKey: keys.ws(ws), refetchType: 'active' });
    // At most one refresh every 1.5 seconds, however busy the agents are.
    const refresh = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        last = Date.now();
        refetch();
      }, Math.max(150, 1500 - (Date.now() - last)));
    };
    // A change made before the socket was listening sent no nudge here. Data read before it opened is refetched once:
    // what had finished right away, what was still loading once it lands (so the page is not held back). Whatever
    // started after the socket opened is current already. On a reconnect that is everything.
    let watching: (() => void) | undefined;
    const catchUp = () => {
      const openedAt = Date.now();
      const cache = qc.getQueryCache();
      const loading = new Set(cache.findAll({ queryKey: keys.ws(ws), fetchStatus: 'fetching' }).map((q) => q.queryHash));
      void qc.invalidateQueries({ queryKey: keys.ws(ws), refetchType: 'active', predicate: (q) => q.state.fetchStatus !== 'fetching' && q.state.dataUpdatedAt < openedAt });
      watching?.();
      watching = undefined;
      if (!loading.size) return;
      watching = cache.subscribe(({ query }) => {
        if (!loading.has(query.queryHash) || query.state.fetchStatus === 'fetching') return;
        loading.delete(query.queryHash);
        void qc.invalidateQueries({ queryKey: query.queryKey, exact: true, refetchType: 'active' });
        if (!loading.size) { watching?.(); watching = undefined; }
      });
    };
    const connect = () => {
      if (closed) return;
      window.clearTimeout(reconnect);
      const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${wsPath(ws, '/realtime')}`);
      socket = s;
      s.onopen = () => {
        retry = 0;
        window.clearInterval(poll);
        poll = undefined;
        catchUp();
        ping = window.setInterval(() => s.readyState === WebSocket.OPEN && s.send('ping'), 30_000);
      };
      s.onmessage = (e) => {
        if (e.data !== 'pong') refresh();
      };
      s.onclose = (e) => {
        window.clearInterval(ping);
        if (socket === s) socket = null;
        if (closed) return;
        // 4001: the session ended (signed out elsewhere or removed). Re-check who we are.
        if (e.code === 4001) {
          void qc.invalidateQueries({ queryKey: keys.me });
          return;
        }
        // 4008: this account has too many tabs open live and this was the oldest. It stays current by polling, and
        // reconnects when it is looked at again (wake, below), so open tabs never take turns closing each other.
        if (e.code === 4008) {
          poll ??= window.setInterval(refetch, 60_000);
          return;
        }
        poll ??= window.setInterval(refetch, 60_000);
        // After many failures (or with realtime switched off on this server) polling alone carries on.
        if (retry >= 8) return;
        retry += 1;
        reconnect = window.setTimeout(connect, Math.min(30_000, 500 * 2 ** retry));
      };
    };
    // Back online or back on the tab: try again now rather than after the backoff (or never, once it gave up).
    const wake = () => {
      if (socket || document.visibilityState === 'hidden') return;
      retry = 0;
      connect();
    };
    connect();
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      closed = true;
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      window.clearInterval(ping);
      window.clearInterval(poll);
      window.clearTimeout(reconnect);
      window.clearTimeout(timer);
      watching?.();
      socket?.close();
    };
  }, [ws, qc]);
}
