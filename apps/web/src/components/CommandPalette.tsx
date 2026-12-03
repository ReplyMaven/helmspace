import { useQuery } from '@tanstack/react-query';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, wsPath, type TaskSummary } from '../api';
import { canOpen, keys, useProjects, useWs } from '../data';
import { useActiveOption, useDebouncedValue, useQueryView } from '../hooks';
import { canConnectAgents, STATUS } from '../lib';
import type { ShortcutName } from '../shortcuts';
import { Dialog, Kbd, MenuEmpty, MenuHeading, MenuItem, SearchField } from '../ui';
import { HandIcon, I, Icon } from './icons';
import { useShell } from './Shell';
import { ProjectIcon, ProjectMark } from './ProjectIcon';
import { TaskLine } from './TaskLine';

type Item = { key: string; group: string; label: ReactNode; icon?: ReactNode; hint?: ReactNode; kbd?: ShortcutName; text?: string; words?: string; run: () => void };

/** ⌘K: search tasks by text or reference, or jump somewhere. Mounted only while open, so it always starts empty. */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const { ws, info } = useWs();
  const navigate = useNavigate();
  const shell = useShell();
  const projects = useProjects(ws).data;
  const listId = useId();
  const [q, setQ] = useState('');
  const debounced = useDebouncedValue(q.trim(), 150);
  const results = useQuery({
    queryKey: keys.search(ws, debounced),
    queryFn: () => api.get<TaskSummary[]>(wsPath(ws, `/search?q=${encodeURIComponent(debounced)}&limit=12`)),
    enabled: debounced.length > 0,
  });
  const found = useQueryView(results);
  const search = debounced ? found : null;
  const canConnect = canConnectAgents(info);

  const items = useMemo(() => {
    const go = (to: string) => () => { onClose(); navigate(to); };
    const glyph = (d: string, sw = 1.4) => <Icon d={d} size={14} sw={sw} color="var(--text-3)" />;
    const commands: Item[] = [
      { key: 'new', group: 'Actions', label: 'New task', icon: glyph(I.plus, 1.6), kbd: 'newTask', words: 'create add', run: () => { onClose(); shell.newTask(); } },
      ...(canConnect ? [{ key: 'agents', group: 'Actions', label: 'Connect an agent', icon: glyph(I.link), words: 'mcp claude grok add agent', run: () => { onClose(); shell.connectAgent(); } }] : []),
      { key: 'workspace', group: 'Actions', label: 'New workspace', icon: glyph(I.plus, 1.6), words: 'new workspace team company', run: () => { onClose(); shell.createWorkspace(); } },
      { key: 'project', group: 'Actions', label: 'New project', icon: glyph(I.plus, 1.6), words: 'add project campaign', run: () => { onClose(); shell.newProject(); } },
      { key: 'inbox', group: 'Go to', label: 'Inbox', icon: glyph(I.inbox), run: go(`/w/${ws}/inbox`) },
      { key: 'attention', group: 'Go to', label: 'Needs attention', icon: <HandIcon size={14} sw={2.1} color="var(--text-3)" />, words: 'review hand', run: go(`/w/${ws}/attention`) },
      { key: 'tasks', group: 'Go to', label: 'All tasks', icon: glyph(I.list), run: go(`/w/${ws}/tasks`) },
      { key: 'scheduled', group: 'Go to', label: 'Scheduled', icon: glyph(I.clock), words: 'recurring schedules', run: go(`/w/${ws}/scheduled`) },
      { key: 'projects', group: 'Go to', label: 'Projects', icon: <ProjectIcon icon="flag" color="var(--text-3)" size={14} />, words: 'all projects status lead', run: go(`/w/${ws}/projects`) },
      ...(projects ?? []).filter((p) => !p.archived_at && canOpen(p)).map((p): Item => ({
        key: `p:${p.id}`, group: 'Go to', label: <span className="ellipsis">{p.name}</span>, text: p.name, words: 'project',
        icon: <ProjectMark project={p} size={14} />, hint: 'Project', run: go(`/w/${ws}/projects/${p.id}`),
      })),
      { key: 'shortcuts', group: 'Actions', label: 'Keyboard shortcuts', icon: glyph(I.keyboard), kbd: 'help', words: 'keys hotkeys help', run: () => { onClose(); shell.shortcuts(); } },
      { key: 'settings', group: 'Go to', label: 'Settings', icon: glyph(I.settings), kbd: 'settings', words: 'preferences members labels', run: go(`/w/${ws}/settings/agents`) },
    ];
    const ql = q.trim().toLowerCase();
    const tasks: Item[] = (debounced ? results.data ?? [] : []).map((t) => ({
      key: t.id, group: 'Tasks', run: go(`/w/${ws}/t/${t.ref}`),
      label: <TaskLine status={t.status} assignees={t.assignees} taskRef={t.ref} title={t.title} note={t.statusNote} noteColor={STATUS[t.status].chip} refSm />,
    }));
    return [...tasks, ...commands.filter((c) => !ql || `${c.text ?? c.label} ${c.words ?? ''}`.toLowerCase().includes(ql))];
  }, [results.data, debounced, q, ws, navigate, onClose, shell, projects, canConnect]);

  const opt = useActiveOption({ items, getKey: (it) => it.key, onPick: (it) => it.run() });

  return (
    <Dialog onClose={onClose} label="Search" width={620}>
      <div className="palette-top">
        <SearchField variant="bare" value={q} onChange={(v) => { setQ(v); opt.setActiveKey(undefined); }} autoFocus
          label="Search tasks or run a command" placeholder="Search tasks or run a command"
          role="combobox" aria-expanded aria-controls={listId} aria-autocomplete="list" aria-activedescendant={opt.activeId}
          onKeyDown={(e) => { opt.onKeyDown(e); }} />
        <Kbd keys="esc" />
      </div>
      <div id={listId} role="listbox" aria-label="Results" className="palette-list">
        {search === 'loading' && <MenuEmpty>Searching…</MenuEmpty>}
        {search === 'empty' && <MenuEmpty>No tasks match “{debounced}”.</MenuEmpty>}
        {search === 'error' && <MenuEmpty>Could not search tasks. Try again.</MenuEmpty>}
        {items.length === 0 && (!search || search === 'ready') && <MenuEmpty>Nothing matches “{q.trim()}”.</MenuEmpty>}
        {items.map((it, i) => {
          const o = opt.optionProps(it, i);
          return (
            <div key={it.key} role="presentation" onMouseDown={o.onMouseDown} onMouseMove={o.onMouseMove}>
              {it.group !== items[i - 1]?.group && <MenuHeading>{it.group}</MenuHeading>}
              <MenuItem id={o.id} role="option" className={i === opt.activeIndex ? 'focus' : undefined}
                icon={it.icon} label={it.label} hint={it.hint} kbd={it.kbd} onSelect={it.run} />
            </div>
          );
        })}
      </div>
      <div className="palette-foot" aria-hidden="true">
        <span><Kbd keys="↑" /><Kbd keys="↓" />to move</span>
        <span><Kbd keys="↵" />to open</span>
        <span className="palette-foot-end"><Kbd shortcut="newTask" />new task from anywhere</span>
      </div>
    </Dialog>
  );
}
