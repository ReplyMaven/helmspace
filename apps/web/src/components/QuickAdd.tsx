import { useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { TaskStatus } from '../api';
import { keyHandler, useDismiss } from '../hooks';
import { PHONE, useMedia } from '../lib';
import type { QuickKind } from '../quickadd';
import { isTyping } from '../shortcuts';
import { toast } from '../toast';
import { Button, Chip, DatePicker, ErrorText, Kbd, MenuItem, MenuList, Popover, RemoveButton, usePopover } from '../ui';
import { I, Icon } from './icons';
import { useCreateTask } from './NewTask';
import { AssigneePicker, LabelsPicker, PriorityPicker, ProjectPicker, useInsiders } from './pickers';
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
  const shell = useShell();
  const insiders = useInsiders();
  const st = useSmartTitle({ multiline: true });
  const { parsed, title, description } = st;

  const [picked, setPicked] = useState<Picked>(nothing);
  const [status, setStatus] = useState<TaskStatus>('todo');
  const [review, setReview] = useState(false);
  const [focused, setFocused] = useState(false);
  const box = useRef<HTMLDivElement>(null);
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

  const create = useCreateTask(() => ({ title, description, status, priority, projectId, assigneeIds, labels: labelNames, dueDate, review }), (t) => {
    toast(`Created ${t.ref}`);
    reset();
    st.input.current?.focus();
  });
  const reset = () => {
    st.reset(); setPicked(nothing); setStatus('todo'); setReview(false); create.clearError();
  };

  // Open while focus or a click is in the box or one of its menus (they open outside it). A click elsewhere, or Tab to
  // something elsewhere, closes it. Safari doesn't focus a button you click, so a blur that goes nowhere doesn't count.
  useDismiss(box, () => setFocused(false), { enabled: focused });
  const onBlur = (e: FocusEvent) => {
    const to = e.relatedTarget;
    if (to instanceof Element && !box.current?.contains(to) && !to.closest('[data-popover], [data-modal]')) setFocused(false);
  };
  const stepOut = () => { (document.activeElement as HTMLElement | null)?.blur(); setFocused(false); };

  // ---------------------------------------------------------------- chips: set from a picker, or cleared
  const tokensOf = st.tokensOf;
  /** × on a chip: typed words stay in the title as plain text, picked values go. */
  const clear = (kind: QuickKind, field: keyof Picked) => {
    st.ignore(kind);
    setPicked((p) => ({ ...p, [field]: field === 'assigneeIds' || field === 'labels' ? [] : undefined }));
  };

  const submit = () => {
    if (create.busy) return;
    // Only details typed ("@Claude tomorrow"): say what's missing rather than doing nothing.
    if (!title) { if (st.text.trim()) create.setError('Add a title as well'); return; }
    void create.submit();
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
  const keys = keyHandler<HTMLDivElement>({ modEnter: fullForm, escape: stepOut, stopEscape: true });
  const onBoxKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // A chip's menu renders elsewhere but its keys pass through here: they are the menu's.
    if (e.defaultPrevented || !box.current?.contains(e.target as Node)) return;
    keys(e);
    if (!e.defaultPrevented && !isTyping(e.target) && LIST_KEYS.has(e.key)) e.stopPropagation();
  };

  const more = usePopover();
  const toMore = () => more.anchor.current?.focus();

  return (
    <div className={`qa${open ? ' open' : ''}`} ref={box} onFocus={() => setFocused(true)} onBlur={onBlur} onKeyDown={onBoxKey}>
      <div className="qa-line">
        {st.field({
          className: 'qa-field', placeholder: 'Add a task', label: 'New task', onEnter: submit,
          keyshortcuts: narrow ? undefined : 'C', onEdit: create.clearError,
        })}
        {!open && <span className="qa-key hide-sm"><Kbd shortcut="newTask" /></span>}
      </div>

      {open && (
        <div className="qa-bar">
          {/* One row of icons, left; one that holds something shows it, and the row scrolls if they outgrow it. */}
          <div className="chip-row qa-chips" role="group" aria-label="Details">
            <Detail set={!!dueDate} onClear={() => clear('due', 'dueDate')} label="due date" tip="Due date">
              <DatePicker value={dueDate ?? null} label="Due date" placeholder="Due date"
                onChange={(d) => { st.dropTokens(tokensOf('due')); setPicked((p) => ({ ...p, dueDate: d })); }} />
            </Detail>
            <Detail set={assigneeIds.length > 0} onClear={() => clear('assignee', 'assigneeIds')} label="assignees" tip="Assign">
              <AssigneePicker value={assigneeIds} className="chip btnlike" align="start" projectId={projectId}
                onChange={(ids) => {
                  const typed = tokensOf('assignee');
                  st.dropTokens(typed.filter((t) => !ids.includes(t.value)));
                  const kept = typed.filter((t) => ids.includes(t.value)).map((t) => t.value);
                  setPicked((p) => ({ ...p, assigneeIds: ids.filter((id) => !kept.includes(id)) }));
                }} />
            </Detail>
            <Detail set={priority > 0} onClear={() => clear('priority', 'priority')} label="priority" tip="Priority">
              <PriorityPicker value={priority} placeholder="Priority"
                onChange={(v) => { st.dropTokens(tokensOf('priority')); setPicked((p) => ({ ...p, priority: v })); }} />
            </Detail>
            <Detail set={!!projectId} onClear={() => clear('project', 'projectId')} label="project" tip="Project">
              <ProjectPicker value={projectId} placeholder="Project"
                onChange={(id) => {
                  // Into a private project: whoever could not see it is taken off, typed or picked.
                  const inside = insiders(id, assigneeIds);
                  st.dropTokens([...tokensOf('project'), ...tokensOf('assignee').filter((t) => !inside.includes(t.value))]);
                  setPicked((p) => ({ ...p, projectId: id, assigneeIds: p.assigneeIds.filter((a) => inside.includes(a)) }));
                }} />
            </Detail>
            <Detail set={labelNames.length > 0} onClear={() => clear('label', 'labels')} label="labels" tip="Labels">
              <LabelsPicker value={labelNames}
                onChange={(names) => {
                  const typed = tokensOf('label');
                  st.dropTokens(typed.filter((t) => !names.includes(t.value)));
                  const kept = typed.filter((t) => names.includes(t.value)).map((t) => t.value);
                  setPicked((p) => ({ ...p, labels: names.filter((n) => !kept.includes(n)) }));
                }} />
            </Detail>
            {/* Choices from the ⋯ menu show once made, so they aren't forgotten there. */}
            {status === 'backlog' && <Detail set onClear={() => { setStatus('todo'); toMore(); }} label="Backlog"><Chip>Backlog</Chip></Detail>}
            {review && <Detail set onClear={() => { setReview(false); toMore(); }} label="Needs my review"><Chip>Needs my review</Chip></Detail>}
            <Chip ref={more.anchor} className="qa-more" aria-label="More options" title="More options" aria-haspopup="menu" aria-expanded={more.open} onClick={more.toggle}>
              <Icon d={I.more} size={14} sw={2.2} />
            </Chip>
            <Popover anchor={more.anchor} open={more.open} onClose={more.close} label="More options" role="presentation" minWidth={260}>
              <MenuList label="More options">
                <MenuItem label="Backlog: don’t start it yet" checked={status === 'backlog'} onSelect={() => setStatus(status === 'backlog' ? 'todo' : 'backlog')} />
                <MenuItem label="Needs my review before it’s done" checked={review} onSelect={() => setReview(!review)} />
                <MenuItem icon={I.compose} label="Open the full form" kbd="send" onSelect={() => { more.close(); fullForm(); }} />
              </MenuList>
            </Popover>
          </div>
          <Button variant="primary" className="qa-send" icon={I.arrowUp} aria-label="Add task" title="Add task  ↵" disabled={!title || create.busy} onClick={submit} />
        </div>
      )}
      {open && create.error && <ErrorText className="qa-error">{create.error}</ErrorText>}
    </div>
  );
}

/**
 * A detail's chip, with a × once it holds something: the × clears it, and any words typed for it stay as plain text.
 * Focus goes back to the chip, as the × it was on goes away. Empty, it is just its icon, and `tip` names it on hover.
 */
function Detail({ set, onClear, label, tip, children }: { set: boolean; onClear: () => void; label: string; tip?: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  return (
    <span ref={ref} className={set ? 'qa-chip set' : 'qa-chip'} title={set ? undefined : tip}>
      {children}
      {set && (
        <RemoveButton className="qa-x" label={`Clear ${label}`}
          onClick={() => { const chip = ref.current?.querySelector<HTMLElement>('button:not(.qa-x)'); onClear(); chip?.focus(); }} />
      )}
    </span>
  );
}
