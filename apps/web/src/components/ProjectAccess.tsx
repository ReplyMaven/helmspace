import { useState } from 'react';
import { api, wsPath, type ActorRef, type Project } from '../api';
import { useActiveActors, useWs } from '../data';
import { useWsAction } from '../hooks';
import { joinNames } from '../lib';
import { MenuEmpty, MenuItem, MenuList, MenuSep, Popover, SearchField, usePopover } from '../ui';
import { Avatar, AvatarStack, PersonRow } from './Avatar';
import { I, Icon } from './icons';

/** A person's agents that are still connected: they come with their person into a private project. */
const agentsOf = (all: ActorRef[], personId: string) => all.filter((a) => a.kind === 'agent' && a.ownerId === personId && !a.inactive);

/** A lock and the members for a private project, a globe for an open one. */
export function ProjectAccessButton({ project }: { project: Project }) {
  const { actors, info } = useWs();
  const pop = usePopover();
  const members = (project.memberIds ?? []).flatMap((id) => actors.get(id) ?? []);
  const label = project.private
    ? `Members: ${members.map((m) => (m.id === info.you.actorId ? 'you' : m.name)).join(', ')}`
    : `Everyone can see ${project.name}`;
  return (
    <>
      <button ref={pop.anchor} type="button" className="pa-btn" aria-haspopup="dialog" aria-expanded={pop.open} aria-label={label} title={label} onClick={pop.toggle}>
        <Icon d={project.private ? I.lock : I.globe} size={12} sw={1.5} />
        {project.private && <AvatarStack actors={members} max={4} size={18} />}
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label={`Who can see ${project.name}`} width={380} maxWidth={380}>
        <ProjectAccessMenu project={project} />
      </Popover>
    </>
  );
}

/**
 * The people of a private project: a field to add someone, who matches, then the members, you first. A person's
 * agents come with them. New project and a project's access menu both use it.
 */
export function ProjectMembers({ name, memberIds, onAdd, onRemove }: {
  /** The project's name, for screen readers; none yet in New project. */
  name?: string;
  memberIds: string[]; onAdd: (id: string) => void; onRemove: (id: string) => void;
}) {
  const { ws, info, actors } = useWs();
  const me = info.you.actorId;
  const people = (useActiveActors(ws).data ?? []).filter((a) => a.kind === 'user');
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const candidates = needle ? people.filter((p) => !memberIds.includes(p.id) && p.name.toLowerCase().includes(needle)).slice(0, 5) : [];
  const members = [...memberIds].sort((a, b) => (a === me ? -1 : b === me ? 1 : 0)).flatMap((id) => actors.get(id) ?? []);
  const add = (id: string) => { setQ(''); onAdd(id); };
  return (
    <div className="pa-people">
      <SearchField icon={I.plus} value={q} onChange={setQ} placeholder="Add people…" label={name ? `Add people to ${name}` : 'Add people'}
        onEnter={() => { if (candidates[0]) add(candidates[0].id); }} />
      {needle && (
        <MenuList label="People to add">
          {candidates.map((p) => (
            <MenuItem key={p.id} icon={<Avatar actor={p} />}
              label={<span className="ellipsis">{p.name}</span>} hint="Add" onSelect={() => add(p.id)} />
          ))}
          {!candidates.length && <MenuEmpty>Nobody else matches “{q}”.</MenuEmpty>}
        </MenuList>
      )}
      {candidates.length > 0 && <MenuSep />}
      {members.map((m) => {
        const agents = agentsOf(info.actors, m.id);
        return (
          <PersonRow key={m.id} actor={m} label={m.id === me ? 'You' : m.name}
            note={agents.length > 0 ? `with ${joinNames(agents.map((a) => a.name))}` : undefined}
            {...(m.id === me ? {} : { onRemove: () => onRemove(m.id), removeLabel: name ? `Remove ${m.name} from ${name}` : `Remove ${m.name}` })} />
        );
      })}
    </div>
  );
}

/** Open to everyone, or only its members: one of two, as a menu's radio items. */
export function AccessChoice({ isPrivate, onChange, privateLabel, label }: {
  isPrivate: boolean; onChange: (isPrivate: boolean) => void; privateLabel: string; label: string;
}) {
  const { info } = useWs();
  const options = [
    { value: false, label: `Everyone in ${info.name}`, icon: I.globe },
    { value: true, label: privateLabel, icon: I.lock },
  ];
  return (
    <MenuList label={label} className="pa-choice">
      {options.map((o) => (
        <MenuItem key={String(o.value)} role="menuitemradio" icon={o.icon} label={o.label} checked={o.value === isPrivate} onSelect={() => onChange(o.value)} />
      ))}
    </MenuList>
  );
}

/** Who can see a project: its members (add and remove), and open or private. */
export function ProjectAccessMenu({ project }: { project: Project }) {
  const { ws } = useWs();
  const { run } = useWsAction();
  const [choosing, setChoosing] = useState(false);
  // One change per person (and one for open or private) at a time; adding two people quickly sends both.
  const change = (key: string, work: () => Promise<unknown>) => void run(work, { key, fail: 'Could not change who can see it' });
  const path = (p = '') => wsPath(ws, `/projects/${project.id}${p}`);
  const isPrivate = !!project.private;
  const label = `Who can see ${project.name}`;

  return (
    <div className="pa-menu">
      {isPrivate && (
        <>
          <ProjectMembers name={project.name} memberIds={project.memberIds ?? []}
            onAdd={(id) => change(id, () => api.post(path('/members'), { actorIds: [id] }))}
            onRemove={(id) => change(id, () => api.del(path(`/members/${id}`)))} />
          <MenuSep />
        </>
      )}
      {isPrivate && !choosing
        ? (
          <MenuList label={label}>
            <MenuItem className="pa-quiet" icon={I.lock} label="Only members can see it" hint={<Icon d={I.chevDown} size={12} sw={1.5} />}
              onSelect={() => setChoosing(true)} />
          </MenuList>
        )
        : (
          <AccessChoice label={label} isPrivate={isPrivate} privateLabel="Only members can see it"
            onChange={(v) => { setChoosing(false); if (v !== isPrivate) change('private', () => api.patch(path(), { private: v })); }} />
        )}
    </div>
  );
}
