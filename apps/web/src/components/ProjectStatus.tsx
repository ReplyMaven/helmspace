import type { Project, ProjectStatus } from '../api';
import { todayIso } from '../ui/controls/dates';

/** Grouping order on the Projects page. */
export const PROJECT_STATUS_ORDER: ProjectStatus[] = ['in_progress', 'on_hold', 'planned', 'completed', 'canceled'];
/** Menu order: the life of a project. */
export const PROJECT_STATUS_MENU: ProjectStatus[] = ['planned', 'in_progress', 'on_hold', 'completed', 'canceled'];

const CIRCLE = 'M8 2.25a5.75 5.75 0 1 1 0 11.5a5.75 5.75 0 0 1 0-11.5z';
export const PROJECT_STATUS: Record<ProjectStatus, { label: string; color: string; d: string; dash?: string; sw?: number }> = {
  planned: { label: 'Planned', color: 'var(--text-3)', d: CIRCLE, dash: '2.4 2.2' },
  in_progress: { label: 'In progress', color: 'var(--running)', d: `${CIRCLE}M8 4.5v7` },
  on_hold: { label: 'On hold', color: 'var(--attention)', d: 'M6 4v8M10 4v8', sw: 1.8 },
  completed: { label: 'Completed', color: 'var(--done)', d: `${CIRCLE}M5.5 8.25l1.75 1.75L10.75 6.5` },
  canceled: { label: 'Canceled', color: 'var(--text-4)', d: `${CIRCLE}M6 6l4 4M10 6l-4 4` },
};

/** Completed and canceled projects are closed: they leave the sidebar, and their target date is no longer late. */
export const isClosed = (s: ProjectStatus) => s === 'completed' || s === 'canceled';
export const isLate = (p: Pick<Project, 'status' | 'targetDate'>) => !!p.targetDate && !isClosed(p.status) && p.targetDate < todayIso();

export function ProjectStatusIcon({ status }: { status: ProjectStatus }) {
  const s = PROJECT_STATUS[status];
  return (
    <svg width={14} height={14} viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flex: 'none' }}>
      <path d={s.d} stroke={s.color} strokeWidth={s.sw ?? 1.5} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={s.dash} />
    </svg>
  );
}

/** The small pause mark beside an on-hold project in the sidebar. */
export function OnHoldMark() {
  return (
    <svg role="img" aria-label="On hold" width="11" height="11" viewBox="0 0 16 16" fill="none" style={{ flex: 'none' }}>
      <path d="M6 4v8M10 4v8" stroke="var(--attention-text)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

const R = 5.75;
const LEN = 2 * Math.PI * R;

/** A ring that fills clockwise from the top as a project's tasks get done. */
export function ProgressRing({ progress, size = 14 }: { progress?: { done: number; total: number }; size?: number }) {
  const frac = progress && progress.total > 0 ? Math.min(1, progress.done / progress.total) : 0;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flex: 'none' }}>
      <circle cx="8" cy="8" r={R} stroke="var(--line-strong)" strokeWidth="2" />
      {frac > 0 && (
        <circle cx="8" cy="8" r={R} stroke="var(--done)" strokeWidth="2" strokeLinecap={frac < 1 ? 'round' : undefined}
          strokeDasharray={`${LEN * frac} ${LEN}`} transform="rotate(-90 8 8)" />
      )}
    </svg>
  );
}
