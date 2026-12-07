import { useId, type CSSProperties } from 'react';
import type { ActorRef, GithubLink, GithubState, TaskStatus } from '../api';
import { agentOn, priorityMeta, STATUS } from '../lib';

const HAND = 'M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15';

export function Icon({ d, size = 16, sw = 1.4, vb = '0 0 16 16', style, color = 'currentColor' }: { d: string; size?: number; sw?: number; vb?: string; style?: CSSProperties; color?: string }) {
  return (
    <svg width={size} height={size} viewBox={vb} fill="none" aria-hidden="true" style={{ flex: 'none', ...style }}>
      <path d={d} stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export const I = {
  search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM13.5 13.5L10.6 10.6',
  menu: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h7',
  compose: 'M9.5 3H4a1.5 1.5 0 0 0-1.5 1.5v7.5A1.5 1.5 0 0 0 4 13.5h7.5A1.5 1.5 0 0 0 13 12V6.5M11.8 2.2a1.1 1.1 0 0 1 1.6 1.6L8 9.2l-2.2.6.6-2.2z',
  inbox: 'M2.5 9h3l1 1.75h3l1-1.75h3M4.2 3.5h7.6l1.7 5.5v3.5h-11V9z',
  list: 'M6 4.5h7.5M6 8h7.5M6 11.5h7.5M2.75 4.5h.5M2.75 8h.5M2.75 11.5h.5',
  clock: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 4.75V8l2.25 1.5',
  settings: 'M2.5 4.5h5M10.5 4.5h3M2.5 11.5h2M7.5 11.5h6M9 3v3M6 10v3',
  /** A gear: a thing's own settings (a project's). */
  gear: 'M6.81 3.25L7 1.68L9 1.68L9.19 3.25A4.9 4.9 0 0 1 10.52 3.8L11.76 2.82L13.18 4.24L12.2 5.48A4.9 4.9 0 0 1 12.75 6.81L14.32 7L14.32 9L12.75 9.19A4.9 4.9 0 0 1 12.2 10.52L13.18 11.76L11.76 13.18L10.52 12.2A4.9 4.9 0 0 1 9.19 12.75L9 14.32L7 14.32L6.81 12.75A4.9 4.9 0 0 1 5.48 12.2L4.24 13.18L2.82 11.76L3.8 10.52A4.9 4.9 0 0 1 3.25 9.19L1.68 9L1.68 7L3.25 6.81A4.9 4.9 0 0 1 3.8 5.48L2.82 4.24L4.24 2.82L5.48 3.8A4.9 4.9 0 0 1 6.81 3.25ZM10 8a2 2 0 1 1-4 0a2 2 0 0 1 4 0z',
  chevDown: 'M4 6l4 4 4-4',
  chevRight: 'M6 4l4 4-4 4',
  back: 'M10 4L6 8l4 4',
  plus: 'M8 3.5v9M3.5 8h9',
  arrowUp: 'M8 13V3M3.5 7.5 8 3l4.5 4.5',
  sort: 'M2.5 4h4M2.5 8h7.5M2.5 12h11',
  filter: 'M2.5 4h11M4.5 8h7M6.5 12h3',
  display: 'M3 5h6M12 5h1M3 11h1M7 11h6M10.5 3.5v3M5.5 9.5v3',
  link: 'M7 9a3 3 0 0 0 4.2.3l2-2a3 3 0 0 0-4.2-4.2l-.8.8M9 7a3 3 0 0 0-4.2-.3l-2 2a3 3 0 0 0 4.2 4.2l.8-.8',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  check: 'M3.5 8.5l3 3 6-7',
  external: 'M6 3.5h6.5V10M12.5 3.5L4 12',
  x: 'M4 4l8 8M12 4l-8 8',
  clip: 'M13 7.5l-5.2 5.2a3.2 3.2 0 0 1-4.5-4.5l5.4-5.4a2.1 2.1 0 0 1 3 3L6.4 11a1 1 0 0 1-1.4-1.4l4.9-4.9',
  file: 'M9 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V6zM9 2v4h4',
  image: 'M2.5 3.5h11v9h-11zM2.5 10l3-3 3 3 2-2 3 3',
  code: 'M5.5 5L2.5 8l3 3M10.5 5l3 3-3 3M9 3.5l-2 9',
  download: 'M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10',
  repeat: 'M3 7.5a5 5 0 0 1 8.6-3.5L13 5.5M13 2.5v3h-3M13 8.5a5 5 0 0 1-8.6 3.5L3 10.5M3 13.5v-3h3',
  subtask: 'M4.5 3v5a2.5 2.5 0 0 0 2.5 2.5h6M10.5 8l2.5 2.5-2.5 2.5',
  keyboard: 'M2 4.5h12v7H2zM4.5 7h.01M7 7h.01M9.5 7h.01M12 7h.01M5 9.5h6',
  calendar: 'M2.5 4h11v9.5h-11zM2.5 7h11M5.5 2.5v3M10.5 2.5v3',
  people: 'M6 7.5a2.25 2.25 0 1 0 0-4.5a2.25 2.25 0 0 0 0 4.5zM2 13a4 4 0 0 1 8 0M10.5 3.25a2.25 2.25 0 0 1 0 4M12 9.5a4 4 0 0 1 2 3.5',
  tag: 'M2.5 3.5a1 1 0 0 1 1-1h3.6l6.4 6.4-4.6 4.6-6.4-6.4zM5.25 5.25h.01',
  lock: 'M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7M4.5 7h7a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z',
  globe: 'M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM2.5 8h11M8 2.5c1.8 1.6 2.6 3.4 2.6 5.5s-.8 3.9-2.6 5.5c-1.8-1.6-2.6-3.4-2.6-5.5S6.2 4.1 8 2.5z',
};

/** GitHub's own glyphs, drawn in this set's line style: a pull request by its state, an issue open or closed. */
const DOTS = 'M6 4a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0zM6 12a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0zM4.5 5.5v5';
const GH: Record<string, string> = {
  pull: `${DOTS}M13 12a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0zM11.5 10.5V6.5a2 2 0 0 0-2-2H7.5M9 3L7.5 4.5 9 6`,
  draft: `${DOTS}M13 12a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0zM11.5 8.5v.01M11.5 5.5v.01`,
  merged: `${DOTS}M13 9a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0zM4.5 5.5a3.5 3.5 0 0 0 3.5 3.5h2`,
  closedPull: `${DOTS}M13 12a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0zM11.5 10.5V8M10 3.5l3 3M13 3.5l-3 3`,
  issue: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM9 8a1 1 0 1 1-2 0a1 1 0 0 1 2 0z',
  closedIssue: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM5.5 8.2l1.8 1.8 3.2-3.5',
};

/** GitHub's colors for its states: open green, merged (and a finished issue) purple, closed red, a draft grey. */
export const GITHUB_STATE: Record<GithubState, { label: string; color: string }> = {
  open: { label: 'Open', color: 'var(--done)' },
  draft: { label: 'Draft', color: 'var(--text-4)' },
  merged: { label: 'Merged', color: 'var(--merged)' },
  closed: { label: 'Closed', color: 'var(--blocked)' },
  unknown: { label: '', color: 'var(--text-4)' },
};

export function githubStateOf(link: Pick<GithubLink, 'kind' | 'state'>): { label: string; color: string } {
  // GitHub shows a closed issue as finished, in purple.
  return link.kind === 'issue' && link.state === 'closed' ? { label: 'Closed', color: 'var(--merged)' } : GITHUB_STATE[link.state];
}

export function GithubIcon({ link, size = 14 }: { link: Pick<GithubLink, 'kind' | 'state'>; size?: number }) {
  const d = link.kind === 'issue'
    ? GH[link.state === 'closed' ? 'closedIssue' : 'issue']!
    : GH[link.state === 'merged' ? 'merged' : link.state === 'closed' ? 'closedPull' : link.state === 'draft' ? 'draft' : 'pull']!;
  return <Icon d={d} size={size} sw={1.3} color={githubStateOf(link).color} />;
}

export function HandIcon({ size = 14, color = 'var(--attention)', sw = 2.2 }: { size?: number; color?: string; sw?: number }) {
  return <Icon d={HAND} vb="0 0 24 24" sw={sw} size={size} color={color} />;
}

export function RunningIcon({ small }: { small?: boolean }) {
  const delays = [0.2, 0.3, 0.4, 0.1, 0.2, 0.3, 0, 0.1, 0.2];
  return (
    <span aria-hidden="true" className={`sq-grid${small ? ' small' : ''}`}>
      {delays.map((d, i) => <span key={i} className="sq" style={{ animationDelay: `${d}s` }} />)}
    </span>
  );
}

/**
 * A task's status as a circle: dotted in the backlog, empty when queued, half full while people work it, the running
 * squares while an agent does (pass `assignees` to tell), a raised hand, a bar when blocked, a tick when done, a cross
 * when canceled.
 */
export function StatusIcon({ status, size = 14, assignees }: { status: TaskStatus; size?: number; assignees?: ActorRef[] }) {
  if (status === 'in_progress' && agentOn(assignees)) return <RunningIcon />;
  if (status === 'needs_attention') return <HandIcon size={size} />;
  const color = STATUS[status].color;
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" style={{ flex: 'none' }}>
      <circle cx="7" cy="7" r="6" fill={status === 'done' ? color : 'none'} stroke={color} strokeWidth="1.5"
        strokeDasharray={status === 'backlog' ? '1.1 2.04' : undefined} strokeLinecap={status === 'backlog' ? 'round' : undefined} />
      {status === 'in_progress' && <path d="M7 3.5a3.5 3.5 0 0 1 0 7z" fill={color} />}
      {status === 'done' && <path d="M4.4 7.2l1.7 1.7 3.5-3.6" fill="none" stroke="var(--bg)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />}
      {status === 'blocked' && <path d="M4.5 7h5" fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" />}
      {status === 'canceled' && <path d="M5 5l4 4M9 5l-4 4" fill="none" stroke={color} strokeWidth="1.4" strokeLinecap="round" />}
    </svg>
  );
}

export function PriorityIcon({ priority }: { priority: number }) {
  const meta = priorityMeta(priority);
  if (priority === 1) {
    return (
      <svg width="14" height="14" viewBox="0 0 14 14" role="img" aria-label={`Priority: ${meta.label}`} style={{ flex: 'none' }}>
        <rect x="1" y="1" width="12" height="12" rx="3" fill="var(--urgent)" />
        <path d="M7 4v3.6M7 9.8v.2" stroke="var(--bg)" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    );
  }
  const on = 'var(--prio-on)';
  const off = 'var(--prio-off)';
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" role="img" aria-label={`Priority: ${meta.label}`} style={{ flex: 'none' }}>
      <rect x="1.5" y="8" width="3" height="4.5" rx="1" fill={meta.bars >= 1 ? on : off} />
      <rect x="5.5" y="5" width="3" height="7.5" rx="1" fill={meta.bars >= 2 ? on : off} />
      <rect x="9.5" y="2" width="3" height="10.5" rx="1" fill={meta.bars >= 3 ? on : off} />
    </svg>
  );
}

// The Helmspace mark: a quarter helm (one arc, four rays) rising out of the corner, raised glass on a dark glass tile.
// Same drawing as public/favicon.svg (dark half) and the OAuth pages' brandMark().
const MARK_RAYS = 'M20 20L4.22 15.79L3.81 17.85ZM2.96 16.82a1.05 1.05 0 1 0 2.1 0a1.05 1.05 0 1 0 -2.1 0M20 20L7.03 10.07L5.86 11.82ZM5.4 10.94a1.05 1.05 0 1 0 2.1 0a1.05 1.05 0 1 0 -2.1 0M20 20L11.82 5.86L10.07 7.03ZM9.89 6.45a1.05 1.05 0 1 0 2.1 0a1.05 1.05 0 1 0 -2.1 0M20 20L17.85 3.81L15.79 4.22ZM15.77 4.01a1.05 1.05 0 1 0 2.1 0a1.05 1.05 0 1 0 -2.1 0';

// Glass edge: light on the faces toward the top-left, dark on the faces away from it.
function GlassEdge({ id, d, lit, dark }: { id: string; d: number; lit: number; dark: [string, number] }) {
  return (
    <filter id={id} x="-10%" y="-10%" width="120%" height="120%" colorInterpolationFilters="sRGB">
      <feOffset in="SourceAlpha" dx={d} dy={d} result="a" />
      <feComposite in="SourceAlpha" in2="a" operator="out" result="a" />
      <feGaussianBlur in="a" stdDeviation="0.05" result="a" />
      <feFlood floodColor="#fff" floodOpacity={lit} />
      <feComposite in2="a" operator="in" result="l" />
      <feOffset in="SourceAlpha" dx={-d} dy={-d} result="b" />
      <feComposite in="SourceAlpha" in2="b" operator="out" result="b" />
      <feGaussianBlur in="b" stdDeviation="0.05" result="b" />
      <feFlood floodColor={dark[0]} floodOpacity={dark[1]} />
      <feComposite in2="b" operator="in" result="d" />
      <feMerge><feMergeNode in="SourceGraphic" /><feMergeNode in="l" /><feMergeNode in="d" /></feMerge>
    </filter>
  );
}

function MarkGlyph({ fill }: { fill: string }) {
  return (
    <>
      <circle cx="20" cy="20" r="11" fill="none" stroke={fill} strokeWidth="2" />
      <path d={MARK_RAYS} fill={fill} />
    </>
  );
}

export function BrandMark({ size = 20 }: { size?: number }) {
  const k = `hm${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" style={{ flex: 'none', display: 'block' }}>
      <defs>
        <clipPath id={`${k}c`}><rect width="20" height="20" rx="5" /></clipPath>
        <linearGradient id={`${k}t`} x1="0" y1="0" x2=".35" y2="1"><stop offset="0" stopColor="#23252b" /><stop offset="1" stopColor="#0e0f12" /></linearGradient>
        <linearGradient id={`${k}s`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".1" /><stop offset=".45" stopColor="#fff" stopOpacity="0" /></linearGradient>
        <linearGradient id={`${k}g`} gradientUnits="userSpaceOnUse" x1="6" y1="4" x2="19" y2="19"><stop offset="0" stopColor="#d4f2ff" /><stop offset="1" stopColor="#3fa6da" /></linearGradient>
        <GlassEdge id={`${k}e`} d={0.22} lit={0.28} dark={['#000', 0.4]} />
        <GlassEdge id={`${k}f`} d={0.2} lit={0.9} dark={['#06202f', 0.4]} />
        <filter id={`${k}h`} x="-20%" y="-20%" width="140%" height="140%"><feOffset dx=".1" dy=".5" /><feGaussianBlur stdDeviation=".5" /></filter>
      </defs>
      <g filter={`url(#${k}e)`}>
        <rect width="20" height="20" rx="5" fill={`url(#${k}t)`} fillOpacity=".94" />
        <rect width="20" height="20" rx="5" fill={`url(#${k}s)`} />
      </g>
      <g clipPath={`url(#${k}c)`}>
        <g filter={`url(#${k}h)`} opacity=".6"><MarkGlyph fill="#000" /></g>
        <g filter={`url(#${k}f)`} opacity=".96"><MarkGlyph fill={`url(#${k}g)`} /></g>
      </g>
    </svg>
  );
}

export { LabelPill } from './Labels';
