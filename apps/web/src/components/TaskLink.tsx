import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, wsPath, type TaskDetail } from '../api';
import { keys, useProjects, useWs } from '../data';
import { copyText, errorMessage } from '../lib';
import { toast } from '../toast';
import { I, Icon } from './icons';
import { Popover, usePopover } from '../ui/Popover';

type Kind = 'app' | 'public';

/**
 * The task's link button. A click copies the link that works for who can open the task now, and a popover says who that
 * is. Under it, a switch for each step outward: the whole workspace (for a task in an invite-only project), then anyone
 * with the link. Shared publicly, the button carries a dot.
 */
export function LinkButton({ task }: { task: TaskDetail }) {
  const { ws } = useWs();
  const pop = usePopover();
  const [copied, setCopied] = useState<Kind | null>(null);
  const live = !!task.share?.active;
  const appLink = `${location.origin}/w/${ws}/t/${task.ref}`;
  const copy = async (kind: Kind, url?: string) => {
    const ok = await copyText(kind === 'public' ? url ?? task.share?.url ?? '' : appLink);
    setCopied(ok ? kind : null);
    return ok;
  };
  const open = () => {
    if (pop.open) return pop.close();
    void copy(live ? 'public' : 'app');
    pop.setOpen(true);
  };
  return (
    <>
      <button ref={pop.anchor} type="button" className="icon-btn lk-btn" aria-haspopup="dialog" aria-expanded={pop.open}
        aria-label={live ? 'Copy public link' : 'Copy link'} title={live ? 'Copy link · shared publicly' : 'Copy link'} onClick={open}>
        <Icon d={I.link} />
        {live && <span className="lk-dot" aria-hidden="true" />}
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={() => { pop.close(); setCopied(null); }} label={`Link to ${task.ref}`} width={300} maxWidth={300} align="end" className="lk-pop">
        <LinkMenu task={task} copied={copied} copy={copy} />
      </Popover>
    </>
  );
}

function LinkMenu({ task, copied, copy }: { task: TaskDetail; copied: Kind | null; copy: (kind: Kind, url?: string) => Promise<boolean> }) {
  const { ws, info } = useWs();
  const qc = useQueryClient();
  const project = (useProjects(ws).data ?? []).find((p) => p.id === task.projectId);
  const [busy, setBusy] = useState(false);
  const share = task.share?.active ? task.share : null;
  const invite = !!project?.private;
  const member = !!project?.memberIds?.includes(info.you.actorId);
  const kind: Kind = share ? 'public' : 'app';
  const n = task.subtasks.length;

  const who = share
    ? `Anyone can view it${n ? ` and ${n} sub-task${n === 1 ? '' : 's'}` : ''}`
    : invite && !task.openToWorkspace ? `Only members of ${project!.name} can open it` : `Everyone in ${info.name} can open it`;
  const title = copied !== kind ? 'Copy the link' : share ? 'Public link copied' : 'Link copied';

  const run = async (fn: () => Promise<unknown>, after?: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: keys.task(ws, task.ref) });
      await after?.();
    } catch (e) {
      toast(errorMessage(e, 'Could not change who can open it'));
    } finally {
      setBusy(false);
    }
  };
  const setWorkspace = (on: boolean) => run(() => api.put(wsPath(ws, `/tasks/${task.id}/access`), { openToWorkspace: on }));
  // The copied link changes with the public switch, so the new one is copied for you.
  const setPublic = (on: boolean) => on
    ? run(async () => { const made = await api.post<{ url: string }>(wsPath(ws, `/tasks/${task.id}/share`)); await copy('public', made.url); })
    : run(() => api.del(wsPath(ws, `/tasks/${task.id}/share`)), () => copy('app'));

  const workspaceTitle = task.openThrough ? `Open because ${task.openThrough.ref} is` : !member ? `Only members of ${project?.name ?? 'the project'} can change this` : undefined;
  return (
    <div className="lk-menu">
      <div className="lk-head" role="status">
        <span className={`lk-tick${copied === kind ? ' on' : ''}`}><Icon d={copied === kind ? I.check : I.link} size={13} sw={copied === kind ? 1.8 : 1.5} /></span>
        <span className="lk-text">
          <span className="lk-title">{title}</span>
          <span className="lk-sub">{invite && !share && !task.openToWorkspace && <Icon d={I.lock} size={11} sw={1.5} />}{who}</span>
        </span>
        {copied !== kind && <button type="button" className="btn btn-primary sm" onClick={() => void copy(kind)}>Copy</button>}
      </div>
      {invite && (
        <Row icon={I.people} label={`Everyone in ${info.name}`} on={!!share || task.openToWorkspace} implied={!!share}
          disabled={busy || !!share || !!task.openThrough || !member} title={share ? 'Included in the public link' : workspaceTitle} onChange={(v) => void setWorkspace(v)} />
      )}
      {/* With public links off, a link made before stays removable (it would work again if they came back on). */}
      <Row icon={I.globe} label="Share publicly" on={!!task.share} disabled={busy || (!info.settings.publicLinks && !task.share)}
        title={!info.settings.publicLinks ? `Public links are off for ${info.name}${task.share ? '. Turn this off to remove the link' : ''}` : undefined}
        onChange={(v) => void setPublic(v)} />
    </div>
  );
}

/** A switch the size of the row: the whole row turns it. `implied`: on because a wider one is (public includes the workspace). */
function Row({ icon, label, on, implied, disabled, title, onChange }: {
  icon: string; label: string; on: boolean; implied?: boolean; disabled: boolean; title?: string; onChange: (v: boolean) => void;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} className={`lk-row${on && !implied ? ' on' : ''}${implied ? ' implied' : ''}`} disabled={disabled} title={title} onClick={() => onChange(!on)}>
      <Icon d={icon} size={16} sw={1.4} />
      <span className="lk-label">{label}</span>
      <span className="lk-track" aria-hidden="true"><span /></span>
    </button>
  );
}
