import { useRef } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { api, wsPath, type Project, type ProjectDetail, type TaskStatus } from '../api';
import { BriefEditor } from '../components/BriefEditor';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { I } from '../components/icons';
import { TabTitle } from '../components/Meta';
import { ProjectIconPicker, ProjectMark } from '../components/ProjectIcon';
import { ProjectProperties } from '../components/ProjectProperties';
import { ProjectTabs } from '../components/ProjectTabs';
import { HeaderActions, PageHeader, useNewTaskHere, useShell } from '../components/Shell';
import { canOpen, useProject, useProjects, useTasks, useWs } from '../data';
import { useInlineEdit, useNamedEdits, useOptimisticSave, useQueryView } from '../hooks';
import { STATUS, STATUS_ORDER } from '../lib';
import { AutoTextarea, Caption, DocTitle, IconButton, LoadError, Skel } from '../ui';

/**
 * A project's overview: what it is (its name, a one-line summary and its status, lead and dates), its brief, and how
 * far its tasks have got. Its tasks are the other tab.
 */
export function ProjectOverviewPage() {
  const { ws } = useWs();
  const shell = useShell();
  const { projectId = '' } = useParams();
  const projects = useProjects(ws);
  const project = projects.data?.find((p) => p.id === projectId);
  // Read alongside the list on a first visit; not at all for a project the list says you cannot open.
  const detail = useProject(ws, projectId, !projects.data || (!!project && canOpen(project)));
  const view = useQueryView(detail);
  // Either read failing stops the page, with a retry for the one that failed.
  const failed = view === 'error' ? { error: detail.error!, retry: () => void detail.refetch() }
    : projects.error && !projects.data ? { error: projects.error, retry: () => void projects.refetch() } : null;
  useNewTaskHere({ projectId });

  // A project that is gone, or that you are not in, is the task list's to explain.
  if (projects.data && (!project || !canOpen(project))) return <Navigate to={`/w/${ws}/projects/${projectId}`} replace />;
  return (
    <main className="main project">
      <TabTitle title={project?.name ?? 'Project'} />
      <PageHeader
        title={project?.name ?? 'Project'}
        icon={project ? <ProjectMark project={project} size={14} /> : undefined}
        afterTitle={project && <IconButton className="hdr-gear" label={`Settings for ${project.name}`} icon={I.gear} iconSize={14} sw={1.3} onClick={() => shell.projectSettings(project.id)} />}
        tabs={project && <ProjectTabs project={project} tab="overview" />}
      >
        <HeaderActions projectId={projectId} />
      </PageHeader>
      {project && <ProjectTabs row project={project} tab="overview" />}
      <div className="po">
        <div className="po-col">
          {failed ? <LoadError what="this project" error={failed.error} onRetry={failed.retry} />
            : project ? <Overview key={project.id} project={project} detail={detail.data} projects={projects.data ?? []} />
            : <OverviewSkeleton />}
        </div>
      </div>
    </main>
  );
}

/** Drawn from the projects list at once; the summary and brief fill in when the project's own read arrives. */
function Overview({ project, detail, projects }: { project: Project; detail?: ProjectDetail; projects: Project[] }) {
  const { ws } = useWs();
  const named = useNamedEdits('projects', projects);
  const save = (body: Record<string, unknown>) => api.patch(wsPath(ws, `/projects/${project.id}`), body);
  const [look, setLook] = useOptimisticSave({ icon: project.icon, color: project.color }, (v) => named.save(project.id, v), {
    same: (a, b) => a.icon === b.icon && a.color === b.color, fail: 'Could not save',
  });
  // The name a rename tried, for the message when another project already has it.
  const tried = useRef('');
  const name = useInlineEdit({
    value: project.name,
    onSave: (v) => { tried.current = v; return named.save(project.id, { name: v }); },
    fail: 'Could not save',
    error: (e) => named.clash(e, tried.current),
  });
  const { ref: nameRef, ...nameField } = name.fieldProps;

  return (
    <>
      <div className="po-intro">
        <ProjectIconPicker className="np-icon" icon={look.icon} color={look.color} progress={project.progress} name={project.name}
          onChange={(v) => setLook({ icon: v.icon ?? look.icon, color: v.color ?? look.color })} />
        <DocTitle wrap size="page" textareaRef={nameRef} {...nameField} className="td-title po-title" aria-label="Project name" maxLength={100} spellCheck />
        {detail ? <Summary value={detail.summary} save={save} /> : <div className="po-summary po-wait"><Skel w={320} /></div>}
        <ProjectProperties project={project} />
      </div>
      <section className="po-sec" aria-labelledby="po-brief">
        <Caption as="h2" id="po-brief">Brief</Caption>
        {detail ? (
          <ErrorBoundary>
            <BriefEditor value={detail.description} onSave={(description) => save({ description })} fail="Could not save the brief"
              placeholder={`Goals, scope and what done looks like. People and agents working in ${project.name} read this before they start.`} />
          </ErrorBoundary>
        ) : <div className="po-wait-brief" aria-busy="true"><Skel w="88%" /><Skel w="64%" i={1} /></div>}
      </section>
      <section className="po-sec" aria-labelledby="po-progress">
        <Caption as="h2" id="po-progress">Progress</Caption>
        <Progress project={project} />
      </section>
    </>
  );
}

/** The one-line summary under the name: pasted line breaks become spaces. */
function Summary({ value, save }: { value: string; save: (body: Record<string, unknown>) => Promise<unknown> }) {
  const summary = useInlineEdit({
    value, allowEmpty: true, normalize: (s) => s.replace(/\s+/g, ' ').trim(),
    onSave: (v) => save({ summary: v }), fail: 'Could not save the summary',
  });
  const { ref, ...field } = summary.fieldProps;
  return <AutoTextarea textareaRef={ref} {...field} className="po-summary" aria-label="Summary" maxLength={255} placeholder="Add a summary" spellCheck />;
}

/** Done, then the open statuses in the list's order; canceled tasks are not counted, as in the project's progress. */
const SHOWN: TaskStatus[] = ['done', ...STATUS_ORDER.filter((s) => s !== 'done' && s !== 'canceled')];
/** Work under way takes its status color. Work not started yet stays quiet, close to the bar's track. */
const tone = (s: TaskStatus) => (s === 'todo' || s === 'backlog' ? 'var(--line-strong)' : STATUS[s].color);

/** Where the project's tasks are: a bar in their status colors, and how many are at each step. */
function Progress({ project }: { project: Project }) {
  const { ws } = useWs();
  // The same list the Tasks tab shows, so switching between them costs nothing.
  const open = useTasks(ws, { project: project.id, status: 'open' });
  const progress = project.progress ?? { done: 0, total: 0 };
  if (progress.total === 0) return <p className="po-none">No tasks yet.</p>;
  if (!open.data) return open.error ? <p className="po-none">Could not load the tasks.</p> : <Skel w={240} />;
  const counts = new Map<TaskStatus, number>([['done', progress.done]]);
  for (const t of open.data.tasks) if (!t.parentTaskId) counts.set(t.status, (counts.get(t.status) ?? 0) + 1);
  const steps = SHOWN.flatMap((s) => (counts.get(s) ? [{ status: s, n: counts.get(s)! }] : []));
  const all = steps.reduce((sum, s) => sum + s.n, 0);
  return (
    <div className="po-progress">
      <div className="po-bar" role="img" aria-label={`${progress.done} of ${progress.total} done`}>
        {steps.map((s) => <span key={s.status} style={{ flexGrow: s.n, background: tone(s.status) }} />)}
        {/* The rest of the bar is what is not done yet: open steps without a color of their own sit on the track. */}
        {all < progress.total && <span style={{ flexGrow: progress.total - all }} />}
      </div>
      <ul className="po-legend">
        {steps.map((s) => (
          <li key={s.status}><span className="po-dot" style={{ background: tone(s.status) }} />{s.n} {STATUS[s.status].label.toLowerCase()}</li>
        ))}
      </ul>
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="po-intro" aria-busy="true">
      <Skel shape="square" w={32} h={32} />
      <Skel shape="title" w={220} />
      <Skel w={320} />
    </div>
  );
}
