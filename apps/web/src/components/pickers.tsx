import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { ActorRef, Label, Project, TaskStatus } from '../api';
import { canOpen, useActiveActors, useLabels, useProjects, useWs } from '../data';
import { APP_NAMES, canConnectAgents, PRIORITIES, STATUS_MENU, statusLabel } from '../lib';
import { Avatar } from './Avatar';
import { I, Icon, PriorityIcon, StatusIcon } from './icons';
import { Popover, usePopover } from './Popover';
import { useShell } from './Shell';
import { ProjectIcon, ProjectMark } from './ProjectIcon';
import { shortcutAttrs, type ShortcutName } from '../shortcuts';

/** Keyboard navigation for a list of menu buttons inside a popover. */
function menuKeys(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('.menu-item'));
  if (!items.length) return;
  e.preventDefault();
  const i = items.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
    : e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
  items[next]?.focus();
}

export function MenuSearch({ value, onChange, placeholder, label, onEnter }: {
  value: string; onChange: (v: string) => void; placeholder: string; label: string; onEnter: () => void;
}) {
  return (
    <label className="menu-search">
      <Icon d={I.search} size={14} color="var(--text-4)" />
      <span className="sr">{label}</span>
      <input type="text" autoComplete="off" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } }} />
    </label>
  );
}

export function MenuList({ children, label }: { children: ReactNode; label?: string }) {
  return <div role="menu" aria-label={label} onKeyDown={menuKeys}>{children}</div>;
}

/** What a menu needs to open somewhere: a trigger button, or a list row a shortcut opened it from. */
interface MenuPlace {
  anchor: RefObject<HTMLElement | null>; open: boolean; onClose: () => void;
  /** Focus goes back here on close when the anchor cannot take it (a row's cell). */
  returnFocus?: RefObject<HTMLElement | null>;
  align?: 'start' | 'end';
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
          <button key={String(o.value)} type="button" role="menuitemradio" aria-checked={o.value === value} className="menu-item"
            aria-keyshortcuts={o.key} onClick={() => pick(o.value)}>
            {o.icon}
            <span style={{ flex: '1 1 auto', display: 'flex', alignItems: 'center', gap: 6 }}>{o.label}{o.after}</span>
            <span aria-hidden="true" className="menu-tick">{o.value === value && <Icon d={I.check} size={14} color="var(--text-3)" />}</span>
            {o.key && <span aria-hidden="true" className="menu-key">{o.key}</span>}
          </button>
        ))}
      </MenuList>
    </Popover>
  );
}

export function SelectMenu<T extends string | number>({ value, options, onChange, children, label, className = 'chip-btn', shortcut }: {
  value: T; options: Option<T>[]; onChange: (v: T) => void; children: ReactNode; label: string; className?: string; shortcut?: ShortcutName;
}) {
  const pop = usePopover();
  return (
    <>
      <button ref={pop.anchor} type="button" className={className} aria-haspopup="menu" aria-expanded={pop.open} aria-label={label} onClick={pop.toggle} {...shortcutAttrs(shortcut)}>{children}</button>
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

/** `assignees`, when the task has them, words In progress as Running or Doing. */
/** `unset`: the value is the default nobody chose (a new task's), so it shows as an empty field's placeholder does. */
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

const lock = <span className="sb-lock" aria-label="Private"><Icon d={I.lock} size={11} sw={1.5} /></span>;

/** Projects you can put a task in, plus the one it is in now. "" is no project. */
function useProjectOptions(value: string | null) {
  const { ws } = useWs();
  const projects = (useProjects(ws).data ?? []).filter((p) => (!p.archived_at && canOpen(p)) || p.id === value);
  const options: Option<string>[] = [
    { value: '', label: 'No project', icon: <ProjectIcon icon={null} color="var(--text-5)" size={13} /> },
    ...projects.map((p: Project) => ({ value: p.id, label: p.name, icon: <ProjectMark project={p} size={13} />, ...(p.private ? { after: lock } : {}) })),
  ];
  return { options, current: projects.find((p) => p.id === value) };
}

export function ProjectMenu({ value, onChange, ...place }: MenuPlace & { value: string | null; onChange: (id: string | null) => void }) {
  const { options } = useProjectOptions(value);
  return <SelectPopover {...place} value={value ?? ''} options={options} onChange={(v) => onChange(v || null)} label="Project" />;
}

export function ProjectPicker({ value, onChange, className, placeholder = 'No project', shortcut }: { value: string | null; onChange: (id: string | null) => void; className?: string; placeholder?: string; shortcut?: ShortcutName }) {
  const { options, current } = useProjectOptions(value);
  return (
    <SelectMenu value={value ?? ''} options={options} onChange={(v) => onChange(v || null)} label="Project" className={className} shortcut={shortcut}>
      {current ? <><ProjectMark project={current} size={13} /><span className="ellipsis" title={current.name}>{current.name}</span>{current.private && lock}</> : <><ProjectIcon icon={null} color="var(--text-5)" size={13} /><span className="ctl-ph">{placeholder}</span></>}
    </SelectMenu>
  );
}

/** Multi-select labels by name, with "Create" for a new one (the server creates labels by name). */
export function LabelsMenu({ value, onChange, ...place }: MenuPlace & { value: string[]; onChange: (names: string[]) => void }) {
  const { ws } = useWs();
  const labels = useLabels(ws).data ?? [];
  const [q, setQ] = useState('');
  const lower = value.map((v) => v.toLowerCase());
  const shown = labels.filter((l) => l.name.toLowerCase().includes(q.toLowerCase()));
  const exact = labels.some((l) => l.name.toLowerCase() === q.trim().toLowerCase());
  const toggle = (name: string) => onChange(lower.includes(name.toLowerCase()) ? value.filter((v) => v.toLowerCase() !== name.toLowerCase()) : [...value, name]);
  return (
    <Popover anchor={place.anchor} returnFocus={place.returnFocus} open={place.open} onClose={() => { place.onClose(); setQ(''); }} label="Labels" width={240} align={place.align}>
      <MenuSearch value={q} onChange={setQ} placeholder="Label…" label="Search or create labels"
        onEnter={() => { if (q.trim()) { toggle(exact ? labels.find((l) => l.name.toLowerCase() === q.trim().toLowerCase())!.name : q.trim()); setQ(''); } }} />
      <MenuList>
        {shown.map((l: Label) => (
          <button key={l.id} type="button" role="menuitemcheckbox" aria-checked={lower.includes(l.name.toLowerCase())} className="menu-item" onClick={() => toggle(l.name)}>
            <span aria-hidden="true" className="menu-glyph"><span style={{ width: 8, height: 8, borderRadius: '50%', background: l.color }} /></span>
            <span className="ellipsis grow">{l.name}</span>
            <span aria-hidden="true" className="menu-tick">{lower.includes(l.name.toLowerCase()) && <Icon d={I.check} size={12} sw={1.8} />}</span>
          </button>
        ))}
        {/* Labels picked here that do not exist yet (created with the task): listed so they can be unticked. */}
        {value.filter((v) => !labels.some((l) => l.name.toLowerCase() === v.toLowerCase()) && v.toLowerCase().includes(q.toLowerCase())).map((v) => (
          <button key={`new:${v}`} type="button" role="menuitemcheckbox" aria-checked className="menu-item" onClick={() => toggle(v)}>
            <span aria-hidden="true" className="menu-glyph"><span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--text-4)' }} /></span>
            <span className="ellipsis grow">{v}</span>
            <span className="hint">New</span>
            <span aria-hidden="true" className="menu-tick"><Icon d={I.check} size={12} sw={1.8} /></span>
          </button>
        ))}
        {q.trim() && !exact && !lower.includes(q.trim().toLowerCase()) && (
          <button type="button" className="menu-item" onClick={() => { toggle(q.trim()); setQ(''); }}>
            <span className="menu-glyph"><Icon d={I.plus} size={14} color="var(--text-3)" /></span>
            <span className="ellipsis">Create “{q.trim()}”</span>
          </button>
        )}
        {!shown.length && !q && <span className="menu-heading">No labels yet. Type to create one.</span>}
      </MenuList>
    </Popover>
  );
}

export function LabelsPicker({ value, onChange, children, className = 'chip-btn', shortcut }: { value: string[]; onChange: (names: string[]) => void; children: ReactNode; className?: string; shortcut?: ShortcutName }) {
  const pop = usePopover();
  return (
    <>
      <button ref={pop.anchor} type="button" className={className} aria-haspopup="dialog" aria-expanded={pop.open} onClick={pop.toggle} aria-label="Labels" {...shortcutAttrs(shortcut)}>{children}</button>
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
  const [q, setQ] = useState('');
  const close = () => { place.onClose(); setQ(''); };
  const me = info.you.actorId;
  // People already on the task stay listed so they can be unticked, even after they left.
  const leftButAssigned = value.flatMap((id) => (active.some((a) => a.id === id) ? [] : info.actors.filter((a) => a.id === id && a.kind === 'user')));
  const people = [...active, ...leftButAssigned].filter((a) => a.kind === 'user' && a.id !== me && inProject(a));
  const mine = active.filter((a) => a.kind === 'agent' && a.ownerId === me);
  const you: ActorRef = info.actors.find((a) => a.id === me) ?? { id: me, name: info.you.name, kind: info.you.kind, avatarUrl: info.you.avatarUrl };
  const needle = q.trim().toLowerCase();
  const match = (a: ActorRef) => !needle || a.name.toLowerCase().includes(needle) || (!!a.app && (APP_NAMES[a.app] ?? '').toLowerCase().includes(needle));
  const mineShown = mine.filter(match);
  const youShown = !needle || 'you'.startsWith(needle) || match(you) || mineShown.length > 0;
  const peopleShown = people.filter(match);
  const toggle = (id: string) => {
    if (value.includes(id)) onChange(value.filter((v) => v !== id), { removed: id });
    else onChange(single ? [id] : [...value, id], { added: id });
    if (single) close();
  };
  const row = (a: ActorRef, opts: { label?: string; nested?: boolean; last?: boolean } = {}) => {
    const on = value.includes(a.id);
    const sub = a.kind === 'agent' && a.app && APP_NAMES[a.app] && APP_NAMES[a.app] !== a.name ? APP_NAMES[a.app] : undefined;
    return (
      <button key={a.id} type="button" role="menuitemcheckbox" aria-checked={on} className={`menu-item${opts.nested ? ' nested' : ''}`} onClick={() => toggle(a.id)}>
        {opts.nested && <span aria-hidden="true" className={`menu-rail${opts.last ? ' last' : ''}`}><span /></span>}
        <Avatar actor={a} />
        <span className="ellipsis grow">{opts.label ?? a.name}</span>
        {sub && <span className="hint">{sub}</span>}
        <span aria-hidden="true" className="menu-tick">{on && <Icon d={I.check} size={12} sw={1.8} />}</span>
      </button>
    );
  };
  const first = youShown && (!needle || match(you) || 'you'.startsWith(needle)) ? you : mineShown[0] ?? peopleShown[0];
  // An app's agents (Grok Bot's sub-agents, Claude's routines) sit together; their logo and names tell them apart.
  const byApp = [...mineShown].sort((a, b) => (a.app ?? '').localeCompare(b.app ?? ''));
  return (
    <Popover anchor={place.anchor} returnFocus={place.returnFocus} open={place.open} onClose={close} label={title} width={300} align={place.align ?? 'end'}>
      <MenuSearch value={q} onChange={setQ} placeholder={`${title}…`} label="Search people and your agents"
        onEnter={() => { if (first) { toggle(first.id); setQ(''); } }} />
      <MenuList>
        {youShown && row(you, { label: 'You' })}
        {byApp.map((a, i) => row(a, { nested: true, last: i === byApp.length - 1 }))}
        {youShown && peopleShown.length > 0 && <span className="menu-gap" />}
        {peopleShown.map((a) => row(a))}
        {!youShown && !peopleShown.length && <span className="menu-heading">Nobody matches “{q}”.</span>}
        {canConnect && (
          <>
            <span className="menu-sep" />
            <button type="button" className="menu-item" style={{ color: 'var(--text-3)' }} onClick={() => { close(); shell.connectAgent(); }}>
              <span aria-hidden="true" style={{ width: 20, display: 'flex', justifyContent: 'center' }}><Icon d={I.plus} size={12} sw={1.6} /></span>
              <span className="grow">Connect an agent…</span>
            </button>
          </>
        )}
      </MenuList>
    </Popover>
  );
}

export function AssigneePicker({ value, onChange, children, className = 'icon-btn', align = 'end', projectId, single = false, label = 'Assign', title = 'Assign to', shortcut }: {
  value: string[]; onChange: (ids: string[], changed: { added?: string; removed?: string }) => void; children: ReactNode; className?: string; align?: 'start' | 'end';
  projectId?: string | null; single?: boolean; label?: string; title?: string; shortcut?: ShortcutName;
}) {
  const pop = usePopover();
  return (
    <>
      <button ref={pop.anchor} type="button" className={className} aria-label={label} aria-haspopup="dialog" aria-expanded={pop.open} onClick={pop.toggle} {...shortcutAttrs(shortcut)}>{children}</button>
      <AssigneeMenu anchor={pop.anchor} open={pop.open} onClose={pop.close} align={align} value={value} onChange={onChange} projectId={projectId} single={single} title={title} />
    </>
  );
}
