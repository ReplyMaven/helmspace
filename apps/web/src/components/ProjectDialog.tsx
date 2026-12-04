import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { suggestProjectIcon } from '@helmspace/core/project-icons';
import { api, ApiError, wsPath, type Project } from '../api';
import { useProject, useProjects, useWs } from '../data';
import { useAsyncForm, useNamedEdits, useWsAction } from '../hooks';
import { Button, Caption, DocTitle, ErrorText, FormDialog } from '../ui';
import { SWATCHES } from './ColorPicker';
import { MarkdownField } from './MarkdownField';
import { AccessChoice, ProjectMembers } from './ProjectAccess';
import { ProjectIconPicker } from './ProjectIcon';

/** A project as the form holds it. `icon` null follows the name until someone picks one. */
/** The server's limit for a brief (projectBrief in packages/core). */
const BRIEF_MAX = 20_000;

type Draft = { name: string; color: string; icon: string | null; brief: string; isPrivate: boolean; memberIds: string[] };
const shownIcon = (d: Draft) => d.icon ?? suggestProjectIcon(d.name);

/**
 * A project written like the page it becomes: the icon, the name and the brief, with no boxes, as the schedule form
 * does; then who can see it. New project and Project settings both use it.
 */
function ProjectFields({ draft, set, error, privateLabel, name, briefLoading }: {
  draft: Draft; set: (patch: Partial<Draft>) => void; error: string; privateLabel: string;
  /** The saved name, for screen readers; none yet for a new project. */
  name?: string;
  /** The saved brief is still on its way, so it can't be edited yet. */
  briefLoading?: boolean;
}) {
  const { actors } = useWs();
  const over = draft.brief.length - BRIEF_MAX;
  return (
    <>
      <div className="stack-sm">
        <ProjectIconPicker className="np-icon" icon={shownIcon(draft)} color={draft.color} name={name}
          onChange={(v) => set({ ...(v.icon ? { icon: v.icon } : {}), ...(v.color ? { color: v.color } : {}) })} />
        <DocTitle data-autofocus aria-label="Project name" maxLength={80} placeholder="Project name" value={draft.name}
          aria-invalid={!!error || undefined} aria-describedby={error ? 'pf-error' : undefined}
          onChange={(e) => set({ name: e.target.value })} />
        {error && <ErrorText id="pf-error">{error}</ErrorText>}
        <MarkdownField className="doc-body np-brief" label="Brief" disabled={briefLoading} actors={actors}
          placeholder={briefLoading ? '' : 'Add a brief: goals and context for this project'} value={draft.brief}
          onChange={(brief) => set({ brief })} />
        {over > 0 && <ErrorText>The brief is {over.toLocaleString()} characters over the limit of {BRIEF_MAX.toLocaleString()}.</ErrorText>}
      </div>
      <div className="np-access">
        <Caption>Who can see it</Caption>
        <AccessChoice label="Who can see it" isPrivate={draft.isPrivate} onChange={(v) => set({ isPrivate: v })} privateLabel={privateLabel} />
        {draft.isPrivate && (
          <ProjectMembers name={name} memberIds={draft.memberIds}
            onAdd={(id) => set({ memberIds: [...draft.memberIds, id] })}
            onRemove={(id) => set({ memberIds: draft.memberIds.filter((m) => m !== id) })} />
        )}
      </div>
    </>
  );
}

/** Mounted only while open, so every project starts blank (with a random color). */
export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const { ws, info } = useWs();
  const me = info.you.actorId;
  const navigate = useNavigate();
  const [draft, setDraft] = useState<Draft>(() => ({
    name: '', color: SWATCHES[Math.floor(Math.random() * SWATCHES.length)]!, icon: null, brief: '', isPrivate: false, memberIds: [me],
  }));
  const n = draft.name.trim();

  const form = useAsyncForm(() => api.post<{ id: string; name: string }>(wsPath(ws, '/projects'), {
    name: n, color: draft.color, icon: shownIcon(draft),
    ...(draft.brief.trim() ? { description: draft.brief } : {}),
    ...(draft.isPrivate ? { private: true, memberIds: draft.memberIds.filter((id) => id !== me) } : {}),
  }), {
    fallback: 'Could not create the project. Try again.', settle: true, ok: (project) => `Created ${project.name}`,
    error: (e) => (e instanceof ApiError && e.code === 'conflict' ? `There is already a project named “${n}”. If it is archived, restore it from Projects.` : undefined),
    onDone: (project) => {
      onClose();
      navigate(`/w/${ws}/projects/${project.id}`);
    },
  });
  const set = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    if (patch.name !== undefined) form.clearError();
  };
  const onSubmit = (e?: FormEvent) => { e?.preventDefault(); if (n) void form.submit(); };

  return (
    <FormDialog title="New project" onClose={onClose} form={{ busy: form.busy, onSubmit }} canSubmit={!!n && draft.brief.length <= BRIEF_MAX}
      submitLabel="Create project" busyLabel="Creating…" dirty={!!(n || draft.brief.trim() || draft.memberIds.length > 1)} bodyClassName="sf-body">
      <ProjectFields draft={draft} set={set} error={form.error} privateLabel="Only people you add" />
    </FormDialog>
  );
}

/** A project's settings: its look, name and brief, and who can see it. Nothing saves until Save. */
export function ProjectSettingsDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { ws } = useWs();
  const projects = useProjects(ws).data;
  const project = projects?.find((p) => p.id === projectId);
  if (!project) return null;
  return <ProjectSettings project={project} projects={projects!} onClose={onClose} />;
}

function ProjectSettings({ project: p, projects, onClose }: { project: Project; projects: Project[]; onClose: () => void }) {
  const { ws, info } = useWs();
  const me = info.you.actorId;
  const saved = useProject(ws, p.id).data?.description;
  const { clash } = useNamedEdits('projects', projects);
  const archiving = useWsAction();
  // The form is the project as saved, plus what you changed; a field you left alone follows the project.
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const before = p.private ? p.memberIds ?? [] : [me];
  const draft: Draft = { name: p.name, color: p.color, icon: p.icon, brief: saved ?? '', isPrivate: !!p.private, memberIds: before, ...edits };
  const n = draft.name.trim();

  const patch: Record<string, unknown> = {};
  if (n !== p.name) patch.name = n;
  if (draft.color !== p.color) patch.color = draft.color;
  if (draft.icon !== p.icon) patch.icon = draft.icon;
  if (saved !== undefined && draft.brief !== saved) patch.description = draft.brief;
  if (draft.isPrivate !== !!p.private) patch.private = draft.isPrivate;
  // Going private puts you in it, so only the others are added; going open drops the member list altogether.
  const added = draft.isPrivate ? draft.memberIds.filter((id) => !before.includes(id)) : [];
  const removed = draft.isPrivate && p.private ? before.filter((id) => !draft.memberIds.includes(id)) : [];
  const dirty = Object.keys(patch).length > 0 || added.length > 0 || removed.length > 0;

  const path = (s = '') => wsPath(ws, `/projects/${p.id}${s}`);
  const form = useAsyncForm(async () => {
    if (Object.keys(patch).length) await api.patch(path(), patch);
    if (added.length) await api.post(path('/members'), { actorIds: added });
    for (const id of removed) await api.del(path(`/members/${id}`));
  }, { fallback: 'Could not save the project. Try again.', settle: true, ok: 'Saved', error: (e) => clash(e, n), onDone: onClose });
  const set = (patch: Partial<Draft>) => {
    setEdits((e) => ({ ...e, ...patch }));
    if (patch.name !== undefined) form.clearError();
  };
  const onSubmit = (e?: FormEvent) => { e?.preventDefault(); if (n && dirty) void form.submit(); };

  const archived = !!p.archived_at;
  const archive = async (on: boolean) => {
    const ok = await archiving.run(() => api.patch(path(), { archived: on }), {
      settle: true, ok: on ? `Archived ${p.name}` : `Restored ${p.name}`, fail: on ? 'Could not archive' : 'Could not restore',
    });
    if (ok) onClose();
  };

  return (
    <FormDialog title="Project settings" onClose={onClose} form={{ busy: form.busy, onSubmit }} canSubmit={!!n && dirty && draft.brief.length <= BRIEF_MAX}
      submitLabel="Save" busyLabel="Saving…" dirty={dirty} bodyClassName="sf-body"
      guard={{ confirm: { title: 'Discard your changes?', body: `Your edits to “${p.name}” are not saved yet.`, action: 'Discard', cancel: 'Keep editing' } }}
      start={(
        <Button variant="ghost" danger={!archived} disabled={dirty || archiving.pending} title={dirty ? 'Save your changes first' : undefined}
          onClick={() => void archive(!archived)}>
          {archived ? 'Restore project' : 'Archive project'}
        </Button>
      )}>
      <ProjectFields draft={draft} set={set} error={form.error} privateLabel="Only its members" name={p.name} briefLoading={saved === undefined} />
    </FormDialog>
  );
}
