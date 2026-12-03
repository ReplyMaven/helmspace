import type { ActorRef, TaskStatus } from '../api';
import { statusLabel } from '../lib';
import { StatusIcon } from './icons';

/**
 * A task wherever one is listed (the list, sub-tasks, its parent, search, a shared page): its status, its ref, its
 * title, in that order. The row around it decides the rest. `refSm` keeps the ref on phones.
 */
export function TaskLine({ status, assignees, taskRef, title, note, noteColor, refSm }: {
  status: TaskStatus; assignees?: ActorRef[]; taskRef: string; title: string;
  /** The status note, beside the title. */
  note?: string | null; noteColor?: string;
  refSm?: boolean;
}) {
  return (
    <>
      <span className="tl-status"><StatusIcon status={status} assignees={assignees} /></span>
      <span className="sr">{statusLabel(status, assignees)}: </span>
      <span className={refSm ? 'ref tl-ref' : 'ref tl-ref hide-sm'}>{taskRef}</span>
      <span className="tl-title">{title}</span>
      {note && <span className="tl-note hide-sm" style={noteColor ? { color: noteColor } : undefined}>{note}</span>}
    </>
  );
}
