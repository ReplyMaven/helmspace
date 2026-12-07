import { useState, type CSSProperties } from 'react';
import { Button, IconButton, Popover, TextInput, usePopover } from '../ui';

/** The colours offered, around the wheel and then the neutrals: four to a row in a label's picker. */
export const SWATCH = {
  Red: '#FCA5A5', Orange: '#FDBA74', Amber: '#FBBF24', Yellow: '#FDE047',
  Lime: '#BEF264', Green: '#86EFAC', Teal: '#5EEAD4', Cyan: '#67E8F9',
  Sky: '#7DD3FC', Blue: '#93C5FD', Indigo: '#A5B4FC', Violet: '#C4B5FD',
  Fuchsia: '#F0ABFC', Pink: '#F9A8D4', Sand: '#D9B99B', Gray: '#D4D4D8',
} as const;
export const SWATCHES: string[] = Object.values(SWATCH);
export const SWATCH_NAMES: Record<string, string> = Object.fromEntries(Object.entries(SWATCH).map(([name, c]) => [c, name]));

/** A colour as typed, as it is stored: "#RRGGBB". "7dd3fc", "#7DD3FC" and "#7df" all count; anything else is null. */
export function hexColor(typed: string): string | null {
  const h = typed.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(h)) return `#${[...h].map((c) => c + c).join('')}`.toUpperCase();
  return /^[0-9a-f]{6}$/i.test(h) ? `#${h}`.toUpperCase() : null;
}

/**
 * The colours to pick from, as round swatches; the picked one wears a ring. A project's icon and a label share them.
 * `takeFocus`: focus starts on the picked one (the first, for a colour that is not among them) when its popover opens.
 */
export function Swatches({ value, onPick, takeFocus }: { value: string; onPick: (c: string) => void; takeFocus?: boolean }) {
  const start = SWATCHES.includes(value) ? value : SWATCHES[0];
  return (
    <div className="cp-swatches" role="group" aria-label="Color">
      {SWATCHES.map((c) => (
        <button key={c} type="button" className="cp-swatch" aria-label={SWATCH_NAMES[c] ?? c} title={SWATCH_NAMES[c]} aria-pressed={c === value}
          data-autofocus={takeFocus && c === start ? '' : undefined} style={{ '--swatch': c } as CSSProperties} onClick={() => onPick(c)} />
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
        <Swatches value={value} takeFocus onPick={(c) => { onChange(c); pop.close(); }} />
        <CustomColor value={value} onPick={(c) => { onChange(c); pop.close(); }} />
      </Popover>
    </>
  );
}

/** Any other colour, by its hex code: Enter takes it. It starts as the current colour, so that can be copied or nudged. */
function CustomColor({ value, onPick }: { value: string; onPick: (c: string) => void }) {
  const [typed, setTyped] = useState(value.startsWith('#') ? value : '');
  const color = hexColor(typed);
  // Not a form of its own: the picker can sit inside one (adding a label), and Enter here must not submit that.
  return (
    <div className="cp-custom">
      <TextInput variant="filled" mono aria-label="Custom color, as a hex code" placeholder="#7DD3FC" maxLength={7} spellCheck={false} autoComplete="off"
        value={typed} onChange={(e) => setTyped(e.target.value)} invalid={!!typed.trim() && !color}
        onKeyDown={(e) => { if (e.key !== 'Enter') return; e.preventDefault(); e.stopPropagation(); if (color) onPick(color); }} />
    </div>
  );
}
