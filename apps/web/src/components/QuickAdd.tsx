import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { api, wsPath, type TaskStatus, type TaskSummary } from '../api';
import { useActiveActors, useLabels, useWs, useWsMutation } from '../data';
import { errorMessage, newKey, PHONE, useMedia } from '../lib';
import type { QuickKind } from '../quickadd';
import { toast } from '../toast';
import { isMac, isTyping } from '../shortcuts';
import { AvatarStack } from './Avatar';
import { Checkbox, DatePicker } from '../ui/controls';
import { I, Icon } from './icons';
import { AssigneePicker, LabelsPicker, PriorityPicker, ProjectPicker } from './pickers';
import { Popover, usePopover } from '../ui/Popover';
import { useQuickAddHere, useShell } from './Shell';
import { useSmartTitle } from './SmartTitle';

/** What was set from a chip rather than typed. Undefined: not set here. */
type Picked = { assigneeIds: string[]; labels: string[]; projectId?: string | null; priority?: number; dueDate?: string | null };
const nothing: Picked = { assigneeIds: [], labels: [] };

/** Keys the list below moves with (useRowKeys): pressed on a chip here, they stay here. */
const LIST_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Home', 'End', 'j', 'k']);

/**
 * A quick add, for the top of a list: one field, its first line the title and any lines after it (Shift Enter) the description.
 * Details typed into the title (see SmartTitle) show as chips under it, beside the ones picked there. Enter adds the
 * task and stays for the next; ⌘ Enter opens it in the full form; Escape steps out, keeping the draft. At rest it is one
 * line at the top of the list, its text where the rows' status icons are. C focuses it.
 */
export function QuickAdd() {
  const { ws, info } = useWs();
  const shell = useShell();
  const people = useActiveActors(ws).data ?? [];
  const labels = useLabels(ws).data ?? [];
  const st = useSmartTitle({ multiline: true });
  const { parsed, title, description } = st;

  const [picked, setPicked] = useState<Picked>(nothing);
  const [status, setStatus] = useState<TaskStatus>('todo');
  const [review, setReview] = useState(false);
  const [focused, setFocused] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const draftKey = useRef(newKey());
  // A phone has no C key to press.
  const narrow = useMedia(PHONE);

  useQuickAddHere(() => st.input.current?.focus());

  // Typed and picked together. Setting a detail from its chip takes its typed words out of the text, so one typed and
  // still there came later, and wins.
  const assigneeIds = [...new Set([...parsed.assigneeIds, ...picked.assigneeIds])];
  const labelNames = [...new Set([...parsed.labels, ...picked.labels])];
  const projectId = parsed.projectId ?? picked.projectId ?? null;
  const priority = parsed.priority ?? picked.priority ?? 0;
  const dueDate = parsed.dueDate ?? picked.dueDate ?? null;

  const dirty = !!(st.text.trim() || picked.assigneeIds.length || picked.labels.length
    || picked.projectId || picked.priority || picked.dueDate || review || status !== 'todo');
  const open = focused || dirty;

  const reset = () => {
    st.reset(); setPicked(nothing); setStatus('todo'); setReview(false); setError('');
    draftKey.current = newKey();
  };

  // Open while focus or a click is in the box or one of its menus (they open outside it). A click elsewhere, or Tab to
  // something elsewhere, closes it. Safari doesn't focus a button you click, so a blur that goes nowhere doesn't count.
  const within = (el: EventTarget | null) => el instanceof Element && (!!box.current?.contains(el) || !!el.closest('[data-popover], [data-modal]'));
  useEffect(() => {
    if (!focused) return;
    const down = (e: PointerEvent) => { if (!within(e.target)) setFocused(false); };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [focused]);
  const onBlur = (e: FocusEvent) => { if (e.relatedTarget && !within(e.relatedTarget)) setFocused(false); };
  const stepOut = () => { (document.activeElement as HTMLElement | null)?.blur(); setFocused(false); };

  // ---------------------------------------------------------------- chips: set from a picker, or cleared
  const tokensOf = st.tokensOf;
  /** × on a chip: typed words stay in the title as plain text, picked values go. */
  const clear = (kind: QuickKind, field: keyof Picked) => {
    st.ignore(kind);
    setPicked((p) => ({ ...p, [field]: field === 'assigneeIds' || field === 'labels' ? [] : undefined }));
  };

  const create = useWsMutation(ws, async () => {
    const t = await api.post<TaskSummary>(wsPath(ws, '/tasks'), {
      title,
      ...(description ? { description } : {}),
      status,
      priority,
      ...(projectId ? { projectId } : {}),
      ...(assigneeIds.length ? { assigneeIds } : {}),
      ...(labelNames.length ? { labels: labelNames } : {}),
      ...(dueDate ? { dueDate } : {}),
      idempotencyKey: draftKey.current,
    });
    // As in the full form: a criterion only a person can tick, so agents raise a hand instead of closing the task.
    if (review) await api.post(wsPath(ws, `/tasks/${t.ref}/criteria`), { text: `Reviewed by ${info.you.name}`, ownerActorId: 'me' });
    return t;
  });

  const submit = async () => {
    if (create.isPending) return;
    // Only details typed ("@Claude tomorrow"): say what's missing rather than doing nothing.
    if (!title) { if (st.text.trim()) setError('Add a title as well'); return; }
    setError('');
    try {
      const t = await create.mutateAsync(undefined);
      toast(`Created ${t.ref}`);
      reset();
      st.input.current?.focus();
    } catch (e) {
      setError(errorMessage(e, 'Could not create the task'));
    }
  };

  const fullForm = () => {
    // With nothing begun here, the dialog opens as New task does (bringing back a draft it kept, if any).
    shell.newTask(dirty ? {
      draft: {
        ...(title ? { title } : {}), ...(description ? { description } : {}), status, priority, review,
        ...(projectId ? { projectId } : {}), ...(assigneeIds.length ? { assigneeIds } : {}), ...(labelNames.length ? { labels: labelNames } : {}),
        ...(dueDate ? { dueDate } : {}),
      },
    } : {});
    reset();
    setFocused(false);
  };

  // Keys anywhere in the box (the field or a chip): ⌘ Enter opens the full form; Escape steps out, keeping the draft,
  // as the full form does: one key never throws away what was typed.
  const onBoxKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // A chip's menu renders elsewhere but its keys pass through here: they are the menu's.
    if (e.defaultPrevented || !box.current?.contains(e.target as Node) || e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); fullForm(); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stepOut(); return; }
    if (!isTyping(e.target) && LIST_KEYS.has(e.key)) e.stopPropagation();
  };

  const more = usePopover();
  const assignees = assigneeIds.flatMap((id) => people.find((a) => a.id === id) ?? []);
  const colorOf = (name: string) => labels.find((l) => l.name.toLowerCase() === name.toLowerCase())?.color ?? 'var(--text-4)';

  return (
    <div className={`qa${open ? ' open' : ''}`} ref={box} onFocus={() => setFocused(true)} onBlur={onBlur} onKeyDown={onBoxKey}>
      <div className="qa-line">
        {st.field({
          className: 'qa-field', placeholder: 'Add a task', label: 'New task', onEnter: () => void submit(),
          keyshortcuts: narrow ? undefined : 'C', onEdit: () => setError(''),
        })}
        {!open && <kbd className="qa-key hide-sm" aria-hidden="true">C</kbd>}
      </div>

      {open && (
        <div className="qa-bar">
          {/* One row of icons, left; one that holds something shows it, and the row scrolls if they outgrow it. */}
          <div className="chip-row qa-chips" role="group" aria-label="Details">
            <Chip set={!!dueDate} onClear={() => clear('due', 'dueDate')} label="due date" tip="Due date">
              <DatePicker value={dueDate ?? null} label="Due date" placeholder="Due date" className="ctl-chip"
                onChange={(d) => { st.dropTokens(tokensOf('due')); setPicked((p) => ({ ...p, dueDate: d })); }} />
            </Chip>
            <Chip set={assignees.length > 0} onClear={() => clear('assignee', 'assigneeIds')} label="assignees" tip="Assign">
              <AssigneePicker value={assigneeIds} className="ctl-chip" align="start" projectId={projectId}
                onChange={(ids) => {
                  const typed = tokensOf('assignee');
                  st.dropTokens(typed.filter((t) => !ids.includes(t.value)));
                  const kept = typed.filter((t) => ids.includes(t.value)).map((t) => t.value);
                  setPicked((p) => ({ ...p, assigneeIds: ids.filter((id) => !kept.includes(id)) }));
                }}>
                {assignees.length
                  ? <><AvatarStack actors={assignees} size={16} /><span>{assignees.length === 1 ? assignees[0]!.name : `${assignees.length} assignees`}</span></>
                  : <><Icon d={I.people} size={14} color="var(--text-4)" /><span className="ctl-ph">Assign</span></>}
              </AssigneePicker>
            </Chip>
            <Chip set={priority > 0} onClear={() => clear('priority', 'priority')} label="priority" tip="Priority">
              <PriorityPicker value={priority} placeholder="Priority" className="ctl-chip"
                onChange={(v) => { st.dropTokens(tokensOf('priority')); setPicked((p) => ({ ...p, priority: v })); }} />
            </Chip>
            <Chip set={!!projectId} onClear={() => clear('project', 'projectId')} label="project" tip="Project">
              <ProjectPicker value={projectId} placeholder="Project" className="ctl-chip"
                onChange={(id) => { st.dropTokens(tokensOf('project')); setPicked((p) => ({ ...p, projectId: id })); }} />
            </Chip>
            <Chip set={labelNames.length > 0} onClear={() => clear('label', 'labels')} label="labels" tip="Labels">
              <LabelsPicker value={labelNames} className="ctl-chip"
                onChange={(names) => {
                  const typed = tokensOf('label');
                  st.dropTokens(typed.filter((t) => !names.includes(t.value)));
                  const kept = typed.filter((t) => names.includes(t.value)).map((t) => t.value);
                  setPicked((p) => ({ ...p, labels: names.filter((n) => !kept.includes(n)) }));
                }}>
                {labelNames.length
                  ? <>
                    {labelNames.slice(0, 3).map((l) => <span key={l} className="label-pill"><span className="label-dot" style={{ background: colorOf(l) }} aria-hidden="true" />{l}</span>)}
                    {labelNames.length > 3 && <span className="chip-count">+{labelNames.length - 3}</span>}
                  </>
                  : <><Icon d={I.tag} size={14} color="var(--text-4)" /><span className="ctl-ph">Labels</span></>}
              </LabelsPicker>
            </Chip>
            {status === 'backlog' && <Flag label="Backlog" onClear={() => { setStatus('todo'); more.anchor.current?.focus(); }} />}
            {review && <Flag label="Needs my review" onClear={() => { setReview(false); more.anchor.current?.focus(); }} />}
            <button ref={more.anchor} type="button" className="ctl-chip sq" aria-label="More options" title="More options" aria-haspopup="dialog" aria-expanded={more.open} onClick={more.toggle}>
              <Icon d={I.more} size={14} sw={2.2} />
            </button>
            <Popover anchor={more.anchor} open={more.open} onClose={more.close} label="More options" minWidth={260}>
              <div className="qa-menu">
                <Checkbox checked={status === 'backlog'} onChange={(b) => setStatus(b ? 'backlog' : 'todo')} label="Backlog: don’t start it yet" />
                <Checkbox checked={review} onChange={setReview} label="Needs my review before it’s done" />
                <button type="button" className="menu-item" onClick={() => { more.close(); fullForm(); }}>
                  <Icon d={I.compose} size={14} color="var(--text-3)" /><span className="grow">Open the full form</span><span className="hint">{isMac ? '⌘↵' : 'Ctrl ↵'}</span>
                </button>
              </div>
            </Popover>
          </div>
          <button type="button" className="qa-send" aria-label="Add task" title="Add task  ↵" disabled={!title || create.isPending} onClick={() => void submit()}>
            <Icon d={I.arrowUp} size={14} sw={1.8} />
          </button>
        </div>
      )}
      {open && error && <p className="qa-error" role="alert">{error}</p>}
    </div>
  );
}

/**
 * A chip with a × once it holds something: the × clears it, and any words typed for it stay as plain text. Focus goes
 * back to the chip, as the × it was on goes away. Empty, it is just its icon, and `tip` names it on hover.
 */
function Chip({ set, onClear, label, tip, children }: { set: boolean; onClear: () => void; label: string; tip: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  return (
    <span ref={ref} className={`qa-chip${set ? ' set' : ''}`} title={set ? undefined : tip}>
      {children}
      {set && (
        <button type="button" className="qa-x" aria-label={`Clear ${label}`} title={`Clear ${label}`}
          onClick={() => { onClear(); ref.current?.querySelector<HTMLElement>('button')?.focus(); }}>
          <Icon d={I.x} size={10} sw={1.8} />
        </button>
      )}
    </span>
  );
}

/** A choice from the ⋯ menu, shown once made so it isn't forgotten there. × undoes it. */
function Flag({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <span className="qa-chip set">
      <span className="ctl-chip qa-flag">{label}</span>
      <button type="button" className="qa-x" aria-label={`Remove ${label}`} title={`Remove ${label}`} onClick={onClear}><Icon d={I.x} size={10} sw={1.8} /></button>
    </span>
  );
}
