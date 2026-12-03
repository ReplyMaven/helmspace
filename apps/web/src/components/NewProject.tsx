import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { suggestProjectIcon } from '@helmspace/core/project-icons';
import { api, ApiError, wsPath } from '../api';
import { refreshActive, useWs } from '../data';
import { useAsyncForm } from '../hooks';
import { toast } from '../toast';
import { Caption, DocBody, DocTitle, ErrorText, FormDialog } from '../ui';
import { SWATCHES } from './ColorPicker';
import { AccessChoice, ProjectMembers } from './ProjectAccess';
import { ProjectIconPicker } from './ProjectIcon';

/** Mounted only while open, so every project starts blank (with a random color). */
export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const { ws, info } = useWs();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [color, setColor] = useState(() => SWATCHES[Math.floor(Math.random() * SWATCHES.length)]!);
  // The glyph follows the name until someone picks one.
  const [pickedIcon, setPickedIcon] = useState<string | null>(null);
  const icon = pickedIcon ?? suggestProjectIcon(name);
  const [isPrivate, setPrivate] = useState(false);
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [brief, setBrief] = useState('');
  const n = name.trim();

  const form = useAsyncForm(async () => {
    const project = await api.post<{ id: string; name: string }>(wsPath(ws, '/projects'), { name: n, color, icon, ...(brief.trim() ? { description: brief } : {}), ...(isPrivate ? { private: true, memberIds } : {}) });
    await refreshActive(qc, ws);
    return project;
  }, {
    fallback: 'Could not create the project. Try again.',
    error: (e) => (e instanceof ApiError && e.code === 'conflict' ? `There is already a project named “${n}”. If it is archived, restore it from Projects.` : undefined),
    onDone: (project) => {
      onClose();
      toast(`Created ${project.name}`);
      navigate(`/w/${ws}/projects/${project.id}`);
    },
  });
  const onSubmit = (e?: FormEvent) => { e?.preventDefault(); if (n) void form.submit(); };

  return (
    <FormDialog title="New project" onClose={onClose} form={{ busy: form.busy, onSubmit }} canSubmit={!!n}
      submitLabel="Create project" busyLabel="Creating…" dirty={!!(n || brief.trim() || memberIds.length)} bodyClassName="sf-body">
      {/* Written like the page it becomes: the icon, the name and the brief, with no boxes, as the schedule form does. */}
      <div className="stack-sm">
        <ProjectIconPicker className="np-icon" icon={icon} color={color} onChange={(v) => { if (v.icon) setPickedIcon(v.icon); if (v.color) setColor(v.color); }} />
        <DocTitle data-autofocus aria-label="Project name" maxLength={80} placeholder="Project name" value={name}
          aria-invalid={!!form.error || undefined} aria-describedby={form.error ? 'np-error' : undefined}
          onChange={(e) => { setName(e.target.value); form.clearError(); }} />
        {form.error && <ErrorText id="np-error">{form.error}</ErrorText>}
        <DocBody aria-label="Brief" rows={2} maxLength={20_000} placeholder="Add a brief: goals and context for this project" value={brief}
          onChange={(e) => setBrief(e.target.value)} />
      </div>
      <div className="np-access">
        <Caption>Who can see it</Caption>
        <AccessChoice label="Who can see it" isPrivate={isPrivate} onChange={setPrivate} privateLabel="Only people you add" />
        {isPrivate && (
          <ProjectMembers memberIds={[info.you.actorId, ...memberIds]}
            onAdd={(id) => setMemberIds((ids) => [...ids, id])} onRemove={(id) => setMemberIds((ids) => ids.filter((m) => m !== id))} />
        )}
      </div>
    </FormDialog>
  );
}
