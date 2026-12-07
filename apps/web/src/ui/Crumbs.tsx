import { Fragment, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

export type Crumb = {
  label: ReactNode;
  /** A link back up, or a button (a step of a flow). Neither: plain text. With both, a link whose click can go elsewhere. */
  to?: string; onClick?: (e: MouseEvent<HTMLElement>) => void;
  icon?: ReactNode;
  /** Dropped on phones, where the bar has no room (the workspace's name). */
  hideSm?: boolean;
  mono?: boolean;
};

/**
 * Where you are, from the top: earlier steps muted (links when they go somewhere), the last one bright. One separator
 * everywhere. The last crumb is the page's or dialog's heading when `heading` says so.
 */
export function Crumbs({ items, heading, size = 'md', label = 'Breadcrumb', className }: {
  items: Crumb[]; heading?: 'h1' | 'h2'; size?: 'md' | 'lg'; label?: string; className?: string;
}) {
  const last = items.length - 1;
  return (
    <nav className={['crumbs', size === 'lg' && 'lg', className].filter(Boolean).join(' ')} aria-label={label}>
      {items.map((c, i) => {
        const cls = ['crumb', i === last && 'here', c.hideSm && 'hide-sm', c.mono && 'ref'].filter(Boolean).join(' ');
        const body = <>{c.icon}<span className="ellipsis">{c.label}</span></>;
        const H = heading;
        const node = i === last && H ? <H className={cls}>{body}</H>
          : c.to ? <Link to={c.to} className={cls} onClick={c.onClick}>{body}</Link>
          : c.onClick ? <button type="button" className={cls} onClick={c.onClick}>{body}</button>
          : <span className={cls} aria-current={i === last ? 'page' : undefined}>{body}</span>;
        return (
          <Fragment key={i}>
            {i > 0 && <span className={c.hideSm || items[i - 1]?.hideSm ? 'crumb-sep hide-sm' : 'crumb-sep'} aria-hidden="true">/</span>}
            {node}
          </Fragment>
        );
      })}
    </nav>
  );
}
