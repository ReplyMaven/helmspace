import type { MouseEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { I, Icon } from '../components/icons';
import { Count } from './Row';

/** What `useActiveOption`'s `optionProps` gives each option. */
type OptionProps = { id: string; role: 'option'; 'aria-selected': boolean; tabIndex: number; onMouseDown: (e: MouseEvent) => void; onClick: () => void; onMouseMove: () => void };

/**
 * Suggestions under (or over) a field that keeps focus: @mentions, a title's #labels. `option` is `useActiveOption`'s
 * `optionProps`, and the field's `aria-activedescendant` its `activeId`: pressing an option keeps focus in the field,
 * the click picks it (a screen reader sends only the click), and ↑ ↓ scroll the active one into view.
 * `data-popover`, so Escape closes the list and not the dialog the field is in.
 */
export function SuggestList<T>({ id, label, items, option, getKey, render, placement = 'below', className }: {
  id: string; label: string; items: T[]; option: (item: T, i: number) => OptionProps; getKey: (item: T) => string;
  render: (item: T) => ReactNode; placement?: 'below' | 'above'; className?: string;
}) {
  if (!items.length) return null;
  return (
    <div id={id} role="listbox" aria-label={label} className={['popover', 'suggest', placement, className].filter(Boolean).join(' ')} data-popover="">
      {items.map((item, i) => {
        const o = option(item, i);
        return <button key={getKey(item)} type="button" {...o} className={o['aria-selected'] ? 'menu-item focus' : 'menu-item'}>{render(item)}</button>;
      })}
    </div>
  );
}

/** A place in a sidebar: its icon, its name, and a count (amber when it needs someone). */
export function NavItem({ to, icon, label, count, countTone, countLabel, active, className, title, action, children }: {
  to: string; icon?: string | ReactNode; label: ReactNode; count?: number; countTone?: 'attn';
  /** What the count counts, for screen readers ("3 need you"). */
  countLabel?: (n: number) => string;
  active?: boolean; className?: string; title?: string; children?: ReactNode;
  /** A control of the place's own (a project's gear): it takes the count's place while the row is hovered or focused. */
  action?: ReactNode;
}) {
  const link = (
    <Link to={to} className={['nav-item', active && 'active', className].filter(Boolean).join(' ')} aria-current={active ? 'page' : undefined} title={title}>
      {icon !== undefined && (typeof icon === 'string' ? <Icon d={icon} size={14} sw={1.5} /> : icon)}
      <span className="nav-label">{label}</span>
      {children}
      {!!count && <><span aria-hidden={countLabel ? true : undefined}><Count n={count} tone={countTone} /></span>{countLabel && <span className="sr">, {countLabel(count)}</span>}</>}
    </Link>
  );
  // A button can't sit inside a link, so the two are siblings and the control is laid over the row's end.
  return action ? <div className="nav-row">{link}<span className="nav-action">{action}</span></div> : link;
}

/** A run of places in a sidebar under a quiet heading ("Projects", "Account"). `action` sits at the heading's end. */
export function NavGroup({ heading, action, className, children }: { heading?: ReactNode; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <div className={['nav-group', className].filter(Boolean).join(' ')}>
      {heading !== undefined && <div className={action ? 'nav-heading with-action' : 'nav-heading'}>{heading}{action}</div>}
      {children}
    </div>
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
