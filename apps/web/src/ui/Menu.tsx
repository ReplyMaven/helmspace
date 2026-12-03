import type { HTMLAttributes, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { I, Icon } from '../components/icons';
import type { ShortcutName } from '../shortcuts';
import { ariaKeys, Kbd } from './Button';

/** ↑ ↓ Home End move between a menu's items. */
export function menuKeys(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('.menu-item:not([aria-disabled="true"]):not(:disabled)'));
  if (!items.length) return;
  e.preventDefault();
  const i = items.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
    : e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
  items[next]?.focus();
}

export function MenuList({ children, label, role = 'menu', className }: { children: ReactNode; label?: string; role?: 'menu' | 'group'; className?: string }) {
  return <div role={role} aria-label={label} className={className} onKeyDown={menuKeys}>{children}</div>;
}

type MenuItemProps = {
  /** A leading icon path from `I`, or a drawn mark (a dot, an avatar), centred in the glyph column. */
  icon?: string | ReactNode;
  label: ReactNode;
  /** Quiet text on the right. */
  hint?: ReactNode;
  kbd?: ShortcutName;
  /** A choice: a check on the right when picked. Leaves room for it when not. */
  checked?: boolean;
  danger?: boolean;
  /** `menuitemradio` for one-of choices; checkable items default to `menuitemcheckbox`. */
  role?: 'menuitem' | 'menuitemcheckbox' | 'menuitemradio' | 'option';
  onSelect?: (e: MouseEvent) => void;
  /** An app route, or an outside link (opens in a new tab). */
  to?: string; href?: string;
  disabled?: boolean;
  /** After the label (a count, a lock). */
  after?: ReactNode;
  className?: string;
  /** A digit that picks it while the menu is open. */
  digit?: string;
  id?: string;
  title?: string;
  /** The option `useActiveOption` has active (a listbox's `aria-selected`). */
  selected?: boolean;
  /** It opens a submenu or picker: whether that is open. */
  expanded?: boolean;
} & Omit<HTMLAttributes<HTMLElement>, 'role' | 'children' | 'className' | 'onSelect' | 'title' | 'id'>;

/** One row of a menu or picker. Hover and keyboard focus give it the same raised fill. */
export function MenuItem({ icon, label, hint, kbd, checked, danger, role, onSelect, to, href, disabled, after, className, digit, id, title, selected, expanded, ...rest }: MenuItemProps) {
  const r = role ?? (checked === undefined ? 'menuitem' : 'menuitemcheckbox');
  const cls = ['menu-item', danger && 'danger', className].filter(Boolean).join(' ');
  const body = (
    <>
      {icon !== undefined && <span aria-hidden="true" className="menu-glyph">{typeof icon === 'string' ? <Icon d={icon} size={14} sw={1.4} /> : icon}</span>}
      <span className="menu-label">{label}{after}</span>
      {hint !== undefined && <span className="hint">{hint}</span>}
      {kbd && <Kbd shortcut={kbd} />}
      {checked !== undefined && <span aria-hidden="true" className="menu-tick">{checked && <Icon d={I.check} size={14} sw={1.6} />}</span>}
      {digit && <span aria-hidden="true" className="menu-key">{digit}</span>}
    </>
  );
  const state = {
    ...rest, role: r, id, title,
    'aria-checked': checked === undefined || r === 'menuitem' || r === 'option' ? undefined : checked,
    'aria-selected': r === 'option' ? (selected ?? checked ?? false) : undefined,
    'aria-expanded': expanded,
    'aria-keyshortcuts': digit ?? ariaKeys(kbd),
  };
  if (to && !disabled) return <Link to={to} className={cls} {...state} onClick={onSelect}>{body}</Link>;
  if (href && !disabled) return <a href={href} target="_blank" rel="noreferrer" className={cls} {...state} onClick={onSelect}>{body}</a>;
  return <button type="button" className={cls} disabled={disabled} {...state} onClick={onSelect}>{body}</button>;
}

/** Names the group of items under it. */
export function MenuHeading({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return <span className={className ? `menu-heading ${className}` : 'menu-heading'} role="presentation" title={title}>{children}</span>;
}

/** What a menu says when nothing matches or there is nothing to pick. */
export function MenuEmpty({ children }: { children: ReactNode }) {
  return <span className="menu-empty" role="status">{children}</span>;
}

export function MenuSep() {
  return <span className="menu-sep" role="separator" />;
}
