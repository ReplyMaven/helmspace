import type { ComponentProps, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/icons';
import { SHORTCUTS, shortcutAttrs, type ShortcutName } from '../shortcuts';

type ButtonProps = Omit<ComponentProps<'button'>, 'type'> & {
  /** `submit` only for a form's main action; everything else is a plain button. */
  type?: 'button' | 'submit';
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';
  /** sm 24, md 30, lg 36 (beside a field, or a flow's main action). */
  size?: 'sm' | 'md' | 'lg';
  block?: boolean;
  /** Red text on a ghost button (a quiet Remove). */
  danger?: boolean;
  /** Its shortcut: shown as a key after the label, and named in the tooltip. */
  kbd?: ShortcutName;
  /** A leading icon path from `I`. */
  icon?: string;
};

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function Button({ type = 'button', variant = 'secondary', size = 'md', block, danger, kbd, icon, className, children, ...rest }: ButtonProps) {
  return (
    <button type={type} {...shortcutAttrs(kbd)} {...rest} className={buttonClass({ variant, size, block, danger, className })}>
      {icon && <Icon d={icon} size={size === 'sm' ? 12 : 14} sw={1.5} />}
      {children}
      {kbd && <Kbd shortcut={kbd} />}
    </button>
  );
}

type Look = Pick<ButtonProps, 'variant' | 'size' | 'block' | 'danger' | 'className'>;
const buttonClass = ({ variant = 'secondary', size = 'md', block, danger, className }: Look) =>
  cx('btn', `btn-${variant}`, size !== 'md' && size, block && 'block', danger && 'danger', className);

/**
 * A link that looks like a button: an app route (`to`) or an outside page (`href`, opened in a new tab unless
 * `sameTab`).
 */
export function LinkButton({ to, href, sameTab, icon, children, title, ...look }: Look & {
  to?: string; href?: string; sameTab?: boolean; icon?: string; children: ReactNode; title?: string;
}) {
  const body = <>{icon && <Icon d={icon} size={look.size === 'sm' ? 12 : 14} sw={1.5} />}{children}</>;
  if (to) return <Link to={to} className={buttonClass(look)} title={title}>{body}</Link>;
  return <a href={href} className={buttonClass(look)} title={title} {...(sameTab ? {} : { target: '_blank', rel: 'noreferrer' })}>{body}</a>;
}

const ICON_PX = { sm: 12, md: 14, default: 14, lg: 16 } as const;

type IconButtonProps = Omit<ComponentProps<'button'>, 'type' | 'children' | 'title'> & {
  /** What it does, for screen readers and the tooltip. */
  label: string;
  /** An icon path from `I`, or a drawn icon. */
  icon: string | ReactNode;
  /** sm 24, md 28, default 30, lg 36. */
  size?: keyof typeof ICON_PX;
  iconSize?: number;
  sw?: number;
  /** Hidden until its row is hovered or holds focus (always shown on touch screens). */
  reveal?: boolean;
  /** Its tooltip; the label by default. `false` for none (the label is already on screen). */
  title?: string | false;
  type?: 'button' | 'submit';
  /** A link instead of a button: an app route, or an outside page (a new tab; `download` saves it). */
  to?: string; href?: string; download?: boolean | string;
};

/** A square button that is only an icon. Hover fills it; an open menu keeps it filled. */
export function IconButton({ label, icon, size = 'default', iconSize, sw = 1.5, reveal, title, className, type = 'button', to, href, download, ...rest }: IconButtonProps) {
  const cls = cx('icon-btn', size !== 'default' && size, reveal && 'reveal', className);
  const tip = title === false ? undefined : (title ?? label);
  const glyph = typeof icon === 'string' ? <Icon d={icon} size={iconSize ?? ICON_PX[size]} sw={sw} /> : icon;
  if (to) return <Link to={to} aria-label={label} title={tip} className={cls} onClick={rest.onClick as never}>{glyph}</Link>;
  if (href) {
    const dl = download === true ? '' : download || undefined;
    return <a href={href} aria-label={label} title={tip} className={cls} download={dl} {...(dl === undefined ? { target: '_blank', rel: 'noreferrer' } : {})} onClick={rest.onClick as never}>{glyph}</a>;
  }
  return <button type={type} aria-label={label} title={tip} {...rest} className={cls}>{glyph}</button>;
}

/** The first way to press a shortcut, as a key cap. */
export function Kbd({ shortcut, keys, className }: { shortcut?: ShortcutName; keys?: string; className?: string }) {
  return <kbd aria-hidden="true" className={className}>{keys ?? (shortcut ? SHORTCUTS[shortcut].keys[0] : '')}</kbd>;
}

/** What `aria-keyshortcuts` wants for a shortcut ("Meta+K", "S"), or nothing for one it cannot name. */
export function ariaKeys(name?: ShortcutName): string | undefined {
  if (!name) return undefined;
  const k = SHORTCUTS[name].keys[0];
  if (!/^(⌘|Ctrl )?[A-Z0-9?,]$/.test(k)) return undefined;
  return k.replace('⌘', 'Meta+').replace('Ctrl ', 'Control+');
}

/** "⌘↵" (or "Ctrl ↵"): a shortcut's keys as text, for a hint written into a sentence or a placeholder. */
export const shortcutHint = (name: ShortcutName) => SHORTCUTS[name].keys[0];
