import { useState } from 'react';
import { api, wsPath, type ActorRef, type Project } from '../api';
import { useActiveActors, useWs, useWsMutation } from '../data';
import { errorMessage, joinNames } from '../lib';
import { toast } from '../toast';
import { AssigneeGroup, Avatar } from './Avatar';
import { I, Icon } from './icons';
import { MenuList, MenuSearch } from './pickers';
import { Popover, usePopover } from '../ui/Popover';

/** A person's agents that are still connected: they come with their person into a private project. */
const agentsOf = (all: ActorRef[], personId: string) => all.filter((a) => a.kind === 'agent' && a.ownerId === personId && !a.inactive);

/** A lock and the members for a private project, a globe for an open one. */
export function ProjectAccessButton({ project }: { project: Project }) {
  const { actors, info } = useWs();
  const pop = usePopover();
  const members = (project.memberIds ?? []).flatMap((id) => actors.get(id) ?? []);
  const shown = members.slice(0, 4);
  const label = project.private
    ? `Members: ${members.map((m) => (m.id === info.you.actorId ? 'you' : m.name)).join(', ')}`
    : `Everyone can see ${project.name}`;
  return (
    <>
      <button ref={pop.anchor} type="button" className={`pa-btn${pop.open ? ' open' : ''}`} aria-haspopup="dialog" aria-expanded={pop.open} aria-label={label} title={label} onClick={pop.toggle}>
        <Icon d={project.private ? I.lock : I.globe} size={12} sw={1.5} />
        {project.private && (
          <span className="pa-faces" aria-hidden="true">
            {shown.map((m) => <Avatar key={m.id} actor={m} size={18} />)}
            {members.length > shown.length && <span className="pa-more">+{members.length - shown.length}</span>}
          </span>
        )}
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label={`Who can see ${project.name}`} width={380} maxWidth={380}>
        <ProjectAccessMenu project={project} />
      </Popover>
    </>
  );
}

/** Who can see a project: its members (add and remove), and open or private. */
export function ProjectAccessMenu({ project }: { project: Project }) {
  const { ws, info, actors } = useWs();
  const me = info.you.actorId;
  const people = (useActiveActors(ws).data ?? []).filter((a) => a.kind === 'user');
  const [q, setQ] = useState('');
  const [choosing, setChoosing] = useState(false);
  const memberIds = project.memberIds ?? [];
  const fail = (e: unknown) => toast(errorMessage(e, 'Could not change who can see it'));
  const add = useWsMutation(ws, (actorId: string) => api.post(wsPath(ws, `/projects/${project.id}/members`), { actorIds: [actorId] }));
  const remove = useWsMutation(ws, (actorId: string) => api.del(wsPath(ws, `/projects/${project.id}/members/${actorId}`)));
  const setPrivate = useWsMutation(ws, (v: boolean) => api.patch(wsPath(ws, `/projects/${project.id}`), { private: v }));

  const needle = q.trim().toLowerCase();
  const candidates = needle ? people.filter((p) => !memberIds.includes(p.id) && p.name.toLowerCase().includes(needle)) : [];
  const members = [...memberIds].sort((a, b) => (a === me ? -1 : b === me ? 1 : 0)).flatMap((id) => actors.get(id) ?? []);
  const addPerson = (id: string) => { setQ(''); add.mutateAsync(id).catch(fail); };
  const options = [
    { value: true, label: 'Only members can see it', icon: I.lock },
    { value: false, label: `Everyone in ${info.name}`, icon: I.globe },
  ];
  const current = options.find((o) => o.value === !!project.private)!;
  const open = !project.private || choosing;

  return (
    <div className="pa-menu">
      {project.private && (
        <>
          <MenuSearch value={q} onChange={setQ} placeholder="Add people…" label={`Add people to ${project.name}`} onEnter={() => candidates[0] && addPerson(candidates[0].id)} />
          <MenuList>
            {candidates.map((p) => {
              const unit = { key: p.id, person: p, agents: agentsOf(info.actors, p.id).slice(0, 2), personAssigned: true };
              return (
                <button key={p.id} type="button" className="menu-item pa-row" onClick={() => addPerson(p.id)}>
                  <span className="pa-group"><AssigneeGroup unit={unit} ring="var(--bg-raised)" /></span>
                  <span className="ellipsis grow">{p.name}</span>
                  <span className="hint">Add</span>
                </button>
              );
            })}
            {needle && !candidates.length && <span className="menu-heading">Nobody else matches “{q}”.</span>}
            {candidates.length > 0 && <span className="menu-sep" />}
            {members.map((m) => {
              const agents = agentsOf(info.actors, m.id);
              const unit = { key: m.id, person: m, agents: agents.slice(0, 2), personAssigned: true };
              const name = m.id === me ? 'You' : m.name;
              return (
                <div key={m.id} className="pa-row pa-member">
                  <span className="pa-group"><AssigneeGroup unit={unit} ring="var(--bg-raised)" /></span>
                  <span className="ellipsis grow">{name}{agents.length > 0 && <span className="pa-with"> with {joinNames(agents.map((a) => a.name))}</span>}</span>
                  {m.id !== me && (
                    <button type="button" className="pa-remove" aria-label={`Remove ${m.name} from ${project.name}`} title={`Remove ${m.name}`}
                      onClick={() => remove.mutateAsync(m.id).catch(fail)}><Icon d={I.x} size={11} sw={1.6} /></button>
                  )}
                </div>
              );
            })}
          </MenuList>
          <span className="menu-sep" />
        </>
      )}
      {!open && (
        <button type="button" className="menu-item pa-access" aria-expanded={false} onClick={() => setChoosing(true)}>
          <span className="pa-icon"><Icon d={current.icon} size={13} sw={1.4} /></span>
          <span className="grow">{current.label}</span>
          <Icon d={I.chevDown} size={12} sw={1.5} />
        </button>
      )}
      {open && (
        <div role="radiogroup" aria-label={`Who can see ${project.name}`}>
          {options.map((o) => (
            <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === !!project.private} className="menu-item pa-access"
              onClick={() => { setChoosing(false); if (o.value !== !!project.private) setPrivate.mutateAsync(o.value).catch(fail); }}>
              <span className="pa-icon"><Icon d={o.icon} size={13} sw={1.4} /></span>
              <span className="grow">{o.label}</span>
              <span aria-hidden="true" className="menu-tick">{o.value === !!project.private && <Icon d={I.check} size={12} sw={1.8} />}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
