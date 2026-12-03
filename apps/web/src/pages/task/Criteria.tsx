import { useRef, useState } from 'react';
import { api, wsPath, type Criterion, type TaskDetail } from '../../api';
import { Avatar } from '../../components/Avatar';
import { AddRow, CriteriaList, CriterionRow } from '../../components/Criteria';
import { SelectMenu } from '../../components/pickers';
import { useActiveActors, useWs } from '../../data';
import { useFocusAfterRemove, useOptimisticSave, useWsAction } from '../../hooks';
import { when } from '../../lib';

type Post = (body: Record<string, unknown>) => Promise<unknown>;

/**
 * Who checks a criterion. A person's criteria are the review gate: agents cannot tick them or close the task
 * while one is open. "Anyone" means whoever does the work, agents included.
 */
function OwnerMenu({ value, onChange, label }: { value: string | null; onChange: (id: string | null) => void; label: string }) {
  const { info, ws } = useWs();
  const active = useActiveActors(ws).data ?? [];
  const options = [
    { value: '', label: 'Anyone', icon: <span className="td-owner-none" /> },
    // Someone who left stays listed while they own this one.
    ...[...active, ...info.actors.filter((a) => a.id === value && !active.some((x) => x.id === a.id))].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'user' ? -1 : 1))
      .map((a) => ({ value: a.id, label: a.id === info.you.actorId ? `${a.name} (you)` : a.name, icon: <Avatar actor={a} /> })),
  ];
  const current = value ? info.actors.find((a) => a.id === value) : undefined;
  // `set`: on the add row the menu waits for some text unless someone was already picked (task.css).
  return (
    <SelectMenu value={value ?? ''} options={options} onChange={(v) => onChange(v || null)} label={label} className={`btn btn-ghost sm td-owner${value ? ' set' : ''}`}>
      {current ? (current.id === info.you.actorId ? 'You' : current.name) : 'Anyone'}
    </SelectMenu>
  );
}

/** One criterion: a tick or a new owner shows at once, and goes back if it fails. */
function Row({ c, me, post, onRemove }: { c: Criterion; me: string; post: Post; onRemove: () => void }) {
  const [met, setMet] = useOptimisticSave(c.met, (m) => post({ criterionId: c.id, met: m }));
  const [owner, setOwner] = useOptimisticSave(c.ownerActorId, (id) => post({ criterionId: c.id, ownerActorId: id }));
  const checkedBy = met && c.metBy ? `Checked by ${c.metBy.id === me ? 'you' : c.metBy.name}${c.metAt ? ` · ${when(c.metAt)}` : ''}` : undefined;
  return (
    <CriterionRow text={c.text} met={met} onToggle={() => setMet(!met)} checkTitle={checkedBy} clamp onRemove={onRemove}
      owner={<OwnerMenu value={owner} label={`Who checks “${c.text}”`} onChange={setOwner} />} />
  );
}

export function Criteria({ task }: { task: TaskDetail }) {
  const { ws, info } = useWs();
  const post: Post = (body) => api.post(wsPath(ws, `/tasks/${task.ref}/criteria`), body);
  // Adds and removals wait their turn, so a quick run of them (a pasted list, × after ×) all go through.
  const { run } = useWsAction();
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const send = (body: Record<string, unknown>, fail: string) => {
    queue.current = queue.current.then(() => run(() => post(body), { fail }));
  };
  const [addOwner, setAddOwner] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const focusAfterRemove = useFocusAfterRemove(box, '.cr-remove, .cr-add, .cr-input');
  const met = task.criteria.filter((c) => c.met).length;
  return (
    <div ref={box} className="td-criteria">
      <CriteriaList id="criteria-heading" met={met} total={task.criteria.length}>
        {task.criteria.map((c, i) => (
          <Row key={c.id} c={c} me={info.you.actorId} post={post}
            onRemove={() => { focusAfterRemove(i); send({ criterionId: c.id, remove: true }, 'Could not remove it'); }} />
        ))}
        {/* Stays open for the next one; the owner carries over. */}
        <AddRow splitPaste keepOpen={!!addOwner} onCloseEmpty={() => setAddOwner(null)}
          onAdd={(texts) => texts.forEach((text) => send({ text, ...(addOwner ? { ownerActorId: addOwner } : {}) }, 'Could not add it'))}
          extra={(draft) => (draft.trim() || addOwner) && <OwnerMenu value={addOwner} label="Who checks the new criterion" onChange={setAddOwner} />} />
      </CriteriaList>
    </div>
  );
}
