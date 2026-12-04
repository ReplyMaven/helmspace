import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import type { Project } from '../api';
import { prefetchProject, useWs } from '../data';
import { Count } from '../ui';

export type ProjectTab = 'overview' | 'tasks';

/**
 * A project's two views, as text: Overview (what it is, its brief and progress) and Tasks (the list). The page puts
 * one in its top bar and one under it (`row`); lists.css shows the row instead once the bar has no room for them.
 * On Tasks, the Overview's summary and brief are fetched ahead, so switching shows them at once.
 */
export function ProjectTabs({ project, tab, row }: { project: Project; tab: ProjectTab; row?: boolean }) {
  const { ws } = useWs();
  const qc = useQueryClient();
  const base = `/w/${ws}/projects/${project.id}`;
  const total = project.progress?.total ?? 0;
  const ahead = () => prefetchProject(qc, ws, project.id);
  useEffect(() => {
    if (tab === 'tasks') prefetchProject(qc, ws, project.id);
  }, [qc, ws, project.id, tab]);
  return (
    <nav className={row ? 'ptabs row' : 'ptabs'} aria-label={`${project.name} views`}>
      <Link to={`${base}/overview`} className="ptab" aria-current={tab === 'overview' ? 'page' : undefined} onPointerEnter={ahead} onFocus={ahead}>Overview</Link>
      <Link to={base} className="ptab" aria-current={tab === 'tasks' ? 'page' : undefined}>
        Tasks{total > 0 && <Count n={total} />}
      </Link>
    </nav>
  );
}
