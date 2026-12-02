import type { ReactNode } from 'react';
import { StatusIcon } from './icons';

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

export function LoadError({ what, error, onRetry }: { what: string; error: Error; onRetry: () => void }) {
  return (
    <Empty glyph={<StatusIcon status="blocked" />} title={`Could not load ${what}`} text={error.message}>
      <button type="button" className="btn btn-secondary" onClick={onRetry}>Try again</button>
    </Empty>
  );
}
