import type { CSSProperties, ReactNode } from 'react';
import type { ActorRef, TaskStatus } from '../api';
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
  chevDown: 'M4 6l4 4 4-4',
  chevRight: 'M6 4l4 4-4 4',
  back: 'M10 4L6 8l4 4',
  plus: 'M8 3.5v9M3.5 8h9',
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
  lock: 'M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7M4.5 7h7a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z',
  globe: 'M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM2.5 8h11M8 2.5c1.8 1.6 2.6 3.4 2.6 5.5s-.8 3.9-2.6 5.5c-1.8-1.6-2.6-3.4-2.6-5.5S6.2 4.1 8 2.5z',
};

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

export function BrandMark({ size = 20 }: { size?: number }) {
  return (
    <span style={{ flex: 'none', width: size, height: size, borderRadius: size / 4, background: 'var(--text)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <svg width={size * 0.7} height={size * 0.7} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="4" cy="8" r="2" fill="var(--bg)" />
        <path d="M6.5 8L12 3.5M6.5 8H12.5M6.5 8L12 12.5" stroke="var(--bg)" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export function LabelPill({ name, color }: { name: string; color: string }): ReactNode {
  return (
    <span className="pill">
      <span className="dot" style={{ background: color }} />
      <span className="cap">{name}</span>
    </span>
  );
}
