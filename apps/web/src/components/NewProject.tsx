import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { suggestProjectIcon } from '@helmspace/core/project-icons';
import { api, ApiError, wsPath } from '../api';
import { refreshActive, useActiveActors, useWs } from '../data';
import { errorMessage, useFitHeight } from '../lib';
import { toast } from '../toast';
import { SWATCHES } from './ColorPicker';
import { ProjectIconPicker } from './ProjectIcon';
import { DialogHead, Modal } from '../ui/Popover';
import { Avatar } from './Avatar';
import { I, Icon } from './icons';

/** Mounted only while open, so every project starts blank (with a random color). */
export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const { ws } = useWs();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [color, setColor] = useState(() => SWATCHES[Math.floor(Math.random() * SWATCHES.length)]!);
  // The glyph follows the name until someone picks one.
  const [pickedIcon, setPickedIcon] = useState<string | null>(null);
  const icon = pickedIcon ?? suggestProjectIcon(name);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [isPrivate, setPrivate] = useState(false);
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [brief, setBrief] = useState('');
  const briefField = useRef<HTMLTextAreaElement>(null);
  useFitHeight(briefField, brief);

  const create = async () => {
    const n = name.trim();
    if (!n || busy) return;
    setBusy(true);
    setError('');
    try {
      const project = await api.post<{ id: string; name: string }>(wsPath(ws, '/projects'), { name: n, color, icon, ...(brief.trim() ? { description: brief } : {}), ...(isPrivate ? { private: true, memberIds } : {}) });
      await refreshActive(qc, ws);
      onClose();
      toast(`Created ${project.name}`);
      navigate(`/w/${ws}/projects/${project.id}`);
    } catch (e) {
      setBusy(false);
      setError(e instanceof ApiError && e.code === 'conflict'
        ? `There is already a project named “${n}”. If it is archived, restore it from Projects.`
        : errorMessage(e, 'Could not create the project. Try again.'));
    }
  };

  return (
    <Modal open onClose={onClose} label="New project" width={460}>
      <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <DialogHead title="New project" onClose={onClose} />
        <div className="dlg-body sf-body">
          {/* Written like the page it becomes: the icon, the name and the brief, with no boxes, as the schedule form does. */}
          <div className="stack-sm">
            <span className="pi-field np-icon"><ProjectIconPicker icon={icon} color={color} onChange={(v) => { if (v.icon) setPickedIcon(v.icon); if (v.color) setColor(v.color); }} /></span>
            <input className="sf-title" data-autofocus aria-label="Project name" maxLength={80} placeholder="Project name" value={name}
              aria-invalid={!!error || undefined} aria-describedby={error ? 'np-error' : undefined}
              onChange={(e) => { setName(e.target.value); setError(''); }} />
            {error && <p id="np-error" className="error-text" role="alert">{error}</p>}
            <textarea ref={briefField} className="sf-brief np-brief" aria-label="Brief" rows={2} maxLength={20_000} spellCheck
              placeholder="Add a brief: goals and context for this project" value={brief}
              onChange={(e) => setBrief(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
          </div>
          <WhoCanSee isPrivate={isPrivate} onPrivate={setPrivate} memberIds={memberIds} onMembers={setMemberIds} />
        </div>
        <div className="dlg-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!name.trim() || busy}>{busy ? 'Creating…' : 'Create project'}</button>
        </div>
      </form>
    </Modal>
  );
}

function WhoCanSee({ isPrivate, onPrivate, memberIds, onMembers }: {
  isPrivate: boolean; onPrivate: (v: boolean) => void; memberIds: string[]; onMembers: (ids: string[]) => void;
}) {
  const { ws, info, actors } = useWs();
  const me = info.you.actorId;
  const people = (useActiveActors(ws).data ?? []).filter((a) => a.kind === 'user' && a.id !== me);
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const matches = needle ? people.filter((p) => !memberIds.includes(p.id) && p.name.toLowerCase().includes(needle)).slice(0, 5) : [];
  const add = (id: string) => { onMembers([...memberIds, id]); setQ(''); };
  const you = actors.get(me);
  const option = (value: boolean, label: string, icon: string) => (
    <button type="button" role="radio" aria-checked={isPrivate === value} className={`np-opt${isPrivate === value ? ' on' : ''}`} onClick={() => onPrivate(value)}>
      <Icon d={icon} size={14} sw={1.3} />
      <span className="grow">{label}</span>
      <span aria-hidden="true" className="menu-tick">{isPrivate === value && <Icon d={I.check} size={12} sw={1.8} />}</span>
    </button>
  );
  return (
    <div role="radiogroup" aria-label="Who can see it" className="np-access">
      <span className="np-label">Who can see it</span>
      {option(false, `Everyone in ${info.name}`, I.globe)}
      {option(true, 'Only people you add', I.lock)}
      {isPrivate && (
        <div className="np-people">
          {you && <div className="np-person"><Avatar actor={you} /><span className="grow">You</span></div>}
          {memberIds.flatMap((id) => actors.get(id) ?? []).map((p) => (
            <div key={p.id} className="np-person">
              <Avatar actor={p} />
              <span className="ellipsis grow">{p.name}</span>
              <button type="button" className="pa-remove" aria-label={`Remove ${p.name}`} onClick={() => onMembers(memberIds.filter((m) => m !== p.id))}><Icon d={I.x} size={11} sw={1.6} /></button>
            </div>
          ))}
          <label className="np-person np-add">
            <span aria-hidden="true" className="menu-glyph"><Icon d={I.plus} size={12} sw={1.6} /></span>
            <span className="sr">Add people</span>
            <input type="text" autoComplete="off" placeholder="Add people…" value={q} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (matches[0]) add(matches[0].id); } }} />
          </label>
          {matches.map((p) => (
            <button key={p.id} type="button" className="np-person np-match" onClick={() => add(p.id)}>
              <Avatar actor={p} />
              <span className="ellipsis grow">{p.name}</span>
              <span className="hint">Add</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
