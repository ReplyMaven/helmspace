import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, wsPath, type TaskStatus, type TaskSummary } from '../api';
import { useLabels, useProjects, useWs, useWsMutation } from '../data';
import { AvatarStack } from './Avatar';
import { assigneeUnits, errorMessage, newKey, PHONE, unitLabel, useMedia } from '../lib';
import { Checkbox, DatePicker } from '../ui/controls';
import { I, Icon } from './icons';
import { AssigneePicker, LabelsPicker, PriorityPicker, ProjectPicker, StatusPicker } from './pickers';
import { Modal } from '../ui/Popover';
import { toast } from '../toast';
import { isMac, SHORTCUTS } from '../shortcuts';
import { useSmartTitle } from './SmartTitle';


const Pending = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flex: 'none' }}><path d="M4.5 8h7" stroke="var(--text-6)" strokeWidth="1.8" strokeLinecap="round" /></svg>
);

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

type Draft = {
  title: string; description: string; status: TaskStatus; priority: number; projectId: string | null; parentTaskId: string | null;
  assigneeIds: string[]; labels: string[]; dueDate: string; criteria: string[]; review: boolean;
};

export function NewTaskDialog({ open, onClose, defaults }: { open: boolean; onClose: () => void; defaults: TaskDefaults }) {
  const { ws, info, actors } = useWs();
  const navigate = useNavigate();
  const labelsList = useLabels(ws).data ?? [];
  const projects = useProjects(ws).data ?? [];
  // Moving the draft into a private project drops assignees who could not see it (your own agents come with you).
  const insiders = (projectId: string | null, ids: string[]) => {
    const p = projects.find((x) => x.id === projectId);
    if (!p?.private) return ids;
    const members = p.memberIds ?? [];
    return ids.filter((id) => { const a = actors.get(id); return members.includes(a?.kind === 'agent' ? a.ownerId ?? '' : id); });
  };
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
  // opens with a draft of its own.
  const kept = useRef<{ key: string; form: Draft; critDraft: string; ignored: ReadonlySet<string> } | null>(null);
  const draftPlace = JSON.stringify(place);
  const [critDraft, setCritDraft] = useState('');
  const [critOpen, setCritOpen] = useState(false);
  const [error, setError] = useState('');
  const [another, setAnother] = useState(false);
  const briefRef = useRef<HTMLTextAreaElement>(null);
  const critRef = useRef<HTMLInputElement>(null);
  const critBtn = useRef<HTMLButtonElement>(null);
  // One key per draft: pressing Create twice, or retrying after an error, never makes a second task.
  const draftKey = useRef('');
  const freshKey = () => { draftKey.current = newKey(); };
  useEffect(() => {
    if (open) {
      const k = !begun && kept.current && kept.current.key === draftPlace ? kept.current : null;
      const f = k ? k.form : blank();
      setForm(f);
      // The quick add's title comes without its details: words left in it that read as one were let go there.
      st.reset(f.title, k ? { ignored: k.ignored } : { plain: true });
      setCritDraft(k ? k.critDraft : '');
      setCritOpen(false);
      setError('');
      freshKey();
    }
  }, [open]);

  useLayoutEffect(() => {
    const el = briefRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [form.description, open]);

  // Typed into the title and set from the controls, together. Setting one from its control takes its typed words out of
  // the title, so the two never disagree.
  const { parsed } = st;
  const assigneeIds = [...new Set([...parsed.assigneeIds, ...form.assigneeIds])];
  const labels = [...new Set([...parsed.labels, ...form.labels])];
  // A sub-task lives in its parent's project.
  const projectId = form.parentTaskId ? form.projectId : parsed.projectId ?? form.projectId;
  const priority = parsed.priority ?? form.priority;
  const dueDate = parsed.dueDate ?? (form.dueDate || null);

  const allCriteria = () => [...form.criteria, critDraft].map((c) => c.trim()).filter(Boolean);

  const create = useWsMutation(ws, async () => {
    const criteria = allCriteria();
    const t = await api.post<TaskSummary>(wsPath(ws, '/tasks'), {
      title: st.title,
      ...(form.description.trim() ? { description: form.description } : {}),
      status: form.status,
      priority,
      ...(projectId ? { projectId } : {}),
      ...(form.parentTaskId ? { parentTaskId: form.parentTaskId } : {}),
      ...(assigneeIds.length ? { assigneeIds } : {}),
      ...(labels.length ? { labels } : {}),
      ...(dueDate ? { dueDate } : {}),
      ...(criteria.length ? { criteria } : {}),
      idempotencyKey: draftKey.current,
    });
    // A criterion only a person can tick: agents raise a hand instead of closing the task.
    if (form.review) await api.post(wsPath(ws, `/tasks/${t.ref}/criteria`), { text: `Reviewed by ${info.you.name}`, ownerActorId: 'me' });
    return t;
  });

  const submit = async () => {
    if (!st.title || create.isPending) return;
    setError('');
    try {
      const t = await create.mutateAsync(undefined);
      freshKey();
      kept.current = null;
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
    } catch (e) {
      setError(errorMessage(e, 'Could not create the task'));
    }
  };

  const addCriteria = (text: string) => {
    const lines = text.split('\n').map((c) => c.trim()).filter(Boolean);
    if (lines.length) setForm((f) => ({ ...f, criteria: [...f.criteria, ...lines] }));
    setCritDraft('');
  };
  const removeCriterion = (i: number) => {
    setForm((f) => ({ ...f, criteria: f.criteria.filter((_, j) => j !== i) }));
    (critRef.current ?? critBtn.current)?.focus();
  };

  const dirty = !!(st.text.trim() || form.description.trim() || form.criteria.length || critDraft.trim());
  /** Escape and × keep the draft; Cancel throws it away. */
  const dismiss = () => {
    kept.current = dirty ? { key: draftPlace, form: { ...form, title: st.text }, critDraft, ignored: st.ignored } : null;
    if (dirty) toast('Draft kept');
    onClose();
  };
  const discard = () => {
    kept.current = null;
    onClose();
  };

  const assignees = assigneeIds.flatMap((id) => actors.get(id) ?? []);
  const units = assigneeUnits(assignees, actors);
  const assigneeText = units.length === 1 ? unitLabel(units[0]!, info.you.actorId) : `${units.length} assignees`;
  const color = (name: string) => labelsList.find((l) => l.name.toLowerCase() === name.toLowerCase())?.color ?? 'var(--text-4)';
  const critCount = form.criteria.length + (form.review ? 1 : 0);
  const heading = form.parentTaskId ? 'New sub-task' : 'New task';
  const propsRef = useRef<HTMLDivElement>(null);
  const phone = useMedia(PHONE);
  /** Opened from a task with C, but you wanted a task of its own: it keeps the parent's project. */
  const detach = () => {
    setForm({ ...form, parentTaskId: null });
    requestAnimationFrame(() => propsRef.current?.querySelector<HTMLElement>('button')?.focus());
  };

  return (
    <Modal open={open} onClose={dismiss} label={heading} className="composer-dialog" guardBackdrop={dirty}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); } }}>
        <div className="composer-head">
          <span className="ellipsis">{info.name}</span>
          <span className="sep" aria-hidden="true">/</span>
          <span className="here">{heading}</span>
          <span className="spacer" />
          <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} aria-label="Close" onClick={dismiss}><Icon d={I.x} size={12} /></button>
        </div>

        <div className="composer-scroll">
          <div className="composer-body">
            {st.field({ className: 'composer-st', placeholder: 'Task title', label: 'Title', autoFocus: true, onEnter: () => void submit(), onEdit: () => setError('') })}
            <textarea ref={briefRef} className="composer-brief" aria-label="Description" placeholder="Add a description" rows={2}
              value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </div>

          <div className="composer-criteria" role="group" aria-label="Acceptance criteria">
            {critCount > 0 && <span className="crit-label" aria-hidden="true">Acceptance criteria</span>}
            {form.criteria.map((c, i) => (
              <div className="crit-row" key={`${i}-${c}`}>
                <Pending />
                <span className="txt">{c}</span>
                <button type="button" className="icon-btn reveal" style={{ width: 24, height: 24 }} aria-label={`Remove “${c}”`} onClick={() => removeCriterion(i)}><Icon d={I.x} size={11} /></button>
              </div>
            ))}
            {form.review && (
              <div className="crit-row">
                <Pending />
                <span className="txt">Reviewed by {info.you.name}</span>
                <span className="owner">You</span>
              </div>
            )}
            {critOpen ? (
              <div className="crit-row add">
                <span className="crit-plus" aria-hidden="true"><Icon d={I.plus} size={12} sw={1.6} /></span>
                <input ref={critRef} className="composer-input" aria-label="New acceptance criterion" autoComplete="off"
                  placeholder="Add a criterion"
                  value={critDraft} onChange={(e) => setCritDraft(e.target.value)}
                  onBlur={() => { if (!critDraft.trim()) setCritOpen(false); }}
                  onPaste={(e) => {
                    const text = e.clipboardData.getData('text');
                    if (text.includes('\n')) { e.preventDefault(); addCriteria(critDraft + text); }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); addCriteria(critDraft); }
                    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setCritDraft(''); setCritOpen(false); requestAnimationFrame(() => critBtn.current?.focus()); }
                    else if (e.key === 'Backspace' && !critDraft && form.criteria.length) { e.preventDefault(); setCritDraft(form.criteria[form.criteria.length - 1]!); setForm((f) => ({ ...f, criteria: f.criteria.slice(0, -1) })); }
                  }} />
              </div>
            ) : (
              <button ref={critBtn} type="button" className="crit-add" onClick={() => { setCritOpen(true); requestAnimationFrame(() => critRef.current?.focus()); }}>
                <Icon d={I.plus} size={12} sw={1.6} />Add criterion
              </button>
            )}
          </div>

          {error && <p className="error-text" role="alert" style={{ margin: '0 16px 12px' }}>{error}</p>}
        </div>

        {/* Out of the scrolling part, so they stay in view above the keyboard on a phone, where they are one row. */}
        <div className={`composer-props${phone ? ' chip-row' : ''}`} role="group" aria-label="Properties" ref={propsRef}>
          {form.parentTaskId && (
            <span className="ctl-chip parent-chip">
              <Icon d={I.subtask} size={13} color="var(--text-4)" />
              <span>Sub-task of <span className="ref">{defaults.parentRef ?? 'this task'}</span></span>
              <button type="button" className="parent-chip-x" aria-label="Make it a task of its own" title="Make it a task of its own" onClick={detach}>
                <Icon d={I.x} size={10} sw={1.8} />
              </button>
            </span>
          )}
          <StatusPicker value={form.status} unset={form.status === 'todo'} onChange={(status) => setForm({ ...form, status })} className="ctl-chip" />
          <PriorityPicker value={priority} className="ctl-chip" placeholder="Priority"
            onChange={(v) => { st.dropTokens(st.tokensOf('priority')); setForm({ ...form, priority: v }); }} />
          <AssigneePicker value={assigneeIds} className="ctl-chip" align="start" projectId={projectId}
            onChange={(ids) => { st.dropTokens(st.tokensOf('assignee')); setForm({ ...form, assigneeIds: ids }); }}>
            {assignees.length
              ? <><AvatarStack actors={assignees} size={16} /><span>{assigneeText}</span></>
              : <><Icon d={I.people} size={13} color="var(--text-4)" /><span className="ctl-ph">Assign</span></>}
          </AssigneePicker>
          {/* A sub-task lives in its parent's project. */}
          {!form.parentTaskId && (
            <ProjectPicker value={projectId} className="ctl-chip" placeholder="Project"
              onChange={(id) => {
                const inside = insiders(id, assigneeIds);
                st.dropTokens([...st.tokensOf('project'), ...st.tokensOf('assignee').filter((t) => !inside.includes(t.value))]);
                setForm({ ...form, projectId: id, assigneeIds: inside });
              }} />
          )}
          <LabelsPicker value={labels} className="ctl-chip"
            onChange={(names) => { st.dropTokens(st.tokensOf('label')); setForm({ ...form, labels: names }); }}>
            {labels.length
              ? <>
                  {labels.slice(0, 3).map((l) => (
                    <span key={l} className="label-pill"><span className="label-dot" style={{ background: color(l) }} aria-hidden="true" />{l}</span>
                  ))}
                  {labels.length > 3 && <span className="chip-count">+{labels.length - 3}</span>}
                </>
              : <><Icon d={I.tag} size={13} color="var(--text-4)" /><span className="ctl-ph">Labels</span></>}
          </LabelsPicker>
          <DatePicker value={dueDate} label="Due date" placeholder="Due date" prefix="Due" className="ctl-chip"
            onChange={(d) => { st.dropTokens(st.tokensOf('due')); setForm({ ...form, dueDate: d ?? '' }); }} />
        </div>

        <div className="composer-foot">
          <Checkbox checked={form.review} onChange={(review) => setForm({ ...form, review })}
            label={<><span className="hide-sm">Needs my review before it's done</span><span className="show-sm">Needs my review</span></>} />
          {/* A phone has room for one row, and one task at a time is the usual there. */}
          <span className="hide-sm"><Checkbox checked={another} onChange={setAnother} label="Create more" /></span>
          <div className="actions">
            <button type="button" className="btn btn-ghost" onClick={discard}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={!st.title || create.isPending}>
              {create.isPending ? 'Creating…' : form.parentTaskId ? 'Create sub-task' : 'Create task'}
              <kbd aria-label={isMac ? 'Command Enter' : 'Control Enter'}>{SHORTCUTS.send.keys[0]}</kbd>
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
