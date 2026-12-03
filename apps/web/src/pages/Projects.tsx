import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, wsPath, type Project, type ProjectStatus } from '../api';
import { Avatar } from '../components/Avatar';
import { Group } from '../components/Group';
import { I } from '../components/icons';
import { ProjectAccessMenu } from '../components/ProjectAccess';
import { ProjectIcon, ProjectIconPicker, ProjectMark } from '../components/ProjectIcon';
import { isClosed, isLate, PROJECT_STATUS, PROJECT_STATUS_ORDER, ProgressRing, ProjectStatusIcon } from '../components/ProjectStatus';
import { RowMenu } from '../components/RowMenu';
import { PageHeader, useShell } from '../components/Shell';
import { canOpen, useProjects, useWs } from '../data';
import { useInlineEdit, useOptimisticSave, useQueryView, useSessionState, useWsAction } from '../hooks';
import { shortDate } from '../lib';
import { Button, Empty, ListRow, LoadError, MenuItem, MenuSep, Popover, PrivateMark, Skel, SkeletonRows, TextInput } from '../ui';
import { useNamedEdits } from './settings/ui';
import { DocTitle as TabTitle } from '../components/Meta';

type GroupKey = ProjectStatus | 'archived';
type Named = ReturnType<typeof useNamedEdits>;

/** Every project, grouped by status, with its lead, target date and progress. Archived ones come last. */
export function ProjectsPage() {
  const { ws } = useWs();
  const shell = useShell();
  const projects = useProjects(ws);
  const named = useNamedEdits('projects', projects.data ?? []);
  // Kept for the session, so coming back to the page keeps the groups as they were.
  const [collapsed, setCollapsed] = useSessionState<Partial<Record<GroupKey, boolean>>>('projects:folded', { completed: true, canceled: true, archived: true });

  const groups = useMemo(() => {
    const rows = projects.data ?? [];
    const live = rows.filter((p) => !p.archived_at);
    const byStatus: { key: GroupKey; label: string; icon: ReactNode; rows: Project[] }[] = PROJECT_STATUS_ORDER.map((s) => ({
      key: s, label: PROJECT_STATUS[s].label, icon: <ProjectStatusIcon status={s} />, rows: live.filter((p) => p.status === s),
    }));
    byStatus.push({ key: 'archived', label: 'Archived', icon: <ProjectIcon icon={null} color="var(--text-5)" />, rows: rows.filter((p) => p.archived_at) });
    return byStatus.filter((g) => g.rows.length > 0);
  }, [projects.data]);
  const state = useQueryView({ data: projects.data ? groups : undefined, error: projects.error, isPending: projects.isPending });

  return (
    <main className="main">
      <TabTitle title="Projects" />
      <PageHeader title="Projects">
        <Button variant="primary" icon={I.plus} className="hdr-primary" onClick={shell.newProject}><span className="hdr-label">New project</span></Button>
      </PageHeader>
      {state === 'loading' ? (
        <ProjectsSkeleton />
      ) : state === 'error' ? (
        <LoadError what="projects" error={projects.error!} onRetry={() => void projects.refetch()} />
      ) : state === 'empty' ? (
        <Empty glyph={<ProjectIcon icon={null} color="var(--text-4)" size={16} />} title="No projects yet">
          <Button variant="primary" icon={I.plus} onClick={shell.newProject}>New project</Button>
        </Empty>
      ) : (
        <>
          <div className="pl-head" aria-hidden="true">
            <span className="pl-name">Name</span>
            <span className="pl-col">Status</span>
            <span className="pl-col hide-sm">Lead</span>
            <span className="pl-col hide-sm">Target</span>
            <span className="pl-progress">Progress</span>
            <span className="pl-menu" />
          </div>
          <div className="list pl-list">
            {groups.map((g) => {
              const open = !collapsed[g.key];
              return (
                <Group key={g.key} label={g.label} icon={g.icon} count={g.rows.length} open={open} onToggle={() => setCollapsed({ ...collapsed, [g.key]: open })}>
                  {g.rows.map((p) => <ProjectRow key={p.id} project={p} named={named} />)}
                </Group>
              );
            })}
          </div>
        </>
      )}
    </main>
  );
}

function ProjectRow({ project: p, named }: { project: Project; named: Named }) {
  const { ws } = useWs();
  const [access, setAccess] = useState(false);
  const menu = useRef<HTMLSpanElement>(null);
  const action = useWsAction();
  // The name a rename tried, for the message when another project already has it.
  const tried = useRef('');
  const name = useInlineEdit<HTMLInputElement>({
    value: p.name,
    selectOnFocus: true,
    onSave: (v) => { tried.current = v; return named.save(p.id, { name: v }); },
    ok: (v) => `Renamed to ${v}`,
    fail: 'Could not save',
    error: (e) => named.clash(e, tried.current),
  });
  const [look, setLook] = useOptimisticSave({ icon: p.icon, color: p.color }, (v) => named.save(p.id, v), {
    same: (a, b) => a.icon === b.icon && a.color === b.color,
  });
  const member = canOpen(p);
  const archived = !!p.archived_at;
  const late = isLate(p);
  const progress = p.progress ?? { done: 0, total: 0 };
  const archive = (on: boolean) => void action.run(() => named.save(p.id, { archived: on }), {
    settle: true, ok: on ? `Archived ${p.name}` : `Restored ${p.name}`, fail: on ? 'Could not archive' : 'Could not restore',
  });
  const join = () => void action.run(() => api.post(wsPath(ws, `/projects/${p.id}/members`), { actorIds: ['me'] }), { settle: true, ok: `Joined ${p.name}`, fail: 'Could not join' });
  return (
    <ListRow className={archived ? 'pl-row archived' : 'pl-row'}>
      <span className="pl-name">
        {member
          ? <ProjectIconPicker icon={look.icon} color={look.color} progress={p.progress} name={name.shown}
            onChange={(v) => setLook({ icon: v.icon ?? look.icon, color: v.color ?? look.color })} />
          : <span className="pi-trigger" aria-hidden="true"><ProjectMark project={p} size={16} /></span>}
        {name.editing ? (
          <TextInput variant="inline" className="pl-rename" aria-label={`Name of ${p.name}`} maxLength={100} {...name.fieldProps} />
        ) : member ? (
          <Link to={`/w/${ws}/projects/${p.id}`} className="pl-open ellipsis">{name.shown}</Link>
        ) : <span className="ellipsis">{name.shown}</span>}
        {p.private && <PrivateMark />}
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
              <MenuItem label="Rename" onSelect={() => { close(); name.start('all'); }} />
              {!archived && <MenuItem label="Who can see it" onSelect={() => { close(); setAccess(true); }} />}
              <MenuSep />
              {archived
                ? <MenuItem label="Restore" onSelect={() => { close(); archive(false); }} />
                : <MenuItem label="Archive" danger onSelect={() => { close(); archive(true); }} />}
            </>
          ) : (
            <MenuItem label="Join" onSelect={() => { close(); join(); }} />
          )}
        </RowMenu>
      </span>
      <Popover anchor={menu} open={access} onClose={() => setAccess(false)} label={`Who can see ${p.name}`} width={380} maxWidth={380} align="end">
        <ProjectAccessMenu project={p} />
      </Popover>
    </ListRow>
  );
}

const SKELETON = [46, 58, 38, 52];

function ProjectsSkeleton() {
  return (
    <SkeletonRows label="Loading projects" className="list" widths={SKELETON}
      row={(w) => {
        const i = SKELETON.indexOf(w);
        return (
          <ListRow className="pl-row">
            <span className="pl-name"><Skel shape="square" w={16} i={i} className="pl-skel-icon" /><Skel w={`${w}%`} i={i} /></span>
            <span className="pl-col"><Skel w={72} i={i} /></span>
            <span className="pl-progress"><Skel w={40} i={i} /></span>
          </ListRow>
        );
      }} />
  );
}
