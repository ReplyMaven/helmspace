import type { ReactNode } from 'react';
import { keyHandler } from '../../hooks';

/** Space toggles (a button's own key); Enter belongs to the form around it. */
const keys = keyHandler({ enter: () => undefined });

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className="ctl-check"
      onClick={() => onChange(!checked)} onKeyDown={keys}>
      <span className="ctl-box" aria-hidden="true">
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none"><path d="M3.5 8.5l3 3 6-7" stroke={checked ? 'var(--bg)' : 'transparent'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </span>
      <span className="ctl-check-label">{label}</span>
    </button>
  );
}
