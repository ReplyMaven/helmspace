import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, wsPath, type TaskStatus, type TaskSummary } from '../api';
import { useLabels, useProjects, useWs, useWsMutation } from '../data';
import { AvatarStack } from './Avatar';
import { assigneeUnits, errorMessage, newKey, unitLabel } from '../lib';
import { Checkbox, DatePicker } from './controls';
import { I, Icon } from './icons';
import { AssigneePicker, LabelsPicker, PriorityPicker, ProjectPicker, StatusPicker } from './pickers';
import { Modal } from './Popover';
import { toast } from '../toast';
import { isMac, SHORTCUTS } from '../shortcuts';


const Pending = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flex: 'none' }}><path d="M4.5 8h7" stroke="var(--text-6)" strokeWidth="1.8" strokeLinecap="round" /></svg>
);

/** `parentRef` names the parent in the dialog ("Sub-task of ENC-7"); pass it with `parentTaskId`. */
export type TaskDefaults = { projectId?: string; parentTaskId?: string; parentRef?: string; assigneeIds?: string[] };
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
  const blank = (): Draft => ({
    title: '', description: '', status: 'todo', priority: 0, projectId: defaults.projectId ?? null, parentTaskId: defaults.parentTaskId ?? null,
    assigneeIds: defaults.assigneeIds ?? [], labels: [], dueDate: '', criteria: [], review: false,
  });
  const [form, setForm] = useState(blank);
  // An unsent draft closed with Escape or × comes back the next time the dialog opens in the same place.
  const kept = useRef<{ key: string; form: Draft; critDraft: string } | null>(null);
  const draftPlace = JSON.stringify(defaults);
  const [critDraft, setCritDraft] = useState('');
  const [critOpen, setCritOpen] = useState(false);
  const [error, setError] = useState('');
  const [another, setAnother] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const briefRef = useRef<HTMLTextAreaElement>(null);
  const critRef = useRef<HTMLInputElement>(null);
  const critBtn = useRef<HTMLButtonElement>(null);
  // One key per draft: pressing Create twice, or retrying after an error, never makes a second task.
  const draftKey = useRef('');
  const freshKey = () => { draftKey.current = newKey(); };
  useEffect(() => {
    if (open) {
      const k = kept.current && kept.current.key === draftPlace ? kept.current : null;
      setForm(k ? k.form : blank());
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

  const allCriteria = () => [...form.criteria, critDraft].map((c) => c.trim()).filter(Boolean);

  const create = useWsMutation(ws, async () => {
    const criteria = allCriteria();
    const t = await api.post<TaskSummary>(wsPath(ws, '/tasks'), {
      title: form.title.trim(),
      ...(form.description.trim() ? { description: form.description } : {}),
      status: form.status,
      priority: form.priority,
      ...(form.projectId ? { projectId: form.projectId } : {}),
      ...(form.parentTaskId ? { parentTaskId: form.parentTaskId } : {}),
      ...(form.assigneeIds.length ? { assigneeIds: form.assigneeIds } : {}),
      ...(form.labels.length ? { labels: form.labels } : {}),
      ...(form.dueDate ? { dueDate: form.dueDate } : {}),
      ...(criteria.length ? { criteria } : {}),
      idempotencyKey: draftKey.current,
    });
    // A criterion only a person can tick: agents raise a hand instead of closing the task.
    if (form.review) await api.post(wsPath(ws, `/tasks/${t.ref}/criteria`), { text: `Reviewed by ${info.you.name}`, ownerActorId: 'me' });
    return t;
  });

  const submit = async () => {
    if (!form.title.trim() || create.isPending) return;
    setError('');
    try {
      const t = await create.mutateAsync(undefined);
      freshKey();
      kept.current = null;
      if (another) {
        toast(`Created ${t.ref}`);
        setForm({ ...blank(), projectId: form.projectId, parentTaskId: form.parentTaskId, assigneeIds: form.assigneeIds });
        setCritDraft('');
        titleRef.current?.focus();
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

  const dirty = !!(form.title.trim() || form.description.trim() || form.criteria.length || critDraft.trim());
  /** Escape and × keep the draft; Cancel throws it away. */
  const dismiss = () => {
    kept.current = dirty ? { key: draftPlace, form, critDraft } : null;
    if (dirty) toast('Draft kept');
    onClose();
  };
  const discard = () => {
    kept.current = null;
    onClose();
  };

  const assignees = form.assigneeIds.flatMap((id) => actors.get(id) ?? []);
  const units = assigneeUnits(assignees, actors);
  const assigneeText = units.length === 1 ? unitLabel(units[0]!, info.you.actorId) : `${units.length} assignees`;
  const color = (name: string) => labelsList.find((l) => l.name.toLowerCase() === name.toLowerCase())?.color ?? 'var(--text-4)';
  const critCount = form.criteria.length + (form.review ? 1 : 0);
  const heading = form.parentTaskId ? 'New sub-task' : 'New task';
  const propsRef = useRef<HTMLDivElement>(null);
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
            <input ref={titleRef} data-autofocus="" className="composer-title" aria-label="Title" placeholder="Task title" autoComplete="off"
              value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            <textarea ref={briefRef} className="composer-brief" aria-label="Description" placeholder="Add a description" rows={4}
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

          <div className="composer-props" role="group" aria-label="Properties" ref={propsRef}>
            {form.parentTaskId && (
              <span className="ctl-chip parent-chip">
                <Icon d={I.subtask} size={13} color="var(--text-4)" />
                <span>Sub-task of <span className="ref">{defaults.parentRef ?? 'this task'}</span></span>
                <button type="button" className="parent-chip-x" aria-label="Make it a task of its own" title="Make it a task of its own" onClick={detach}>
                  <Icon d={I.x} size={10} sw={1.8} />
                </button>
              </span>
            )}
            <StatusPicker value={form.status} onChange={(status) => setForm({ ...form, status })} className="ctl-chip" />
            <PriorityPicker value={form.priority} onChange={(priority) => setForm({ ...form, priority })} className="ctl-chip" placeholder="Priority" />
            <AssigneePicker value={form.assigneeIds} onChange={(assigneeIds) => setForm({ ...form, assigneeIds })} className="ctl-chip" align="start" projectId={form.projectId}>
              {assignees.length
                ? <><AvatarStack actors={assignees} size={16} /><span>{assigneeText}</span></>
                : <><Icon d={I.plus} size={12} color="var(--text-4)" /><span className="ctl-ph">Assign</span></>}
            </AssigneePicker>
            {/* A sub-task lives in its parent's project. */}
            {!form.parentTaskId && <ProjectPicker value={form.projectId} onChange={(projectId) => setForm({ ...form, projectId, assigneeIds: insiders(projectId, form.assigneeIds) })} className="ctl-chip" placeholder="Project" />}
            <LabelsPicker value={form.labels} onChange={(labels) => setForm({ ...form, labels })} className="ctl-chip">
              {form.labels.length
                ? <>
                    {form.labels.slice(0, 3).map((l) => (
                      <span key={l} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: '50%', background: color(l) }} />{l}</span>
                    ))}
                    {form.labels.length > 3 && <span className="ctl-ph">+{form.labels.length - 3}</span>}
                  </>
                : <><Icon d={I.plus} size={12} color="var(--text-4)" /><span className="ctl-ph">Labels</span></>}
            </LabelsPicker>
            <DatePicker value={form.dueDate || null} label="Due date" placeholder="Due date" prefix="Due" className="ctl-chip"
              onChange={(d) => setForm({ ...form, dueDate: d ?? '' })} />
          </div>
          {error && <p className="error-text" role="alert" style={{ margin: '0 16px 12px' }}>{error}</p>}
        </div>

        <div className="composer-foot">
          <Checkbox checked={form.review} onChange={(review) => setForm({ ...form, review })} label="Needs my review before it's done" />
          <Checkbox checked={another} onChange={setAnother} label="Create more" />
          <div className="actions">
            <button type="button" className="btn btn-ghost" onClick={discard}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={!form.title.trim() || create.isPending}>
              {create.isPending ? 'Creating…' : form.parentTaskId ? 'Create sub-task' : 'Create task'}
              <kbd aria-label={isMac ? 'Command Enter' : 'Control Enter'}>{SHORTCUTS.send.keys[0]}</kbd>
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
