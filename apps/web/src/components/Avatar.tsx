import { useState, type ReactNode } from 'react';
import { RemoveButton } from '../ui/Chip';
import type { ActorRef } from '../api';
import { useWs, useWsMaybe } from '../data';
import { APP_LOGOS, APP_NAMES, assigneeUnits, initials, personColor, unitLabel, type AssigneeUnit } from '../lib';

/** Plug glyph for agents whose app has no logo: the tile says "connected app", the name next to it says which. */
function PlugGlyph({ size }: { size: number }) {
  const px = Math.round(size * 0.56);
  return (
    <svg width={px} height={px} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M5.5 2.5v3M10.5 2.5v3M4 5.5h8v2a4 4 0 0 1-8 0v-2zM8 11.5v2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * People are round with their photo, or initials without one (or while it fails to load); agents are rounded squares
 * with their app's real logo, or a plug glyph when it has none. Agents of one app share its logo: their names tell
 * them apart.
 */
export function Avatar({ actor, size = 20, ring }: { actor: Pick<ActorRef, 'id' | 'name' | 'kind' | 'app' | 'avatarUrl'>; size?: number; ring?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  // GitHub's activity comes from a system actor that wears GitHub's mark, on a tile like an app's.
  const logo = actor.app && actor.kind !== 'user' ? APP_LOGOS[actor.app] : undefined;
  const isAgent = actor.kind === 'agent' || !!logo;
  const plug = isAgent && !logo;
  const photo = !isAgent && actor.avatarUrl && actor.avatarUrl !== failed ? actor.avatarUrl : null;
  const bg = isAgent || photo ? 'var(--bg-avatar)' : personColor(actor.id);
  return (
    <span
      className="avatar"
      aria-hidden="true"
      style={{
        width: size, height: size, borderRadius: isAgent ? (size <= 18 ? 5 : size <= 22 ? 6 : 8) : '50%', background: bg,
        color: isAgent ? 'var(--text-2)' : 'var(--bg)',
        ...(ring ? { position: 'relative', zIndex: 1, boxShadow: `0 0 0 2px ${ring}` } : {}),
      }}
    >
      {logo ? <img src={logo.src} alt="" style={{ filter: logo.filter ?? 'none' }} />
        : plug ? <PlugGlyph size={size} />
        : photo ? <img className="avatar-photo" src={photo} alt="" draggable={false} decoding="async" onError={() => setFailed(photo)} />
        : <Monogram text={monogram(actor.name, size)} size={size} />}
    </span>
  );
}

/** Two letters need room: below 16px (an owner badge) the first letter alone. */
const monogram = (name: string, size: number) => (size < 16 ? initials(name).slice(0, 1) : initials(name));

/** Inter's capital height, as a share of the font size. */
const CAP = 0.727;

/**
 * Initials as SVG text: HTML text snaps its baseline to whole pixels, which at badge sizes (10 to 15px) leaves the
 * letter half a pixel off center on a 1x screen. Here the baseline sits exactly half a capital below the middle.
 */
function Monogram({ text, size }: { text: string; size: number }) {
  const font = text.length === 1 ? Math.max(6, size * 0.5) : size <= 20 ? 9.5 : size * 0.4;
  return (
    <svg className="avatar-mono" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <text x={size / 2} y={(size + font * CAP) / 2} textAnchor="middle" fontSize={font} fontWeight={500} fill="currentColor">{text}</text>
    </svg>
  );
}

/** A logo tile for an app (connect instructions, picker group headers). */
export function AppTile({ app, size = 20 }: { app: string; size?: number }) {
  return <Avatar actor={{ id: app, name: APP_NAMES[app] ?? app, kind: 'agent', app }} size={size} />;
}

/**
 * An agent, with the person it works for as a small badge on its corner: the agent is who acts, the badge says on
 * whose account. `ring` is the background it sits on, so the badge cuts cleanly out of the tile.
 */
export function OwnedAgent({ agent, owner, size = 20, ring = 'var(--bg)' }: { agent: ActorRef; owner: ActorRef | null | undefined; size?: number; ring?: string }) {
  if (!owner) return <Avatar actor={agent} size={size} />;
  const badge = Math.max(9, Math.round(size * 0.5));
  const out = Math.round(badge * 0.3);
  return (
    <span className="avatar-owned">
      <Avatar actor={agent} size={size} />
      <span className="avatar-owner" style={{ right: -out, bottom: -out, boxShadow: `0 0 0 1.5px ${ring}` }}><Avatar actor={owner} size={badge} /></span>
    </span>
  );
}

/**
 * Assignees from one person, drawn as one group. When the person is assigned, they come first and their agents follow;
 * when only their agents are, the agents lead and the person is the badge on the front one.
 */
export function AssigneeGroup({ unit, size = 20, ring = 'var(--bg)', title, meId }: { unit: AssigneeUnit; size?: number; ring?: string; title?: boolean; meId?: string }) {
  const me = meId ?? useWsMaybe()?.info.you.actorId;
  const label = unitLabel(unit, me);
  const overlap = -Math.max(2, Math.round(size * 0.15));
  const badged = !unit.personAssigned && unit.person;
  return (
    <span className="avatar-group" role={title ? 'img' : undefined} aria-label={title ? label : undefined} aria-hidden={title ? undefined : true} title={title ? label : undefined}>
      {unit.personAssigned && unit.person && <Avatar actor={unit.person} size={size} ring={unit.agents.length ? ring : undefined} />}
      {unit.agents.map((a, i) => {
        const last = i === unit.agents.length - 1;
        return (
          <span key={a.id} style={{ display: 'flex', marginLeft: unit.personAssigned || i > 0 ? overlap : 0, ...(badged && !last ? {} : { position: 'relative' }) }}>
            {badged && last ? <OwnedAgent agent={a} owner={unit.person} size={size} ring={ring} /> : <Avatar actor={a} size={size} ring={badged ? ring : undefined} />}
          </span>
        );
      })}
    </span>
  );
}

/** The avatar for whoever did something: an agent carries the person it works for as a badge. */
export function ActorAvatar({ actor, size = 20, ring }: { actor: ActorRef; size?: number; ring?: string }) {
  const { actors } = useWs();
  if (actor.kind !== 'agent' || !actor.ownerId) return <Avatar actor={actor} size={size} />;
  return <OwnedAgent agent={actor} owner={actors.get(actor.ownerId)} size={size} ring={ring} />;
}

/**
 * Assignees as groups: each person with their agents. Shows `max` groups, then "+n". Needs no workspace: `all` is who
 * the agents' owners are looked up in (a shared page passes its own).
 */
export function FaceStack({ actors, all, meId, max = 3, size = 20, ring }: { actors: ActorRef[]; all: Map<string, ActorRef>; meId?: string; max?: number; size?: number; ring?: string }) {
  const units = assigneeUnits(actors, all);
  const shown = units.slice(0, max);
  return (
    <span className="avatar-stack">
      {shown.map((u) => <AssigneeGroup key={u.key} unit={u} size={size} ring={ring} meId={meId} title />)}
      {units.length > max && <span className="chip-count">+{units.length - max}</span>}
      <span className="sr">Assigned to {units.map((u) => unitLabel(u, meId)).join(', ') || 'nobody'}</span>
    </span>
  );
}

/** FaceStack in the workspace. */
export function AvatarStack(props: { actors: ActorRef[]; max?: number; size?: number; ring?: string }) {
  const { info, actors: all } = useWs();
  return <FaceStack {...props} all={all} meId={info.you.actorId} />;
}

/** The dashed circle where an assignee would be. */
export function Unassigned({ size = 20, quiet }: { size?: number; /** The word beside it already says so: nothing for screen readers. */ quiet?: boolean }) {
  return (
    <span className="unassigned" aria-hidden={quiet || undefined} style={size === 20 ? undefined : { width: size, height: size }}>
      {!quiet && <span className="sr">Unassigned</span>}
    </span>
  );
}

/** A person (or agent) in a short list: who can see a project, who was added. `note` is a quiet word on the right. */
export function PersonRow({ actor, label, note, onRemove, removeLabel, className }: {
  actor: Pick<ActorRef, 'id' | 'name' | 'kind' | 'app' | 'avatarUrl'>; label?: ReactNode; note?: ReactNode; onRemove?: () => void; removeLabel?: string; className?: string;
}) {
  return (
    <div className={className ? `lrow sm person-row ${className}` : 'lrow sm person-row'}>
      <Avatar actor={actor} />
      <span className="ellipsis grow">{label ?? actor.name}</span>
      {note && <span className="caption">{note}</span>}
      {onRemove && <RemoveButton reveal label={removeLabel ?? `Remove ${actor.name}`} onClick={onRemove} />}
    </div>
  );
}
