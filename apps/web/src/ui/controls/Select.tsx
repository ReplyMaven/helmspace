import { useId, useLayoutEffect, useState, type KeyboardEvent } from 'react';
import { I, Icon } from '../../components/icons';
import { useActiveOption } from '../../hooks';
import { Popover, revealInPopover, usePopover } from '../Popover';

type Opt<T extends string> = { value: T; label: string; hint?: string };

/** ↓ or ↑ on a closed trigger opens its popover, as on a native select. Says whether it did. */
export function arrowOpens(open: boolean, onOpen: () => void) {
  return (e: KeyboardEvent): boolean => {
    if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.metaKey || e.ctrlKey || e.altKey) return false;
    e.preventDefault();
    onOpen();
    return true;
  };
}

/** The option a letter typed on the closed trigger opens on: the next one after `from` whose label starts with it. */
function matchAfter<T extends string>(options: Opt<T>[], letter: string, from: number) {
  const n = options.length;
  for (let k = 1; k <= n; k++) {
    const o = options[(from + k + n) % n]!;
    if (o.label.toLowerCase().startsWith(letter.toLowerCase())) return o.value;
  }
  return undefined;
}

export function Listbox<T extends string>({ id, label, options, value, onPick, focusOnMount = true, initialKey, onExitUp, className, activeFirst = false }: {
  id: string; label: string; options: Opt<T>[]; value: T | null; onPick: (v: T) => void;
  /** False when a search box above the list keeps focus. */
  focusOnMount?: boolean;
  /** A key typed on the closed trigger: the list opens on the first match. */
  initialKey?: string;
  /** For a filtered list, whose first row is the best match. */
  activeFirst?: boolean;
  /** ArrowUp on the first option, to go back to a search box. */
  onExitUp?: () => void;
  /** Sets the list's height, to scroll on its own under a search box. */
  className?: string;
}) {
  const [start] = useState(() => {
    const selected = options.findIndex((o) => o.value === value);
    const typed = initialKey ? matchAfter(options, initialKey, selected) : undefined;
    return typed ?? (activeFirst || selected < 0 ? options[0]?.value : value ?? undefined);
  });
  const list = useActiveOption({
    items: options, getKey: (o) => o.value, onPick: (o) => onPick(o.value), initialKey: start,
    typeahead: (o) => o.label, moveFocus: true, onExitUp,
  });
  useLayoutEffect(() => {
    if (list.activeId) revealInPopover(document.getElementById(list.activeId), 'center');
  }, []);

  return (
    <div id={id} role="listbox" aria-label={label} className={className ? `ctl-list ${className}` : 'ctl-list'} onKeyDown={list.onKeyDown}>
      {options.map((o, i) => {
        const on = i === list.activeIndex;
        return (
          <div key={o.value} {...list.optionProps(o, i)} aria-selected={o.value === value}
            data-autofocus={focusOnMount && on ? '' : undefined} className={on ? 'ctl-opt active' : 'ctl-opt'}>
            <span className="ctl-opt-text">
              <span className="ctl-opt-label">{o.label}</span>
              {o.hint && <span className="ctl-hint">{o.hint}</span>}
            </span>
            <span className="ctl-opt-check" aria-hidden="true">{o.value === value && <Icon d={I.check} size={14} />}</span>
          </div>
        );
      })}
    </div>
  );
}

export const Chevron = () => <span className="ctl-chev" aria-hidden="true"><Icon d={I.chevDown} size={12} sw={1.5} /></span>;

/**
 * The menu is at least as wide as the trigger and grows to fit its options, up to 360px. `lg` (36px) lines up with
 * fields in a form; `sm` (28px) sits in a row.
 */
export function Select<T extends string>({ value, options, onChange, label, size = 'lg' }: {
  value: T; options: Opt<T>[]; onChange: (v: T) => void; label: string; size?: 'sm' | 'lg';
}) {
  const pop = usePopover();
  const id = useId();
  const [firstKey, setFirstKey] = useState<string | undefined>(undefined);
  const current = options.find((o) => o.value === value);
  const openWith = (key?: string) => { setFirstKey(key); pop.setOpen(true); };
  const arrows = arrowOpens(pop.open, () => openWith());
  const triggerWidth = pop.anchor.current?.offsetWidth ?? 0;
  return (
    <>
      <button ref={pop.anchor} type="button" className={size === 'sm' ? 'ctl-select sm' : 'ctl-select'}
        aria-haspopup="listbox" aria-expanded={pop.open} aria-controls={pop.open ? id : undefined}
        onClick={() => (pop.open ? pop.close() : openWith())}
        onKeyDown={(e) => {
          if (pop.open || arrows(e)) return;
          if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); openWith(e.key); }
        }}>
        <span className="sr">{label}: </span>
        <span className="ctl-val">{current?.label ?? <span className="ctl-ph">Choose…</span>}</span>
        <Chevron />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label={label} role="presentation"
        minWidth={triggerWidth || undefined} maxWidth={Math.max(360, triggerWidth)}>
        <Listbox id={id} label={label} options={options} value={value} initialKey={firstKey}
          onPick={(v) => { pop.close(); if (v !== value) onChange(v); }} />
      </Popover>
    </>
  );
}
