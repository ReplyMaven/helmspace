import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, wsPath, type Project, type ProjectStatus } from '../api';
import { Avatar } from '../components/Avatar';
import { Empty, LoadError } from '../components/Empty';
import { Group } from '../components/Group';
import { I, Icon } from '../components/icons';
import { Popover } from '../components/Popover';
import { ProjectAccessMenu } from '../components/ProjectAccess';
import { ProjectIcon, ProjectIconPicker, ProjectMark } from '../components/ProjectIcon';
import { isClosed, isLate, PROJECT_STATUS, PROJECT_STATUS_ORDER, ProgressRing, ProjectStatusIcon } from '../components/ProjectStatus';
import { RowMenu } from '../components/RowMenu';
import { PageHeader, useShell } from '../components/Shell';
import { SkeletonRows } from '../components/Skeleton';
import { canOpen, useProjects, useWs, useWsMutation } from '../data';
import { errorMessage, shortDate } from '../lib';
import { toast } from '../toast';
import { useNamedEdits, useSettle } from './settings/ui';
import { DocTitle } from '../components/Meta';

type GroupKey = ProjectStatus | 'archived';
/** Kept for the session, so coming back to the page keeps the groups as they were. */
let foldedGroups: Partial<Record<GroupKey, boolean>> = { completed: true, canceled: true, archived: true };

/** Every project, grouped by status, with its lead, target date and progress. Archived ones come last. */
export function ProjectsPage() {
  const { ws } = useWs();
  const shell = useShell();
  const projects = useProjects(ws);
  const settle = useSettle();
  const { run } = useNamedEdits('projects', projects.data ?? []);
  const join = useWsMutation(ws, (id: string) => api.post(wsPath(ws, `/projects/${id}/members`), { actorIds: ['me'] }));
  const [collapsed, setFolded] = useState(foldedGroups);
  const setCollapsed = (next: Partial<Record<GroupKey, boolean>>) => { foldedGroups = next; setFolded(next); };

  const groups = useMemo(() => {
    const rows = projects.data ?? [];
    const live = rows.filter((p) => !p.archived_at);
    const byStatus: { key: GroupKey; label: string; icon: ReactNode; rows: Project[] }[] = PROJECT_STATUS_ORDER.map((s) => ({
      key: s, label: PROJECT_STATUS[s].label, icon: <ProjectStatusIcon status={s} />, rows: live.filter((p) => p.status === s),
    }));
    byStatus.push({ key: 'archived', label: 'Archived', icon: <ProjectIcon icon={null} color="var(--text-5)" />, rows: rows.filter((p) => p.archived_at) });
    return byStatus.filter((g) => g.rows.length > 0);
  }, [projects.data]);

  const onJoin = (p: Project) => join.mutateAsync(p.id).then(settle).then(() => toast(`Joined ${p.name}`)).catch((e) => toast(errorMessage(e, 'Could not join')));

  return (
    <main className="main">
      <DocTitle title="Projects" />
      <PageHeader title="Projects">
        <button type="button" className="btn btn-primary hdr-primary" onClick={shell.newProject}>
          <Icon d={I.plus} size={14} sw={1.6} /><span className="hdr-label">New project</span>
        </button>
      </PageHeader>
      {projects.isPending ? (
        <SkeletonRows label="Loading projects" className="list" widths={[46, 58, 38, 52]}
          row={(w, delay) => (
            <div className="pl-row">
              <span className="pl-name"><span className="skel pulse" style={{ width: 16, height: 16, borderRadius: 4, animationDelay: delay }} /><span className="skel pulse" style={{ width: `${w}%`, animationDelay: delay }} /></span>
              <span className="pl-col"><span className="skel pulse" style={{ width: 72, animationDelay: delay }} /></span>
              <span className="pl-progress"><span className="skel pulse" style={{ width: 40, animationDelay: delay }} /></span>
            </div>
          )} />
      ) : projects.error && !projects.data ? (
        <LoadError what="projects" error={projects.error} onRetry={() => void projects.refetch()} />
      ) : groups.length === 0 ? (
        <Empty glyph={<ProjectIcon icon={null} color="var(--text-4)" size={16} />} title="No projects yet">
          <button type="button" className="btn btn-primary" onClick={shell.newProject}><Icon d={I.plus} size={14} sw={1.6} />New project</button>
        </Empty>
      ) : (
        <>
          <div className="pl-head" aria-hidden="true">
            <span className="pl-name">Name</span>
            <span className="pl-col">Status</span>
            <span className="pl-col hide-sm">Lead</span>
            <span className="pl-col hide-sm">Target</span>
            <span className="pl-progress">Progress</span>
            <span className="s-more-space" />
          </div>
          <div className="list pl-list">
            {groups.map((g) => {
              const open = !collapsed[g.key];
              return (
                <Group key={g.key} label={g.label} icon={g.icon} count={g.rows.length} open={open} onToggle={() => setCollapsed({ ...collapsed, [g.key]: open })}>
                  {g.rows.map((p) => <ProjectRow key={p.id} project={p} run={run} onJoin={() => void onJoin(p)} />)}
                </Group>
              );
            })}
          </div>
        </>
      )}
    </main>
  );
}

function ProjectRow({ project: p, run, onJoin }: {
  project: Project; run: (id: string, patch: Record<string, unknown>, ok?: string) => Promise<boolean>; onJoin: () => void;
}) {
  const { ws } = useWs();
  const [renaming, setRenaming] = useState(false);
  const [access, setAccess] = useState(false);
  const menu = useRef<HTMLSpanElement>(null);
  const member = canOpen(p);
  const archived = !!p.archived_at;
  const late = isLate(p);
  const progress = p.progress ?? { done: 0, total: 0 };
  const rename = (v: string) => {
    setRenaming(false);
    const name = v.trim();
    if (name && name !== p.name) void run(p.id, { name }, `Renamed to ${name}`);
  };
  return (
    <div className={`pl-row${archived ? ' archived' : ''}`}>
      <span className="pl-name">
        {member
          ? <ProjectIconPicker icon={p.icon} color={p.color} progress={p.progress} name={p.name} onChange={(v) => void run(p.id, v)} />
          : <span className="pi-trigger" aria-hidden="true"><ProjectMark project={p} size={16} /></span>}
        {renaming ? (
          <input className="s-inline" autoFocus aria-label={`Name of ${p.name}`} defaultValue={p.name} maxLength={100}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => rename(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') { e.currentTarget.value = p.name; e.currentTarget.blur(); }
            }} />
        ) : member ? (
          <Link to={`/w/${ws}/projects/${p.id}`} className="pl-open ellipsis">{p.name}</Link>
        ) : <span className="ellipsis">{p.name}</span>}
        {p.private && <span className="sb-lock"><Icon d={I.lock} size={11} sw={1.5} /><span className="sr"> (private)</span></span>}
      </span>
      <span className="pl-col">
        <ProjectStatusIcon status={p.status} />
        <span className="ellipsis hide-sm">{PROJECT_STATUS[p.status].label}</span>
        <span className="sr show-sm">{PROJECT_STATUS[p.status].label}</span>
      </span>
      <span className="pl-col hide-sm">
        {p.lead
          ? <><Avatar actor={p.lead} size={18} /><span className="ellipsis"><span className="sr">Lead: </span>{p.lead.name}</span></>
          : <span className="pl-muted">No lead</span>}
      </span>
      <span className={`pl-col hide-sm${late ? ' pl-late' : ''}`}>
        {p.targetDate
          ? <span><span className="sr">Target: </span>{shortDate(p.targetDate)}</span>
          : !isClosed(p.status) && <span className="pl-muted">Ongoing</span>}
      </span>
      <span className="pl-progress">
        {member && <><ProgressRing progress={progress} size={12} /><span>{progress.done} of {progress.total}<span className="sr"> done</span></span></>}
      </span>
      <span ref={menu} className="pl-menu">
        <RowMenu label={`Options for ${p.name}`}>
          {(close) => member ? (
            <>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); setRenaming(true); }}>Rename</button>
              {!archived && <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); setAccess(true); }}>Who can see it</button>}
              <span className="menu-sep" />
              {archived
                ? <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void run(p.id, { archived: false }, `Restored ${p.name}`); }}>Restore</button>
                : <button type="button" role="menuitem" className="menu-item danger" onClick={() => { close(); void run(p.id, { archived: true }, `Archived ${p.name}`); }}>Archive</button>}
            </>
          ) : (
            <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); onJoin(); }}>Join</button>
          )}
        </RowMenu>
      </span>
      <Popover anchor={menu} open={access} onClose={() => setAccess(false)} label={`Who can see ${p.name}`} width={380} maxWidth={380} align="end">
        <ProjectAccessMenu project={p} />
      </Popover>
    </div>
  );
}
