import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, wsPath, type TaskStatus, type TaskSummary } from '../api';
import { keys, useWs } from '../data';
import { keyHandler, useAsyncForm, useFocusAfterRemove } from '../hooks';
import { newKey, PHONE, useMedia } from '../lib';
import { toast } from '../toast';
import { Button, Checkbox, DatePicker, Dialog, DocBody, ErrorText, RemovableChip } from '../ui';
import { AddRow, CriteriaList, CriterionRow } from './Criteria';
import { I, Icon } from './icons';
import { AssigneePicker, LabelsPicker, PriorityPicker, ProjectPicker, StatusPicker, useInsiders } from './pickers';
import { useSmartTitle } from './SmartTitle';

/**
 * Where a new task goes. `parentRef` names the parent in the dialog ("Sub-task of ENC-7"); pass it with `parentTaskId`.
 * `draft` is a task already begun (the quick add's, when ⌘ Enter opens the full form): it fills the form, but is
 * not part of where the task goes, so a draft kept with Escape comes back the next time the dialog opens there.
 */
export type TaskDefaults = {
  projectId?: string; parentTaskId?: string; parentRef?: string; assigneeIds?: string[];
  draft?: TaskDraft;
};
export type TaskDraft = {
  title?: string; description?: string; status?: TaskStatus; priority?: number; projectId?: string; assigneeIds?: string[];
  labels?: string[]; dueDate?: string; review?: boolean;
};
/** A new sub-task of `task`, in its project. */
export const subtaskOf = (task: TaskSummary): TaskDefaults =>
  ({ parentTaskId: task.id, parentRef: task.ref, ...(task.projectId ? { projectId: task.projectId } : {}) });

/** What a task is made from, by New task and the quick add. */
export type NewTask = {
  title: string; description?: string; status: TaskStatus; priority: number; projectId?: string | null; parentTaskId?: string | null;
  assigneeIds: string[]; labels: string[]; dueDate?: string | null; criteria?: string[];
  /** Needs my review: a criterion only a person can tick, so agents raise a hand instead of closing the task. */
  review: boolean;
};

/**
 * Makes a task from `draft()`. One key per draft: pressing Create twice, or retrying after an error, never makes a
 * second task; `onDone` gets the task and the next draft gets a new key.
 */
export function useCreateTask(draft: () => NewTask, onDone: (t: TaskSummary) => void) {
  const { ws, info } = useWs();
  const qc = useQueryClient();
  const key = useRef(newKey());
  return useAsyncForm(async () => {
    const d = draft();
    try {
      const t = await api.post<TaskSummary>(wsPath(ws, '/tasks'), {
        title: d.title,
        ...(d.description?.trim() ? { description: d.description } : {}),
        status: d.status,
        priority: d.priority,
        ...(d.projectId ? { projectId: d.projectId } : {}),
        ...(d.parentTaskId ? { parentTaskId: d.parentTaskId } : {}),
        ...(d.assigneeIds.length ? { assigneeIds: d.assigneeIds } : {}),
        ...(d.labels.length ? { labels: d.labels } : {}),
        ...(d.dueDate ? { dueDate: d.dueDate } : {}),
        ...(d.criteria?.length ? { criteria: d.criteria } : {}),
        idempotencyKey: key.current,
      });
      if (d.review) await api.post(wsPath(ws, `/tasks/${t.ref}/criteria`), { text: `Reviewed by ${info.you.name}`, ownerActorId: 'me' });
      return t;
    } finally {
      void qc.invalidateQueries({ queryKey: keys.ws(ws) });
    }
  }, {
    fallback: 'Could not create the task',
    onDone: (t) => { key.current = newKey(); onDone(t); },
  });
}

type Draft = {
  title: string; description: string; status: TaskStatus; priority: number; projectId: string | null; parentTaskId: string | null;
  assigneeIds: string[]; labels: string[]; dueDate: string; criteria: string[]; review: boolean;
};

export function NewTaskDialog({ open, onClose, defaults }: { open: boolean; onClose: () => void; defaults: TaskDefaults }) {
  const { ws, info } = useWs();
  const navigate = useNavigate();
  const insiders = useInsiders();
  const { draft: begun, ...place } = defaults;
  /** The form for `place`, filled from `fill` (by default the draft it was opened with; null for none). */
  const blank = (fill: TaskDraft | null = begun ?? null): Draft => ({
    title: fill?.title ?? '', description: fill?.description ?? '', status: fill?.status ?? 'todo', priority: fill?.priority ?? 0,
    projectId: fill?.projectId ?? place.projectId ?? null, parentTaskId: place.parentTaskId ?? null,
    assigneeIds: fill?.assigneeIds ?? place.assigneeIds ?? [], labels: fill?.labels ?? [], dueDate: fill?.dueDate ?? '', criteria: [],
    review: fill?.review ?? false,
  });
  const [form, setForm] = useState(() => blank());
  // The title, with details typed in (@ assigns, # project, ! priority, + label, dates).
  const st = useSmartTitle();
  // An unsent draft closed with Escape or × comes back the next time the dialog opens in the same place, unless it
  // opens with a draft of its own. Opening takes it; only closing with Escape or × keeps one again.
  const kept = useRef<{ key: string; form: Draft; ignored: ReadonlySet<string> } | null>(null);
  const draftPlace = JSON.stringify(place);
  // What is typed in the criterion field, not yet added: it is created with the task, and kept with the draft.
  const [critDraft, setCritDraft] = useState('');
  const [another, setAnother] = useState(false);
  useEffect(() => {
    if (!open) return;
    const k = !begun && kept.current?.key === draftPlace ? kept.current : null;
    kept.current = null;
    const f = k ? k.form : blank();
    setForm(f);
    // The quick add's title comes without its details: words left in it that read as one were let go there.
    st.reset(f.title, k ? { ignored: k.ignored } : { plain: true });
    setCritDraft('');
    create.clearError();
  }, [open]);

  // Typed into the title and set from the controls, together. Setting one from its control takes its typed words out of
  // the title, so the two never disagree.
  const { parsed } = st;
  const assigneeIds = [...new Set([...parsed.assigneeIds, ...form.assigneeIds])];
  const labels = [...new Set([...parsed.labels, ...form.labels])];
  // A sub-task lives in its parent's project.
  const projectId = form.parentTaskId ? form.projectId : parsed.projectId ?? form.projectId;
  const priority = parsed.priority ?? form.priority;
  const dueDate = parsed.dueDate ?? (form.dueDate || null);
  const criteria = [...form.criteria, critDraft].map((c) => c.trim()).filter(Boolean);

  const create = useCreateTask(() => ({
    title: st.title, description: form.description, status: form.status, priority, projectId, parentTaskId: form.parentTaskId,
    assigneeIds, labels, dueDate, criteria, review: form.review,
  }), (t) => {
    if (another) {
      toast(`Created ${t.ref}`);
      // The next task starts blank, even when this one came in filled from the quick add.
      setForm({ ...blank(null), projectId, parentTaskId: form.parentTaskId, assigneeIds });
      st.reset();
      setCritDraft('');
      st.input.current?.focus();
    } else {
      onClose();
      // A sub-task stays on its parent's page, where the toast says it was made.
      if (form.parentTaskId) toast(`Created ${t.ref}`);
      else navigate(`/w/${ws}/t/${t.ref}`);
    }
  });
  const submit = () => { if (st.title) void create.submit(); };
  const onSubmit = (e: FormEvent) => { e.preventDefault(); submit(); };
  const modEnter = keyHandler<HTMLFormElement>({ modEnter: () => submit() });

  const critList = useRef<HTMLDivElement>(null);
  const focusAfterRemove = useFocusAfterRemove(critList, '.cr-remove, .cr-add, .cr-input');
  const removeCriterion = (i: number) => {
    focusAfterRemove(i);
    setForm((f) => ({ ...f, criteria: f.criteria.filter((_, j) => j !== i) }));
  };

  const dirty = !!(st.text.trim() || form.description.trim() || form.criteria.length || critDraft.trim());
  /** Escape and × keep the draft, with what was typed for a criterion added to it; Cancel throws it away. */
  const keep = () => {
    kept.current = { key: draftPlace, form: { ...form, title: st.text, criteria }, ignored: st.ignored };
  };

  const critId = useId();
  const critCount = form.criteria.length + (form.review ? 1 : 0);
  const heading = form.parentTaskId ? 'New sub-task' : 'New task';
  const propsRef = useRef<HTMLDivElement>(null);
  const focusAfterDetach = useFocusAfterRemove(propsRef, 'button');
  const phone = useMedia(PHONE);
  /** Opened from a task with C, but you wanted a task of its own: it keeps the parent's project. */
  const detach = () => {
    setForm({ ...form, parentTaskId: null });
    focusAfterDetach(0);
  };

  return (
    <Dialog open={open} onClose={onClose} label={heading} className="composer-dialog" guard={{ dirty, mode: 'keep', onKeep: keep }}>
      <form onSubmit={onSubmit} onKeyDown={(e) => { if (!e.defaultPrevented) modEnter(e); }}>
        <Dialog.Head crumbs={[{ label: info.name }, { label: heading }]} />

        <div className="composer-scroll">
          <div className="composer-body">
            {st.field({ className: 'doc-title dialog composer-st', placeholder: 'Task title', label: 'Title', autoFocus: true, onEnter: submit, onEdit: create.clearError })}
            <DocBody className="composer-brief" aria-label="Description" placeholder="Add a description" rows={2}
              value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </div>

          <div className="composer-criteria" ref={critList}
            onInput={(e) => { if (e.target instanceof HTMLInputElement && e.target.classList.contains('cr-input')) setCritDraft(e.target.value); }}>
            <CriteriaList id={critId} total={critCount}>
              {form.criteria.map((c, i) => <CriterionRow key={`${i}-${c}`} text={c} met={false} onRemove={() => removeCriterion(i)} />)}
              {form.review && <CriterionRow text={`Reviewed by ${info.you.name}`} met={false} owner="You" />}
              <AddRow fieldLabel="New acceptance criterion" splitPaste
                onAdd={(lines) => { setForm((f) => ({ ...f, criteria: [...f.criteria, ...lines] })); setCritDraft(''); }}
                popLast={() => {
                  const last = form.criteria[form.criteria.length - 1];
                  if (last === undefined) return undefined;
                  setForm((f) => ({ ...f, criteria: f.criteria.slice(0, -1) }));
                  setCritDraft(last);
                  return last;
                }}
                onCloseEmpty={() => setCritDraft('')} />
            </CriteriaList>
          </div>

          {create.error && <ErrorText className="composer-error">{create.error}</ErrorText>}
        </div>

        {/* Out of the scrolling part, so they stay in view above the keyboard on a phone, where they are one row. */}
        <div className={`composer-props${phone ? ' chip-row' : ''}`} role="group" aria-label="Properties" ref={propsRef}>
          {form.parentTaskId && (
            <RemovableChip icon={<Icon d={I.subtask} size={13} />} removeLabel="Make it a task of its own" onRemove={detach}
              label={<>Sub-task of <span className="ref">{defaults.parentRef ?? 'this task'}</span></>} />
          )}
          <StatusPicker value={form.status} unset={form.status === 'todo'} onChange={(status) => setForm({ ...form, status })} />
          <PriorityPicker value={priority} placeholder="Priority"
            onChange={(v) => { st.dropTokens(st.tokensOf('priority')); setForm({ ...form, priority: v }); }} />
          <AssigneePicker value={assigneeIds} className="chip btnlike" align="start" projectId={projectId}
            onChange={(ids) => { st.dropTokens(st.tokensOf('assignee')); setForm({ ...form, assigneeIds: ids }); }} />
          {/* A sub-task lives in its parent's project. */}
          {!form.parentTaskId && (
            <ProjectPicker value={projectId} placeholder="Project"
              onChange={(id) => {
                const inside = insiders(id, assigneeIds);
                st.dropTokens([...st.tokensOf('project'), ...st.tokensOf('assignee').filter((t) => !inside.includes(t.value))]);
                setForm({ ...form, projectId: id, assigneeIds: inside });
              }} />
          )}
          <LabelsPicker value={labels} onChange={(names) => { st.dropTokens(st.tokensOf('label')); setForm({ ...form, labels: names }); }} />
          <DatePicker value={dueDate} label="Due date" placeholder="Due date" prefix="Due"
            onChange={(d) => { st.dropTokens(st.tokensOf('due')); setForm({ ...form, dueDate: d ?? '' }); }} />
        </div>

        <Dialog.Foot start={<>
          <Checkbox checked={form.review} onChange={(review) => setForm({ ...form, review })}
            label={<><span className="hide-sm">Needs my review before it's done</span><span className="show-sm">Needs my review</span></>} />
          {/* A phone has room for one row, and one task at a time is the usual there. */}
          <span className="hide-sm"><Checkbox checked={another} onChange={setAnother} label="Create more" /></span>
        </>}>
          <Dialog.Cancel />
          <Button type="submit" variant="primary" kbd="send" disabled={!st.title || create.busy}>
            {create.busy ? 'Creating…' : form.parentTaskId ? 'Create sub-task' : 'Create task'}
          </Button>
        </Dialog.Foot>
      </form>
    </Dialog>
  );
}
