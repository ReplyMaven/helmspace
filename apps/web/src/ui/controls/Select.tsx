import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { I, Icon } from '../../components/icons';
import { Popover, revealInPopover, usePopover } from '../Popover';

type Opt<T extends string> = { value: T; label: string; hint?: string };

/** Letters typed within half a second build one query. */
function useTypeahead(seed = '') {
  const buf = useRef(seed.toLowerCase());
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (buf.current) timer.current = window.setTimeout(() => { buf.current = ''; }, 500);
    return () => window.clearTimeout(timer.current);
  }, []);
  return (key: string) => {
    window.clearTimeout(timer.current);
    buf.current += key.toLowerCase();
    timer.current = window.setTimeout(() => { buf.current = ''; }, 500);
    return buf.current;
  };
}

function findByPrefix<T extends string>(options: Opt<T>[], query: string, from: number) {
  const n = options.length;
  // A repeated single letter cycles through matches; a longer query refines from the current one.
  const start = query.length === 1 ? from + 1 : from;
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    if (options[i]!.label.toLowerCase().startsWith(query)) return i;
  }
  return -1;
}

export function Listbox<T extends string>({ id, label, options, value, onPick, focusOnMount = true, initialKey, onEscapeUp, maxHeight, activeFirst = false }: {
  id: string; label: string; options: Opt<T>[]; value: T | null; onPick: (v: T) => void;
  /** False when a search box above the list keeps focus. */
  focusOnMount?: boolean;
  /** A key typed on the closed trigger: the list opens on the first match. */
  initialKey?: string;
  /** For a filtered list, whose first row is the best match. */
  activeFirst?: boolean;
  /** ArrowUp on the first option, to go back to a search box. */
  onEscapeUp?: () => void;
  /** Lets the list scroll on its own, under a search box. */
  maxHeight?: number | string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const typeahead = useTypeahead(initialKey);
  const selected = options.findIndex((o) => o.value === value);
  const [active, setActive] = useState(() => {
    if (initialKey) {
      const i = findByPrefix(options, initialKey.toLowerCase(), selected);
      if (i >= 0) return i;
    }
    return activeFirst ? 0 : Math.max(selected, 0);
  });
  const clamped = Math.min(active, Math.max(options.length - 1, 0));

  const optEl = (i: number) => ref.current?.querySelector<HTMLElement>(`[data-index="${i}"]`) ?? null;
  useLayoutEffect(() => {
    revealInPopover(optEl(clamped), 'center');
  }, []);

  const move = (i: number) => {
    if (!options.length) return;
    const next = Math.max(0, Math.min(options.length - 1, i));
    setActive(next);
    revealInPopover(optEl(next));
    optEl(next)?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const k = e.key;
    if (k === 'ArrowDown') { e.preventDefault(); move(clamped + 1); }
    else if (k === 'ArrowUp') {
      e.preventDefault();
      if (clamped === 0 && onEscapeUp) onEscapeUp();
      else move(clamped - 1);
    }
    else if (k === 'Home') { e.preventDefault(); move(0); }
    else if (k === 'End') { e.preventDefault(); move(options.length - 1); }
    else if (k === 'PageDown') { e.preventDefault(); move(clamped + 8); }
    else if (k === 'PageUp') { e.preventDefault(); move(clamped - 8); }
    else if (k === 'Enter' || k === ' ') {
      e.preventDefault();
      const o = options[clamped];
      if (o) onPick(o.value);
    }
    else if (k.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const i = findByPrefix(options, typeahead(k), clamped);
      if (i >= 0) { e.preventDefault(); move(i); }
    }
  };

  return (
    <div ref={ref} id={id} role="listbox" aria-label={label} className="ctl-list" style={maxHeight ? { maxHeight, overflowY: 'auto' } : undefined} onKeyDown={onKeyDown}>
      {options.map((o, i) => (
        <div key={o.value} id={`${id}-${i}`} data-index={i} role="option" aria-selected={o.value === value} tabIndex={i === clamped ? 0 : -1}
          data-autofocus={focusOnMount && i === clamped ? '' : undefined}
          className={`ctl-opt${i === clamped ? ' active' : ''}`}
          onMouseMove={() => { if (i !== clamped) setActive(i); }}
          onClick={() => onPick(o.value)}>
          <span className="ctl-opt-text">
            <span className="ctl-opt-label">{o.label}</span>
            {o.hint && <span className="ctl-hint">{o.hint}</span>}
          </span>
          <span className="ctl-opt-check" aria-hidden="true">{o.value === value && <Icon d={I.check} size={14} color="var(--text-3)" />}</span>
        </div>
      ))}
    </div>
  );
}

export const Chevron = () => <Icon d={I.chevDown} size={12} sw={1.5} color="var(--text-4)" />;

/** The menu is at least as wide as the trigger and grows to fit its options, up to 360px. */
export function Select<T extends string>({ value, options, onChange, label, size = 'md' }: {
  value: T; options: Opt<T>[]; onChange: (v: T) => void; label: string; size?: 'sm' | 'md';
}) {
  const pop = usePopover();
  const id = useId();
  const [firstKey, setFirstKey] = useState<string | undefined>(undefined);
  const current = options.find((o) => o.value === value);
  const openWith = (key?: string) => { setFirstKey(key); pop.setOpen(true); };
  const triggerWidth = pop.anchor.current?.offsetWidth ?? 0;
  return (
    <>
      <button ref={pop.anchor} type="button" className={`ctl-select ${size}`}
        aria-haspopup="listbox" aria-expanded={pop.open} aria-controls={pop.open ? id : undefined}
        onClick={() => (pop.open ? pop.close() : openWith())}
        onKeyDown={(e) => {
          if (pop.open) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openWith(); }
          else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); openWith(e.key); }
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
