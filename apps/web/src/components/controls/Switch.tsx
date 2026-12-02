/** `showLabel` puts the label next to the track instead of only naming it for screen readers. */
export function Switch({ label, on, onChange, disabled, showLabel, className }: {
  label: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean; showLabel?: boolean; className?: string;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={showLabel ? undefined : label} className={className ? `switch ${className}` : 'switch'}
      disabled={disabled} onClick={() => onChange(!on)}>
      {showLabel && label}
      <span className="track" aria-hidden="true"><span className="knob" /></span>
    </button>
  );
}
