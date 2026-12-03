import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, wsPath, type TaskSummary } from '../api';
import { canOpen, keys, useProjects, useWs } from '../data';
import { canConnectAgents, STATUS } from '../lib';
import { HandIcon, I, Icon, StatusIcon } from './icons';
import { Modal } from '../ui/Popover';
import { useShell } from './Shell';
import { ProjectIcon, ProjectMark } from './ProjectIcon';

type Item = { key: string; group: string; label: string; icon: ReactNode; ref?: string; hint?: ReactNode; words?: string; run: () => void };

/** ⌘K: search tasks by text or reference, or jump somewhere. Mounted only while open, so it always starts empty. */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const { ws, info } = useWs();
  const navigate = useNavigate();
  const shell = useShell();
  const projects = useProjects(ws).data;
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  // The highlighted row by key, so results arriving while you type do not move it; none means the first row.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(q.trim()), 150);
    return () => window.clearTimeout(t);
  }, [q]);
  const results = useQuery({
    queryKey: keys.search(ws, debounced),
    queryFn: () => api.get<TaskSummary[]>(wsPath(ws, `/search?q=${encodeURIComponent(debounced)}&limit=12`)),
    enabled: debounced.length > 0,
  });
  const canConnect = canConnectAgents(info);

  const items = useMemo(() => {
    const go = (to: string) => () => { onClose(); navigate(to); };
    const glyph = (d: string, sw = 1.4) => <Icon d={d} size={14} sw={sw} color="var(--text-3)" />;
    const commands: Item[] = [
      { key: 'new', group: 'Actions', label: 'New task', icon: glyph(I.plus, 1.6), hint: <kbd>C</kbd>, words: 'create add', run: () => { onClose(); shell.newTask(); } },
      ...(canConnect ? [{ key: 'agents', group: 'Actions', label: 'Connect an agent', icon: glyph(I.link), words: 'mcp claude grok add agent', run: () => { onClose(); shell.connectAgent(); } }] : []),
      { key: 'workspace', group: 'Actions', label: 'New workspace', icon: glyph(I.plus, 1.6), words: 'new workspace team company', run: () => { onClose(); shell.createWorkspace(); } },
      { key: 'project', group: 'Actions', label: 'New project', icon: glyph(I.plus, 1.6), words: 'add project campaign', run: () => { onClose(); shell.newProject(); } },
      { key: 'inbox', group: 'Go to', label: 'Inbox', icon: glyph(I.inbox), run: go(`/w/${ws}/inbox`) },
      { key: 'attention', group: 'Go to', label: 'Needs attention', icon: <HandIcon size={14} sw={2.1} color="var(--text-3)" />, words: 'review hand', run: go(`/w/${ws}/attention`) },
      { key: 'tasks', group: 'Go to', label: 'All tasks', icon: glyph(I.list), run: go(`/w/${ws}/tasks`) },
      { key: 'scheduled', group: 'Go to', label: 'Scheduled', icon: glyph(I.clock), words: 'recurring schedules', run: go(`/w/${ws}/scheduled`) },
      { key: 'projects', group: 'Go to', label: 'Projects', icon: <ProjectIcon icon="flag" color="var(--text-3)" size={14} />, words: 'all projects status lead', run: go(`/w/${ws}/projects`) },
      ...(projects ?? []).filter((p) => !p.archived_at && canOpen(p)).map((p): Item => ({
        key: `p:${p.id}`, group: 'Go to', label: p.name, words: 'project',
        icon: <ProjectMark project={p} size={14} />,
        hint: <span className="hint">Project</span>, run: go(`/w/${ws}/projects/${p.id}`),
      })),
      { key: 'shortcuts', group: 'Actions', label: 'Keyboard shortcuts', icon: glyph(I.keyboard), hint: <kbd>?</kbd>, words: 'keys hotkeys help', run: () => { onClose(); shell.shortcuts(); } },
      { key: 'settings', group: 'Go to', label: 'Settings', icon: glyph(I.settings), hint: <kbd>⌘,</kbd>, words: 'preferences members labels', run: go(`/w/${ws}/settings/agents`) },
    ];
    const ql = q.trim().toLowerCase();
    const tasks: Item[] = (debounced ? results.data ?? [] : []).map((t) => ({
      key: t.id, group: 'Tasks', label: t.title, icon: <StatusIcon status={t.status} assignees={t.assignees} />, ref: t.ref,
      hint: t.statusNote ? <span className="hint ellipsis" style={{ maxWidth: 180, color: STATUS[t.status].chip }}>{t.statusNote}</span> : undefined,
      run: go(`/w/${ws}/t/${t.ref}`),
    }));
    return [...tasks, ...commands.filter((c) => !ql || `${c.label} ${c.words ?? ''}`.toLowerCase().includes(ql))];
  }, [results.data, debounced, q, ws, navigate, onClose, shell, projects, canConnect]);

  const index = Math.max(0, items.findIndex((it) => it.key === activeKey));
  const move = (by: number) => setActiveKey(items[Math.max(0, Math.min(items.length - 1, index + by))]?.key ?? null);
  useEffect(() => {
    list.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const searching = !!debounced && results.isFetching && !results.data;
  const noTasks = !!debounced && results.data?.length === 0;

  return (
    <Modal open onClose={onClose} label="Search" width={620}>
      <div onKeyDown={(e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
        if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); items[index]?.run(); }
      }}>
        <div className="palette-input">
          <Icon d={I.search} />
          <input aria-label="Search tasks or run a command" placeholder="Search tasks or run a command" value={q} onChange={(e) => { setQ(e.target.value); setActiveKey(null); }}
            role="combobox" aria-expanded="true" aria-controls="palette-list" aria-autocomplete="list" aria-activedescendant={items[index] ? `pal-${items[index]!.key}` : undefined} />
          <kbd aria-hidden="true">esc</kbd>
        </div>
        <div id="palette-list" ref={list} role="listbox" aria-label="Results" className="palette-list">
          {searching && <div className="menu-heading">Searching…</div>}
          {noTasks && <div className="menu-heading">No tasks match “{debounced}”.</div>}
          {items.length === 0 && !searching && !noTasks && <div className="menu-empty">Nothing matches “{q.trim()}”.</div>}
          {items.map((it, i) => (
            <div key={it.key} role="presentation">
              {it.group !== items[i - 1]?.group && <div role="presentation" className="menu-heading" style={i > 0 ? { marginTop: 4 } : undefined}>{it.group}</div>}
              <button id={`pal-${it.key}`} data-i={i} type="button" role="option" aria-selected={i === index} tabIndex={-1}
                className={`menu-item${i === index ? ' focus' : ''}`} onMouseMove={() => i !== index && setActiveKey(it.key)} onClick={it.run}>
                {it.ref && <span className="ref">{it.ref}</span>}
                {it.icon}
                <span className="ellipsis grow">{it.label}</span>
                {it.hint}
              </button>
            </div>
          ))}
        </div>
        <div className="palette-foot" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd>to move</span>
          <span><kbd>↵</kbd>to open</span>
          <span style={{ marginLeft: 'auto' }}><kbd>C</kbd>new task from anywhere</span>
        </div>
      </div>
    </Modal>
  );
}
