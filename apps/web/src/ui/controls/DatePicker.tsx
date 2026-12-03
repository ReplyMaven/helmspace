import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { shortDate } from '../../lib';
import { shortcutAttrs, type ShortcutName } from '../../shortcuts';
import { I, Icon } from '../../components/icons';
import { IconButton } from '../Button';
import { MenuSep } from '../Menu';
import { Popover, usePopover } from '../Popover';
import { arrowOpens } from './Select';
import { addDays, addMonths, isoOf, longDay, toDate, todayIso, validIso, weekStartDay } from './dates';

export function Calendar({ value, onPick, onClear }: { value: string | null; onPick: (iso: string) => void; onClear: () => void }) {
  const today = todayIso();
  const [focused, setFocused] = useState(() => (validIso(value) ? value : today));
  const gridRef = useRef<HTMLTableElement>(null);
  const focusPending = useRef(false);
  const start = useMemo(weekStartDay, []);
  const fd = toDate(focused);
  const year = fd.getFullYear();
  const month = fd.getMonth();
  const title = new Date(year, month, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  // Six weeks starting on the locale's first weekday on or before the 1st.
  const weeks = useMemo(() => {
    const first = new Date(year, month, 1);
    const lead = (first.getDay() - start + 7) % 7;
    const cells: string[] = [];
    for (let i = 0; i < 42; i++) cells.push(isoOf(new Date(year, month, 1 - lead + i)));
    return Array.from({ length: 6 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
  }, [year, month, start]);
  const weekdays = useMemo(() => Array.from({ length: 7 }, (_, i) => {
    const d = new Date(2024, 0, 7 + ((start + i) % 7)); // 7 Jan 2024 was a Sunday
    return { short: d.toLocaleDateString(undefined, { weekday: 'short' }), long: d.toLocaleDateString(undefined, { weekday: 'long' }) };
  }), [start]);

  // Keyboard moves focus with the date; clicks and paging do not.
  useEffect(() => {
    if (!focusPending.current) return;
    focusPending.current = false;
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${focused}"]`)?.focus({ preventScroll: true });
  }, [focused]);
  const go = (iso: string) => { focusPending.current = true; setFocused(iso); };

  const onGridKey = (e: KeyboardEvent<HTMLTableElement>) => {
    const dow = (toDate(focused).getDay() - start + 7) % 7;
    const map: Record<string, () => string> = {
      ArrowLeft: () => addDays(focused, -1),
      ArrowRight: () => addDays(focused, 1),
      ArrowUp: () => addDays(focused, -7),
      ArrowDown: () => addDays(focused, 7),
      Home: () => addDays(focused, -dow),
      End: () => addDays(focused, 6 - dow),
      PageUp: () => addMonths(focused, e.shiftKey ? -12 : -1),
      PageDown: () => addMonths(focused, e.shiftKey ? 12 : 1),
    };
    const f = map[e.key];
    if (f) { e.preventDefault(); go(f()); return; }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(focused); }
  };

  const nextWeek = addDays(today, 7 - ((toDate(today).getDay() - start + 7) % 7));
  const weekday = (iso: string) => toDate(iso).toLocaleDateString(undefined, { weekday: 'short' });
  const quick: { label: string; iso: string; hint: string }[] = [
    { label: 'Today', iso: today, hint: weekday(today) },
    { label: 'Tomorrow', iso: addDays(today, 1), hint: weekday(addDays(today, 1)) },
    { label: 'Next week', iso: nextWeek, hint: `${weekday(nextWeek)}, ${shortDate(nextWeek)}` },
  ];

  return (
    <div className="ctl-cal">
      <div role="group" aria-label="Quick dates">
        {quick.map((q) => (
          <button key={q.label} type="button" className="ctl-opt" onClick={() => onPick(q.iso)}>
            <span className="ctl-opt-label">{q.label}</span>
            <span className="ctl-hint">{q.hint}</span>
          </button>
        ))}
        {value && (
          <button type="button" className="ctl-opt" onClick={onClear}>
            <span className="ctl-opt-label">Clear</span>
            <span className="ctl-opt-check" aria-hidden="true"><Icon d={I.x} size={12} /></span>
          </button>
        )}
      </div>
      <MenuSep />
      <div className="ctl-cal-head">
        <span className="ctl-cal-title" aria-live="polite">{title}</span>
        <IconButton label="Previous month" icon={I.back} size="md" iconSize={14} onClick={() => setFocused(addMonths(focused, -1))} />
        <IconButton label="Next month" icon={I.chevRight} size="md" iconSize={14} onClick={() => setFocused(addMonths(focused, 1))} />
      </div>
      <table ref={gridRef} role="grid" aria-label={title} onKeyDown={onGridKey}>
        <thead>
          <tr>{weekdays.map((w) => <th key={w.long} scope="col" abbr={w.long}>{w.short}</th>)}</tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((iso) => {
                const d = toDate(iso);
                const sel = iso === value;
                const cls = ['ctl-day', d.getMonth() !== month && 'out', iso === today && 'today', sel && 'sel'].filter(Boolean).join(' ');
                return (
                  <td key={iso} aria-selected={sel}>
                    <button type="button" className={cls} data-date={iso} tabIndex={iso === focused ? 0 : -1}
                      data-autofocus={iso === focused ? '' : undefined}
                      aria-label={longDay(iso)} aria-current={iso === today ? 'date' : undefined}
                      onClick={() => onPick(iso)} onFocus={() => { if (iso !== focused) setFocused(iso); }}>
                      {d.toLocaleDateString(undefined, { day: 'numeric' })}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The calendar on its own, for a trigger that is not a DatePicker button (a list row a shortcut opened it from). */
export function DateMenu({ value, onChange, label, anchor, returnFocus, open, onClose, align = 'auto' }: {
  value: string | null; onChange: (v: string | null) => void; label: string;
  anchor: RefObject<HTMLElement | null>; returnFocus?: RefObject<HTMLElement | null>; open: boolean; onClose: () => void; align?: 'start' | 'end' | 'auto';
}) {
  const v = validIso(value) ? value : null;
  const done = (next: string | null) => {
    onClose();
    if (next !== v) onChange(next);
  };
  return (
    <Popover anchor={anchor} returnFocus={returnFocus} open={open} onClose={onClose} label={label} tabCycle align={align}>
      <Calendar value={v} onPick={(iso) => done(iso)} onClear={() => done(null)} />
    </Popover>
  );
}

/** A YYYY-MM-DD value, or null. `prefix` reads as "Due Mar 30". */
export function DatePicker({ value, onChange, label, placeholder, className = 'chip btnlike', prefix, shortcut }: {
  value: string | null; onChange: (v: string | null) => void; label: string; placeholder?: string;
  className?: string; prefix?: string; shortcut?: ShortcutName;
}) {
  const pop = usePopover();
  const v = validIso(value) ? value : null;
  const arrows = arrowOpens(pop.open, () => pop.setOpen(true));
  return (
    <>
      <button ref={pop.anchor} type="button" className={className}
        aria-haspopup="dialog" aria-expanded={pop.open} aria-label={`${label}: ${v ? longDay(v) : 'not set'}`}
        {...shortcutAttrs(shortcut)}
        onClick={pop.toggle}
        onKeyDown={arrows}>
        <span className={v ? 'ctl-glyph set' : 'ctl-glyph'} aria-hidden="true"><Icon d={I.calendar} size={14} /></span>
        {v ? <span>{prefix ? `${prefix} ` : ''}{shortDate(v)}</span> : <span className="ctl-ph">{placeholder ?? label}</span>}
      </button>
      <DateMenu anchor={pop.anchor} open={pop.open} onClose={pop.close} value={v} onChange={onChange} label={label} />
    </>
  );
}
