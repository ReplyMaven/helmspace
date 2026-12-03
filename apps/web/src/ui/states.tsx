import type { CSSProperties, ReactNode } from 'react';
import { StatusIcon } from '../components/icons';
import { Button } from './Button';

/** A page with nothing to show yet: a glyph, what this place is for, and what to do. */
export function Empty({ glyph, title, text, children }: { glyph: ReactNode; title: string; text?: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-inner">
        <div className="empty-head">
          <span className="empty-glyph" aria-hidden="true">{glyph}</span>
          <h2>{title}</h2>
          {text && <p>{text}</p>}
        </div>
        {children && <div className="empty-actions">{children}</div>}
      </div>
    </div>
  );
}

/** A page that could not load, or a thing that is not there. `action` defaults to Try again when `onRetry` is given. */
export function PageError({ title, text, onRetry, action }: { title: string; text?: ReactNode; onRetry?: () => void; action?: ReactNode }) {
  return (
    <Empty glyph={<StatusIcon status="blocked" />} title={title} text={text}>
      {action ?? (onRetry && <Button onClick={onRetry}>Try again</Button>)}
    </Empty>
  );
}

export function LoadError({ what, error, onRetry }: { what: string; error: Error; onRetry: () => void }) {
  return <PageError title={`Could not load ${what}`} text={error.message} onRetry={onRetry} />;
}

/** A card's only row when it has none: what would be here, and how to add one. */
export function CardEmpty({ icon, title, text }: { icon?: ReactNode; title: ReactNode; text?: ReactNode }) {
  return (
    <div className="lrow lg card-note">
      {icon && <span className="card-note-icon" aria-hidden="true">{icon}</span>}
      <span className="row-text">
        <span>{title}</span>
        {text && <span className="row-sub">{text}</span>}
      </span>
    </div>
  );
}

/** A card loading its rows: placeholder lines, announced once. */
export function CardLoading({ label, rows = 2 }: { label: string; rows?: number }) {
  return (
    <div aria-busy="true">
      <span className="sr" role="status">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="lrow lg" aria-hidden="true">
          <Skel shape="circle" w={28} i={i} />
          <span className="row-text"><Skel w={`${40 - i * 8}%`} i={i} /><Skel w={`${24 - i * 4}%`} i={i} /></span>
        </div>
      ))}
    </div>
  );
}

/**
 * A placeholder shape while something loads. `line` (8px text), `title` (14px), `circle` (an avatar), `square` (an
 * icon). `i` staggers its pulse after the ones before it.
 */
export function Skel({ shape = 'line', w, h, i = 0, className }: { shape?: 'line' | 'title' | 'circle' | 'square'; w?: number | string; h?: number; i?: number; className?: string }) {
  const style: CSSProperties & Record<'--i', number> = { '--i': i };
  if (w !== undefined) style.width = w;
  if (shape === 'circle' || shape === 'square') { style.width = w ?? 20; style.height = h ?? w ?? 20; } else if (h !== undefined) style.height = h;
  return <span className={['skel', 'pulse', shape !== 'line' && shape, className].filter(Boolean).join(' ')} aria-hidden="true" style={style} />;
}
