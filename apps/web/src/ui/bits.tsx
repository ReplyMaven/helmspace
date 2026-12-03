import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { I, Icon } from '../components/icons';
import { Count } from './Row';

/**
 * Suggestions under (or over) a field that keeps focus: @mentions, a title's #labels. Pressing an option keeps focus
 * in the field, and the click picks it (a screen reader sends only the click). `data-popover`, so Escape closes the
 * list and not the dialog the field is in.
 */
export function SuggestList<T>({ id, label, items, active, onPick, getKey, render, placement = 'below', className }: {
  id: string; label: string; items: T[]; active: number; onPick: (item: T) => void; getKey: (item: T) => string;
  render: (item: T) => ReactNode; placement?: 'below' | 'above'; className?: string;
}) {
  if (!items.length) return null;
  return (
    <div id={id} role="listbox" aria-label={label} className={['popover', 'suggest', placement, className].filter(Boolean).join(' ')} data-popover="">
      {items.map((item, i) => (
        <button key={getKey(item)} id={`${id}-${getKey(item)}`} type="button" role="option" aria-selected={i === active} tabIndex={-1}
          className={i === active ? 'menu-item focus' : 'menu-item'}
          onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(item)}>
          {render(item)}
        </button>
      ))}
    </div>
  );
}

/** A place in a sidebar: its icon, its name, and a count (amber when it needs someone). */
export function NavItem({ to, icon, label, count, countTone, countLabel, active, className, title, children }: {
  to: string; icon?: string | ReactNode; label: ReactNode; count?: number; countTone?: 'attn';
  /** What the count counts, for screen readers ("3 need you"). */
  countLabel?: (n: number) => string;
  active?: boolean; className?: string; title?: string; children?: ReactNode;
}) {
  return (
    <Link to={to} className={['nav-item', active && 'active', className].filter(Boolean).join(' ')} aria-current={active ? 'page' : undefined} title={title}>
      {icon !== undefined && (typeof icon === 'string' ? <Icon d={icon} size={14} sw={1.5} /> : icon)}
      <span className="nav-label">{label}</span>
      {children}
      {!!count && <><span aria-hidden={countLabel ? true : undefined}><Count n={count} tone={countTone} /></span>{countLabel && <span className="sr">, {countLabel(count)}</span>}</>}
    </Link>
  );
}

/** A state as a coloured dot and its word: Connected, Off, Waiting. */
export function StatusDot({ tone, label, className }: { tone: 'done' | 'running' | 'attention' | 'blocked' | 'muted'; label: ReactNode; className?: string }) {
  return <span className={['status-dot', tone, className].filter(Boolean).join(' ')}><i aria-hidden="true" />{label}</span>;
}

/** The lock beside something only its members can see. */
export function PrivateMark() {
  return <span className="private-mark" title="Private"><Icon d={I.lock} size={11} sw={1.5} /><span className="sr"> (private)</span></span>;
}
