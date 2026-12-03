import type { ReactNode } from 'react';

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className="ctl-check"
      onClick={() => onChange(!checked)}
      // Space toggles (native button behavior); Enter belongs to the surrounding form.
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) e.preventDefault(); }}>
      <span className="ctl-box" aria-hidden="true">
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none"><path d="M3.5 8.5l3 3 6-7" stroke={checked ? 'var(--bg)' : 'transparent'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </span>
      <span className="ctl-check-label">{label}</span>
    </button>
  );
}
