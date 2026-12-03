import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { ActorRef, Project, TaskStatus } from '../api';
import { canOpen, useActiveActors, useLabels, useProjects, useWs } from '../data';
import { useMenuSearch } from '../hooks';
import { APP_NAMES, assigneeSummary, canConnectAgents, PRIORITIES, STATUS_MENU, statusLabel } from '../lib';
import { shortcutAttrs, type ShortcutName } from '../shortcuts';
import { MenuEmpty, MenuItem, MenuList, MenuSep, Popover, PrivateMark, SearchField, usePopover } from '../ui';
import { Avatar, AvatarStack } from './Avatar';
import { I, Icon, PriorityIcon, StatusIcon } from './icons';
import { LabelDot, labelColor, LabelList } from './Labels';
import { ProjectIcon, ProjectMark } from './ProjectIcon';
import { useShell } from './Shell';

export { MenuList } from '../ui/Menu';

/** What a menu needs to open somewhere: a trigger button, or a list row a shortcut opened it from. */
interface MenuPlace {
  anchor: RefObject<HTMLElement | null>; open: boolean; onClose: () => void;
  /** Focus goes back here on close when the anchor cannot take it (a row's cell). */
  returnFocus?: RefObject<HTMLElement | null>;
  align?: 'start' | 'end';
}

/** The button a picker opens from: a property chip, unless the place it sits in styles its own. */
function PickerButton({ pop, label, popup, className = 'chip btnlike', shortcut, children }: {
  pop: { anchor: RefObject<HTMLButtonElement | null>; open: boolean; toggle: () => void }; label: string; popup: 'menu' | 'dialog'; className?: string; shortcut?: ShortcutName; children: ReactNode;
}) {
  return (
    <button ref={pop.anchor} type="button" className={className} aria-label={label} aria-haspopup={popup} aria-expanded={pop.open}
      onClick={pop.toggle} {...shortcutAttrs(shortcut)}>
      {children}
    </button>
  );
}

/** An empty property chip: its icon and, where there is room, its name. */
function Unset({ icon, children }: { icon: string; children: ReactNode }) {
  return <><span className="ctl-glyph" aria-hidden="true"><Icon d={icon} size={14} /></span><span className="ctl-ph">{children}</span></>;
}

type Option<T> = { value: T; label: string; icon?: ReactNode; after?: ReactNode; /** A digit that picks it while the menu is open. */ key?: string };

/** One choice from a list. Digits pick the options that have one. */
function SelectPopover<T extends string | number>({ value, options, onChange, label, ...place }: MenuPlace & {
  value: T; options: Option<T>[]; onChange: (v: T) => void; label: string;
}) {
  const pick = (v: T) => { onChange(v); place.onClose(); };
  // Listening on the page, not the menu: a digit typed right after the shortcut can land before focus moves in.
  const latest = useRef({ options, pick });
  latest.current = { options, pick };
  useEffect(() => {
    if (!place.open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const o = latest.current.options.find((x) => x.key === e.key);
      if (!o) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current.pick(o.value);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [place.open]);
  return (
    <Popover anchor={place.anchor} returnFocus={place.returnFocus} open={place.open} onClose={place.onClose} role="presentation" width={220} align={place.align}>
      <MenuList label={label}>
        {options.map((o) => (
          <MenuItem key={String(o.value)} role="menuitemradio" icon={o.icon} label={o.label} after={o.after}
            checked={o.value === value} digit={o.key} onSelect={() => pick(o.value)} />
        ))}
      </MenuList>
    </Popover>
  );
}

export function SelectMenu<T extends string | number>({ value, options, onChange, children, label, className, shortcut }: {
  value: T; options: Option<T>[]; onChange: (v: T) => void; children: ReactNode; label: string; className?: string; shortcut?: ShortcutName;
}) {
  const pop = usePopover();
  return (
    <>
      <PickerButton pop={pop} label={label} popup="menu" className={className} shortcut={shortcut}>{children}</PickerButton>
      <SelectPopover anchor={pop.anchor} open={pop.open} onClose={pop.close} value={value} options={options} onChange={onChange} label={label} />
    </>
  );
}

const statusOption = (s: TaskStatus, i: number, assignees?: ActorRef[]) =>
  ({ value: s, label: statusLabel(s, assignees), icon: <StatusIcon status={s} assignees={assignees} />, key: String(i + 1) });
const statusOptions = STATUS_MENU.map((s, i) => statusOption(s, i));
/**
 * The menu for one task: In progress reads and looks as it does on that task, Running with an agent on it and Doing
 * without, so the checked item matches the button. Without assignees (a new task), In progress.
 */
const statusOptionsFor = (assignees?: ActorRef[]) => (assignees ? STATUS_MENU.map((s, i) => statusOption(s, i, assignees)) : statusOptions);
const priorityOptions = PRIORITIES.map((p) => ({ value: p.value as number, label: p.label, icon: <PriorityIcon priority={p.value} />, key: String(p.value) }));

/** `assignees`, when the task has them, words In progress as Running or Doing. */
export function StatusMenu({ value, onChange, assignees, ...place }: MenuPlace & { value: TaskStatus; onChange: (s: TaskStatus) => void; assignees?: ActorRef[] }) {
  return <SelectPopover {...place} value={value} options={statusOptionsFor(assignees)} onChange={onChange} label="Status" />;
}
export function PriorityMenu({ value, onChange, ...place }: MenuPlace & { value: number; onChange: (p: number) => void }) {
  return <SelectPopover {...place} value={value} options={priorityOptions} onChange={onChange} label="Priority" />;
}

/**
 * `assignees`, when the task has them, words In progress as Running or Doing. `unset`: the value is the default nobody
 * chose (a new task's), so it shows as an empty field's placeholder does.
 */
export function StatusPicker({ value, onChange, className, shortcut, assignees, unset }: {
  value: TaskStatus; onChange: (s: TaskStatus) => void; className?: string; shortcut?: ShortcutName; assignees?: ActorRef[]; unset?: boolean;
}) {
  const label = statusLabel(value, assignees);
  return (
    <SelectMenu value={value} options={statusOptionsFor(assignees)} onChange={onChange} label="Status" className={className} shortcut={shortcut}>
      <StatusIcon status={value} assignees={assignees} />{unset ? <span className="ctl-ph">{label}</span> : label}
    </SelectMenu>
  );
}

export function PriorityPicker({ value, onChange, className, placeholder, shortcut }: { value: number; onChange: (p: number) => void; className?: string; placeholder?: string; shortcut?: ShortcutName }) {
  const meta = PRIORITIES.find((p) => p.value === value) ?? PRIORITIES[4];
  return (
    <SelectMenu value={value} options={priorityOptions} onChange={onChange} label="Priority" className={className} shortcut={shortcut}>
      <PriorityIcon priority={value} />{value === 0 && placeholder ? <span className="ctl-ph">{placeholder}</span> : meta.label}
    </SelectMenu>
  );
}

/** Projects you can put a task in, plus the one it is in now. "" is no project. */
function useProjectOptions(value: string | null) {
  const { ws } = useWs();
  const projects = (useProjects(ws).data ?? []).filter((p) => (!p.archived_at && canOpen(p)) || p.id === value);
  const options: Option<string>[] = [
    { value: '', label: 'No project', icon: <ProjectIcon icon={null} color="var(--text-5)" size={13} /> },
    ...projects.map((p: Project) => ({ value: p.id, label: p.name, icon: <ProjectMark project={p} size={13} />, ...(p.private ? { after: <PrivateMark /> } : {}) })),
  ];
  return { options, current: projects.find((p) => p.id === value) };
}

/**
 * Who of `ids` can see a project: everyone, unless it is private; then its members, and the agents whose person is one.
 * Moving a task into a private project drops the others.
 */
export function useInsiders() {
  const { ws, actors } = useWs();
  const projects = useProjects(ws).data ?? [];
  return (projectId: string | null, ids: string[]) => {
    const p = projects.find((x) => x.id === projectId);
    if (!p?.private) return ids;
    const members = p.memberIds ?? [];
    return ids.filter((id) => { const a = actors.get(id); return members.includes(a?.kind === 'agent' ? a.ownerId ?? '' : id); });
  };
}

export function ProjectMenu({ value, onChange, ...place }: MenuPlace & { value: string | null; onChange: (id: string | null) => void }) {
  const { options } = useProjectOptions(value);
  return <SelectPopover {...place} value={value ?? ''} options={options} onChange={(v) => onChange(v || null)} label="Project" />;
}

export function ProjectPicker({ value, onChange, className, placeholder = 'No project', shortcut }: { value: string | null; onChange: (id: string | null) => void; className?: string; placeholder?: string; shortcut?: ShortcutName }) {
  const { options, current } = useProjectOptions(value);
  return (
    <SelectMenu value={value ?? ''} options={options} onChange={(v) => onChange(v || null)} label="Project" className={className} shortcut={shortcut}>
      {current
        ? <><ProjectMark project={current} size={13} /><span className="ellipsis" title={current.name}>{current.name}</span>{current.private && <PrivateMark />}</>
        : <><ProjectIcon icon={null} color="var(--text-5)" size={13} /><span className="ctl-ph">{placeholder}</span></>}
    </SelectMenu>
  );
}

/** Multi-select labels by name, with "Create" for a new one (the server creates labels by name). */
export function LabelsMenu({ value, onChange, ...place }: MenuPlace & { value: string[]; onChange: (names: string[]) => void }) {
  const { ws } = useWs();
  const labels = useLabels(ws).data ?? [];
  const lower = value.map((v) => v.toLowerCase());
  const exists = (name: string) => labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
  // Labels picked here that do not exist yet (created with the task) are listed too, so they can be unticked.
  const items = [...labels.map((l) => ({ name: l.name, color: l.color, isNew: false })), ...value.filter((v) => !exists(v)).map((v) => ({ name: v, color: 'var(--text-4)', isNew: true }))];
  const search = useMenuSearch(items, { text: (l) => l.name, open: place.open });
  const typed = search.q.trim();
  const toggle = (name: string) => onChange(lower.includes(name.toLowerCase()) ? value.filter((v) => v.toLowerCase() !== name.toLowerCase()) : [...value, name]);
  const create = typed && !exists(typed) && !lower.includes(typed.toLowerCase());
  const pickTyped = () => { if (!typed) return; toggle(exists(typed)?.name ?? typed); search.setQ(''); };
  return (
    <Popover anchor={place.anchor} returnFocus={place.returnFocus} open={place.open} onClose={place.onClose} label="Labels" width={240} align={place.align}>
      <SearchField value={search.q} onChange={search.setQ} placeholder="Label…" label="Search or create labels" onEnter={pickTyped} />
      <MenuList>
        {search.shown.map((l) => (
          <MenuItem key={l.isNew ? `new:${l.name}` : l.name} icon={<LabelDot color={l.color} />} label={<span className="ellipsis">{l.name}</span>}
            hint={l.isNew ? 'New' : undefined} checked={lower.includes(l.name.toLowerCase())} onSelect={() => toggle(l.name)} />
        ))}
        {create && <MenuItem icon={I.plus} label={<span className="ellipsis">Create “{typed}”</span>} onSelect={pickTyped} />}
        {!items.length && !typed && <MenuEmpty>No labels yet. Type to create one.</MenuEmpty>}
      </MenuList>
    </Popover>
  );
}

/** The labels on a chip: up to three, by colour and name. Empty, the chip's placeholder. */
function LabelsShown({ names }: { names: string[] }) {
  const { ws } = useWs();
  const labels = useLabels(ws).data;
  if (!names.length) return <Unset icon={I.tag}>Labels</Unset>;
  return <LabelList variant="inline" max={3} labels={names.map((name) => ({ name, color: labelColor(name, labels) }))} />;
}

/** `children` is what the button shows: by default the labels picked, as a property chip shows them. */
export function LabelsPicker({ value, onChange, children, className, shortcut }: { value: string[]; onChange: (names: string[]) => void; children?: ReactNode; className?: string; shortcut?: ShortcutName }) {
  const pop = usePopover();
  return (
    <>
      <PickerButton pop={pop} label="Labels" popup="dialog" className={className} shortcut={shortcut}>{children ?? <LabelsShown names={value} />}</PickerButton>
      <LabelsMenu anchor={pop.anchor} open={pop.open} onClose={pop.close} value={value} onChange={onChange} />
    </>
  );
}

/**
 * Assign to: you and your own agents first, then everyone else. Other people's agents are not listed: agents work
 * for their person, so you assign the person and they hand it to their agent. Picked rows show a check on the right.
 */
export function AssigneeMenu({ value, onChange, projectId, single = false, title = 'Assign to', ...place }: MenuPlace & {
  value: string[]; onChange: (ids: string[], changed: { added?: string; removed?: string }) => void;
  /** In a private project, only its members can be assigned (and only your own agents, as anywhere). */
  projectId?: string | null;
  /** One actor at most (a project's lead): picking someone replaces the current one and closes. */
  single?: boolean; title?: string;
}) {
  const { ws, info } = useWs();
  const project = (useProjects(ws).data ?? []).find((p) => p.id === projectId);
  const inProject = (a: ActorRef) => !project?.private || (project.memberIds ?? []).includes(a.id) || value.includes(a.id);
  const shell = useShell();
  const canConnect = canConnectAgents(info);
  const active = useActiveActors(ws).data ?? [];
  const me = info.you.actorId;
  // People already on the task stay listed so they can be unticked, even after they left.
  const leftButAssigned = value.flatMap((id) => (active.some((a) => a.id === id) ? [] : info.actors.filter((a) => a.id === id && a.kind === 'user')));
  const people = [...active, ...leftButAssigned].filter((a) => a.kind === 'user' && a.id !== me && inProject(a));
  // An app's agents (Grok Bot's sub-agents, Claude's routines) sit together; their logo and names tell them apart.
  const mine = active.filter((a) => a.kind === 'agent' && a.ownerId === me).sort((a, b) => (a.app ?? '').localeCompare(b.app ?? ''));
  const you: ActorRef = info.actors.find((a) => a.id === me) ?? { id: me, name: info.you.name, kind: info.you.kind, avatarUrl: info.you.avatarUrl };
  const appName = (a: ActorRef) => (a.app ? APP_NAMES[a.app] ?? '' : '');
  const search = useMenuSearch([you, ...mine, ...people], { text: (a) => (a.id === me ? `you ${a.name}` : `${a.name} ${appName(a)}`), open: place.open });
  const hit = new Set(search.shown.map((a) => a.id));
  const mineShown = mine.filter((a) => hit.has(a.id));
  // You stay listed above any of your agents that match, as the line from your avatar leads to them.
  const youShown = hit.has(me) || mineShown.length > 0;
  const peopleShown = people.filter((a) => hit.has(a.id));
  const toggle = (id: string) => {
    if (value.includes(id)) onChange(value.filter((v) => v !== id), { removed: id });
    else onChange(single ? [id] : [...value, id], { added: id });
    if (single) place.onClose();
  };
  const row = (a: ActorRef, opts: { label?: string; nested?: boolean; last?: boolean } = {}) => {
    const sub = a.kind === 'agent' && appName(a) && appName(a) !== a.name ? appName(a) : undefined;
    const cls = opts.nested ? (opts.last ? 'nested rail last' : 'nested rail') : undefined;
    return (
      <MenuItem key={a.id} className={cls} icon={<Avatar actor={a} />} label={<span className="ellipsis">{opts.label ?? a.name}</span>} hint={sub}
        checked={value.includes(a.id)} onSelect={() => toggle(a.id)} />
    );
  };
  return (
    <Popover anchor={place.anchor} returnFocus={place.returnFocus} open={place.open} onClose={place.onClose} label={title} width={300} align={place.align ?? 'end'}>
      <SearchField value={search.q} onChange={search.setQ} placeholder={`${title}…`} label="Search people and your agents"
        onEnter={() => { if (search.first) { toggle(search.first.id); search.setQ(''); } }} />
      <MenuList>
        {youShown && row(you, { label: 'You' })}
        {mineShown.map((a, i) => row(a, { nested: true, last: i === mineShown.length - 1 }))}
        {youShown && peopleShown.length > 0 && <span className="menu-gap" />}
        {peopleShown.map((a) => row(a))}
        {!youShown && !peopleShown.length && <MenuEmpty>Nobody matches “{search.q}”.</MenuEmpty>}
        {canConnect && (
          <>
            <MenuSep />
            <MenuItem className="pk-quiet" icon={I.plus} label="Connect an agent…" onSelect={() => { place.onClose(); shell.connectAgent(); }} />
          </>
        )}
      </MenuList>
    </Popover>
  );
}

/** Who a chip says is assigned: their faces and names, as one line. Empty, the chip's placeholder. */
function AssigneesShown({ ids }: { ids: string[] }) {
  const { info, actors } = useWs();
  const assignees = ids.flatMap((id) => actors.get(id) ?? []);
  if (!assignees.length) return <Unset icon={I.people}>Assign</Unset>;
  return <><AvatarStack actors={assignees} size={16} /><span>{assigneeSummary(assignees, actors, info.you.actorId)}</span></>;
}

/** `children` is what the button shows: by default who is assigned, as a property chip shows them. */
export function AssigneePicker({ value, onChange, children, className = 'icon-btn', align = 'end', projectId, single = false, label = 'Assign', title = 'Assign to', shortcut }: {
  value: string[]; onChange: (ids: string[], changed: { added?: string; removed?: string }) => void; children?: ReactNode; className?: string; align?: 'start' | 'end';
  projectId?: string | null; single?: boolean; label?: string; title?: string; shortcut?: ShortcutName;
}) {
  const pop = usePopover();
  return (
    <>
      <PickerButton pop={pop} label={label} popup="dialog" className={className} shortcut={shortcut}>{children ?? <AssigneesShown ids={value} />}</PickerButton>
      <AssigneeMenu anchor={pop.anchor} open={pop.open} onClose={pop.close} align={align} value={value} onChange={onChange} projectId={projectId} single={single} title={title} />
    </>
  );
}
