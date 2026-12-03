import { useState, type ReactNode } from 'react';
import { shortDate } from '../../lib';
import { MenuSep } from '../Menu';
import { Popover, usePopover } from '../Popover';
import { Calendar } from './DatePicker';
import { arrowOpens } from './Select';
import { longDay, validIso } from './dates';

export interface DateRange { start: string | null; target: string | null }
type Edge = keyof DateRange;

/**
 * Start and target dates (YYYY-MM-DD or null) in one popover: pick the start, then the target.
 * A start after the target (or a target before the start) clears the other end.
 */
const label = 'Dates';

export function DateRangePicker({ value, onChange, className, children }: {
  value: DateRange; onChange: (v: DateRange) => void; className: string; children: ReactNode;
}) {
  const pop = usePopover();
  const start = validIso(value.start) ? value.start : null;
  const target = validIso(value.target) ? value.target : null;
  const [edge, setEdge] = useState<Edge>('target');
  const open = () => {
    if (!pop.open) setEdge(start || target ? 'target' : 'start');
    pop.toggle();
  };
  const done = () => pop.close();
  const arrows = arrowOpens(pop.open, open);
  const save = (next: DateRange) => { if (next.start !== start || next.target !== target) onChange(next); };
  const pick = (iso: string | null) => {
    if (edge === 'start') {
      save({ start: iso, target: iso && target && target < iso ? null : target });
      if (iso) setEdge('target');
      return;
    }
    save({ start: iso && start && start > iso ? null : start, target: iso });
    done();
  };
  const said = (v: string | null) => (v ? longDay(v) : 'not set');
  const tab = (e: Edge, text: string, v: string | null) => (
    <button key={e} type="button" role="tab" aria-selected={edge === e} className={`ctl-opt${edge === e ? ' active' : ''}`} onClick={() => setEdge(e)}>
      <span className="ctl-opt-label">{text}</span>
      <span className="ctl-hint">{v ? shortDate(v) : '–'}</span>
    </button>
  );
  return (
    <>
      <button ref={pop.anchor} type="button" className={className} aria-haspopup="dialog" aria-expanded={pop.open}
        aria-label={`${label}: start ${said(start)}, target ${said(target)}`} onClick={open}
        onKeyDown={arrows}>
        {children}
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label={label} tabCycle align="start">
        <div className="ctl-range" role="tablist" aria-label={label}>
          {tab('start', 'Start', start)}
          {tab('target', 'Target', target)}
        </div>
        <MenuSep />
        <Calendar key={edge} value={edge === 'start' ? start : target} onPick={pick} onClear={() => pick(null)} />
      </Popover>
    </>
  );
}
