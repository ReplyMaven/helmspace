import type { ComponentProps, ReactNode } from 'react';
import { Link } from 'react-router-dom';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

type Density = 'sm' | 'md' | 'lg';
type RowBase = { density?: Density; className?: string; children: ReactNode };

/**
 * One row of a list: a hairline under it, the hover fill, and the keyboard's bar on the left. sm 32 (light lists),
 * md 44 (tasks), lg 56 (two lines, card rows). Inside a `Card` the hairline and hover take the raised surface's tones.
 */
export function ListRow(props: RowBase & (
  | ({ as: 'link'; to: string } & Omit<ComponentProps<typeof Link>, 'className' | 'children'>)
  | ({ as: 'button' } & Omit<ComponentProps<'button'>, 'className' | 'children'>)
  | ({ as?: 'div'; focusable?: boolean } & Omit<ComponentProps<'div'>, 'className' | 'children'>)
)) {
  const { density = 'md', className, children } = props;
  const cls = cx('lrow', density !== 'md' && density, className);
  if (props.as === 'link') {
    const { as: _a, density: _d, className: _c, children: _ch, ...rest } = props;
    return <Link {...rest} className={cls}>{children}</Link>;
  }
  if (props.as === 'button') {
    const { as: _a, density: _d, className: _c, children: _ch, ...rest } = props;
    return <button type="button" {...rest} className={cls}>{children}</button>;
  }
  const { as: _a, density: _d, className: _c, children: _ch, focusable, ...rest } = props;
  return <div tabIndex={focusable ? 0 : undefined} {...rest} className={cls}>{children}</div>;
}

/** A row's words: its title, and a quieter second line (amber when it warns). */
export function RowText({ title, sub, warn, wrap, className }: {
  title: ReactNode; sub?: ReactNode; warn?: boolean;
  /** Long words wrap onto more lines instead of being cut off (a token, a domain, a warning). */
  wrap?: boolean;
  className?: string;
}) {
  return (
    <span className={cx('row-text', wrap && 'wrap', className)}>
      <span className="row-title">{title}</span>
      {sub && <span className={cx('row-sub', warn && 'warn')}>{sub}</span>}
    </span>
  );
}

/** The controls at a row's end. */
export function RowActions({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('row-actions', className)}>{children}</div>;
}

/** Rows on a raised surface: rounded, hairlines between, no outer border. `foot` is the filled strip under them. */
export function Card({ children, foot, className, label }: { children: ReactNode; foot?: ReactNode; className?: string; label?: string }) {
  return (
    <div className={cx('card', className)} role={label ? 'group' : undefined} aria-label={label}>
      {children}
      {foot && <div className="card-foot">{foot}</div>}
    </div>
  );
}

/** A section's title, its count, and an action on the right. */
export function SectionHead({ title, count, countTone, action, icon, sub, as: H = 'h2', id, className }: {
  title: ReactNode; count?: number | string; countTone?: 'attn'; action?: ReactNode;
  /** Before the title (an app's tile). */
  icon?: ReactNode;
  /** A quiet line under the title. */
  sub?: ReactNode;
  as?: 'h2' | 'h3'; id?: string; className?: string;
}) {
  const heading = <H id={id}>{title}</H>;
  return (
    <div className={cx('sec-head', className)}>
      {icon}
      {sub ? <div className="sec-titles">{heading}<span className="row-sub">{sub}</span></div> : heading}
      {count !== undefined && <Count n={count} tone={countTone} />}
      {action && <div className="sec-action">{action}</div>}
    </div>
  );
}

/** A titled run of content. */
export function Section({ title, count, countTone, action, sub, id, className, children }: {
  title: ReactNode; count?: number | string; countTone?: 'attn'; action?: ReactNode; sub?: ReactNode;
  /** The heading's id, for a link to it or a label from it. */
  id?: string; className?: string; children: ReactNode;
}) {
  return (
    <section className={cx('section', className)} aria-labelledby={id}>
      <SectionHead title={title} count={count} countTone={countTone} action={action} sub={sub} id={id} />
      {children}
    </section>
  );
}

/** The small grey label over a group of fields or rows ("Who can see it", "Acceptance criteria"). */
export function Caption({ children, as: T = 'span', id, className }: { children: ReactNode; as?: 'span' | 'h2' | 'h3' | 'div'; id?: string; className?: string }) {
  return <T id={id} className={cx('caption', className)}>{children}</T>;
}

/** A number beside a title. `attn` when it needs someone. */
export function Count({ n, tone }: { n: number | string; tone?: 'attn' }) {
  return <span className={cx('count', tone)}>{n}</span>;
}

/** A page's own title (a settings page, an empty workspace). */
export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="page-title">{children}</h1>;
}
