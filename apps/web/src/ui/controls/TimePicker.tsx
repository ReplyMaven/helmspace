import { useId, useMemo, useRef, useState } from 'react';
import { I, Icon } from '../../components/icons';
import { SearchField } from '../fields';
import { MenuEmpty } from '../Menu';
import { Popover, usePopover } from '../Popover';
import { pad } from './dates';
import { arrowOpens, Chevron, Listbox } from './Select';

/** 24-hour, as everywhere else in the app: "9:30", "15:00". */
const timeLabel = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? `${Number(m[1])}:${m[2]}` : hhmm;
};

/** Reads "9", "930", "9:30", "9.30pm", "21:45", "12a" into HH:MM, or null. */
function parseTime(input: string): string | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, '');
  const m = /^(\d{1,2})(?:[:.h]?(\d{2}))?(a|am|p|pm)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ap = m[3]?.[0];
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === 'a') h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
  } else if (h > 23) return null;
  return `${pad(h)}:${pad(min)}`;
}

const SLOTS: string[] = Array.from({ length: 96 }, (_, i) => `${pad(Math.floor(i / 4))}:${pad((i % 4) * 15)}`);

/** 15-minute slots; typing sets any minute, and the time the text reads as comes first. Value is HH:MM (24h). */
export function TimePicker({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const pop = usePopover();
  const id = useId();
  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const listWrap = useRef<HTMLDivElement>(null);
  const close = () => { pop.close(); setQ(''); };
  const pick = (v: string) => { close(); if (v !== value) onChange(v); };

  const parsed = parseTime(q);
  const options = useMemo(() => {
    const all = SLOTS.map((s) => ({ value: s, label: timeLabel(s) }));
    if (value && !SLOTS.includes(value) && /^\d{2}:\d{2}$/.test(value)) {
      all.push({ value, label: timeLabel(value) });
      all.sort((a, b) => a.value.localeCompare(b.value));
    }
    if (!q.trim()) return all;
    // Digits only, so "930", "9:30" and "9.30" all find 9:30 (and 19:30 after it).
    const digits = (t: string) => t.replace(/\D/g, '');
    const nq = digits(q);
    // "2:30pm" names one time; "230" could be 2:30, 12:30 or 23:00, so it lists those after the best guess.
    const exact = parsed && /[ap]/i.test(q);
    const hits = nq && !exact ? all.filter((o) => o.value !== parsed && (digits(o.label).includes(nq) || digits(o.value).includes(nq))) : [];
    return parsed ? [{ value: parsed, label: timeLabel(parsed) }, ...hits] : hits;
  }, [q, parsed, value]);

  return (
    <>
      <button ref={pop.anchor} type="button" className="ctl-select"
        aria-haspopup="dialog" aria-expanded={pop.open}
        onClick={() => (pop.open ? close() : pop.setOpen(true))}
        onKeyDown={arrowOpens(pop.open, () => pop.setOpen(true))}>
        <span className="sr">{label}: </span>
        <span className="ctl-glyph" aria-hidden="true"><Icon d={I.clock} size={14} /></span>
        <span className="ctl-val">{value ? timeLabel(value) : <span className="ctl-ph">Time</span>}</span>
        <Chevron />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={close} label={label} width={200}>
        <SearchField icon={I.clock} label="Type a time" placeholder="Type a time…" value={q} onChange={setQ} inputRef={inputRef} autoFocus
          aria-controls={options.length ? id : undefined}
          onEnter={() => { const v = parsed ?? options[0]?.value; if (v) pick(v); }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown') return;
            e.preventDefault();
            listWrap.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus();
          }} />
        <div ref={listWrap}>
          {options.length
            ? <Listbox key={q} id={id} label={label} options={options} value={value || null} onPick={pick} focusOnMount={false} activeFirst={!!q.trim()}
                className="ctl-time-list" onExitUp={() => inputRef.current?.focus()} />
            : <MenuEmpty>Type a time like 9:30 or 16:00.</MenuEmpty>}
        </div>
      </Popover>
    </>
  );
}
