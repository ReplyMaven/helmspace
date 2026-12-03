import { Popover, usePopover } from '../ui/Popover';

export const SWATCHES = ['#7DD3FC', '#C4B5FD', '#F9A8D4', '#86EFAC', '#FBBF24', '#FDBA74', '#93C5FD', '#D4D4D8'];
export const SWATCH_NAMES: Record<string, string> = {
  '#7DD3FC': 'Sky', '#C4B5FD': 'Violet', '#F9A8D4': 'Pink', '#86EFAC': 'Green', '#FBBF24': 'Amber', '#FDBA74': 'Orange', '#93C5FD': 'Blue', '#D4D4D8': 'Gray',
};

/** A label's color: a dot that opens the swatch grid. */
export function ColorPicker({ value, onChange, large, name }: { value: string; onChange: (c: string) => void; large?: boolean; name?: string }) {
  const pop = usePopover();
  return (
    <>
      <button ref={pop.anchor} type="button" className={large ? 'btn btn-secondary swatch-btn' : 's-more'} aria-label={name ? `Color of ${name}` : 'Color'} aria-haspopup="dialog" aria-expanded={pop.open} onClick={pop.toggle}>
        <span style={{ width: 10, height: 10, borderRadius: '50%', background: value }} />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Color" width={180}>
        <div className="swatch-grid">
          {SWATCHES.map((c) => (
            <button key={c} type="button" aria-label={SWATCH_NAMES[c] ?? c} aria-pressed={c === value} onClick={() => { onChange(c); pop.close(); }}
              title={SWATCH_NAMES[c]} className="swatch" style={{ background: c }} />
          ))}
        </div>
      </Popover>
    </>
  );
}
