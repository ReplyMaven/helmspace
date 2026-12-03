import type { CSSProperties } from 'react';
import { Button, IconButton, Popover, usePopover } from '../ui';

export const SWATCHES = ['#7DD3FC', '#C4B5FD', '#F9A8D4', '#86EFAC', '#FBBF24', '#FDBA74', '#93C5FD', '#D4D4D8'];
export const SWATCH_NAMES: Record<string, string> = {
  '#7DD3FC': 'Sky', '#C4B5FD': 'Violet', '#F9A8D4': 'Pink', '#86EFAC': 'Green', '#FBBF24': 'Amber', '#FDBA74': 'Orange', '#93C5FD': 'Blue', '#D4D4D8': 'Gray',
};

/** The colours to pick from, as round swatches; the picked one wears a ring. A project's icon and a label share them. */
export function Swatches({ value, onPick }: { value: string; onPick: (c: string) => void }) {
  return (
    <div className="cp-swatches" role="group" aria-label="Color">
      {SWATCHES.map((c) => (
        <button key={c} type="button" className="cp-swatch" aria-label={SWATCH_NAMES[c] ?? c} title={SWATCH_NAMES[c]} aria-pressed={c === value}
          style={{ '--swatch': c } as CSSProperties} onClick={() => onPick(c)} />
      ))}
    </div>
  );
}

/** A label's color: a dot that opens the swatches. `large` sits beside a 36px field. */
export function ColorPicker({ value, onChange, large, name }: { value: string; onChange: (c: string) => void; large?: boolean; name?: string }) {
  const pop = usePopover();
  const label = name ? `Color of ${name}` : 'Color';
  const dot = <span className="cp-dot" style={{ '--swatch': value } as CSSProperties} />;
  const trigger = { ref: pop.anchor, 'aria-haspopup': 'dialog' as const, 'aria-expanded': pop.open, onClick: pop.toggle };
  return (
    <>
      {large
        ? <Button {...trigger} size="lg" className="cp-btn" aria-label={label}>{dot}</Button>
        : <IconButton {...trigger} label={label} title={false} icon={dot} />}
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Color" width={136} minWidth={136}>
        <Swatches value={value} onPick={(c) => { onChange(c); pop.close(); }} />
      </Popover>
    </>
  );
}
