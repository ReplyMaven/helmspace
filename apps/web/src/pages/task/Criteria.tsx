import { useLayoutEffect, useRef, useState } from 'react';
import { api, wsPath, type Criterion, type TaskDetail } from '../../api';
import { Avatar } from '../../components/Avatar';
import { I, Icon } from '../../components/icons';
import { SelectMenu } from '../../components/pickers';
import { useActiveActors, useWs, useWsMutation } from '../../data';
import { errorMessage, when } from '../../lib';
import { toast } from '../../toast';

/**
 * Who checks a criterion. A person's criteria are the review gate: agents cannot tick them or close the task
 * while one is open. "Anyone" means whoever does the work, agents included.
 */
function OwnerMenu({ value, onChange, label }: { value: string | null; onChange: (id: string | null) => void; label: string }) {
  const { info, ws } = useWs();
  const active = useActiveActors(ws).data ?? [];
  const options = [
    { value: '', label: 'Anyone', icon: <span style={{ width: 20, flex: 'none' }} /> },
    // Someone who left stays listed while they own this one.
    ...[...active, ...info.actors.filter((a) => a.id === value && !active.some((x) => x.id === a.id))].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'user' ? -1 : 1))
      .map((a) => ({ value: a.id, label: a.id === info.you.actorId ? `${a.name} (you)` : a.name, icon: <Avatar actor={a} /> })),
  ];
  const current = value ? info.actors.find((a) => a.id === value) : undefined;
  return (
    <SelectMenu value={value ?? ''} options={options} onChange={(v) => onChange(v || null)} label={label} className="td-owner">
      {current ? (current.id === info.you.actorId ? 'You' : current.name) : 'Anyone'}
    </SelectMenu>
  );
}

function CheckGlyph({ met }: { met: boolean }) {
  return met
    ? <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8.5l3 3 7-7.5" stroke="var(--done)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
    : <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 8h7" stroke="var(--text-6)" strokeWidth="1.8" strokeLinecap="round" /></svg>;
}

/** Two lines at most; a click on clamped text shows all of it, another click folds it again. */
function CriterionText({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  const toggle = clamped || open;
  return (
    <span ref={ref} className={`td-crit-text${open ? ' open' : ''}${toggle ? ' toggles' : ''}`} title={clamped && !open ? text : undefined}
      onClick={toggle ? () => setOpen(!open) : undefined}>
      {text}
    </span>
  );
}

function CriterionRow({ c, me, run }: { c: Criterion; me: string; run: (body: Record<string, unknown>) => Promise<unknown> }) {
  const checkedBy = c.met && c.metBy ? `Checked by ${c.metBy.id === me ? 'you' : c.metBy.name}${c.metAt ? ` · ${when(c.metAt)}` : ''}` : undefined;
  return (
    <div className={`td-crit${c.met ? ' met' : ''}`}>
      <button type="button" role="checkbox" aria-checked={c.met} className="td-check" title={checkedBy ?? 'Not met yet. Click to mark as met.'}
        aria-label={c.met ? `Met: “${c.text}”. Mark as not met` : `Not met yet: “${c.text}”. Mark as met`}
        onClick={() => void run({ criterionId: c.id, met: !c.met })}>
        <CheckGlyph met={c.met} />
      </button>
      <CriterionText text={c.text} />
      <OwnerMenu value={c.ownerActorId} label={`Who checks “${c.text}”`} onChange={(id) => void run({ criterionId: c.id, ownerActorId: id })} />
      <button type="button" className="icon-btn td-remove" aria-label={`Remove “${c.text}”`} title="Remove" onClick={() => void run({ criterionId: c.id, remove: true })}>
        <Icon d={I.x} size={12} />
      </button>
    </div>
  );
}

export function Criteria({ task }: { task: TaskDetail }) {
  const { ws, info } = useWs();
  // null: the add row is closed and shows as a text button.
  const [adding, setAdding] = useState<string | null>(null);
  const [addOwner, setAddOwner] = useState<string | null>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const set = useWsMutation(ws, (body: Record<string, unknown>) => api.post(wsPath(ws, `/tasks/${task.ref}/criteria`), body));
  const run = (body: Record<string, unknown>) => set.mutateAsync(body).catch((e) => toast(errorMessage(e, 'Could not save')));
  const met = task.criteria.filter((c) => c.met).length;
  const close = (refocus: boolean) => {
    setAdding(null);
    setAddOwner(null);
    if (refocus) requestAnimationFrame(() => addBtn.current?.focus());
  };
  const add = () => {
    const text = (adding ?? '').trim();
    if (!text) return close(true);
    void run({ text, ...(addOwner ? { ownerActorId: addOwner } : {}) });
    // Stays open for the next one; the owner carries over.
    setAdding('');
  };
  return (
    <section className="td-criteria" aria-labelledby="criteria-heading">
      {task.criteria.length > 0
        ? <h2 id="criteria-heading" className="td-crit-head">Acceptance criteria<span aria-hidden="true"> · </span><span className="sr">, </span>{met} of {task.criteria.length}</h2>
        : <h2 id="criteria-heading" className="sr">Acceptance criteria</h2>}
      {task.criteria.map((c) => <CriterionRow key={c.id} c={c} me={info.you.actorId} run={run} />)}
      {adding === null ? (
        <button ref={addBtn} type="button" className="td-crit-addbtn" onClick={() => setAdding('')}>
          <Icon d={I.plus} size={12} sw={1.6} />Add criterion
        </button>
      ) : (
        <form className="td-crit add" onSubmit={(e) => { e.preventDefault(); add(); }}
          onBlur={(e) => { if (!adding.trim() && !addOwner && !e.currentTarget.contains(e.relatedTarget as Node | null)) close(false); }}>
          <span className="td-crit-plus" aria-hidden="true"><Icon d={I.plus} size={12} sw={1.6} /></span>
          <input autoFocus aria-label="New criterion" placeholder="Add a criterion" value={adding}
            onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(true); } }} />
          {(adding.trim() || addOwner) && <OwnerMenu value={addOwner} label="Who checks the new criterion" onChange={setAddOwner} />}
        </form>
      )}
    </section>
  );
}
