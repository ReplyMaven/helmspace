import type { ReactNode } from 'react';
import { Count, Skel } from '../ui';
import { I, Icon } from './icons';

/** A titled run of list rows; with `onToggle` its header folds it. */
export function Group({ label, icon, count, open = true, onToggle, children }: {
  label: string; icon?: ReactNode; count: number; open?: boolean; onToggle?: () => void; children: ReactNode;
}) {
  const title = <>{icon}<span>{label}</span><Count n={count} /></>;
  return (
    <section aria-label={label} className="group">
      {onToggle ? (
        <button type="button" className="group-head" aria-expanded={open} onClick={onToggle}>
          <Icon d={open ? I.chevDown : I.chevRight} size={12} sw={1.6} color="var(--text-4)" />
          {title}
        </button>
      ) : <h2 className="group-head static">{title}</h2>}
      {open && children}
    </section>
  );
}

/** A folding group's head while its list loads: the chevron, the group's icon and its name, as placeholders. */
export function GroupHeadSkel() {
  return (
    <div className="group-head" aria-hidden="true">
      <Skel w={12} />
      <Skel shape="circle" w={14} />
      <Skel w={72} />
    </div>
  );
}
