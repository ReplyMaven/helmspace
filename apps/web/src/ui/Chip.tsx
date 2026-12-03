import type { ComponentProps, ReactNode, Ref } from 'react';
import { I, Icon } from '../components/icons';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/**
 * A chip: a filled pill holding a value. sm 24 (filters, inline tags), md 28 (properties). `round` for people and
 * counts. With `onClick` it is a button and fills brighter on hover.
 */
export function Chip({ size = 'md', round, className, children, onClick, ...rest }: { size?: 'sm' | 'md'; round?: boolean; className?: string; children: ReactNode }
  & Omit<ComponentProps<'button'>, 'className' | 'children' | 'type'>) {
  const cls = cx('chip', size === 'sm' && 'sm', round && 'round', onClick && 'btnlike', className);
  if (onClick) return <button type="button" className={cls} onClick={onClick} {...rest}>{children}</button>;
  return <span className={cls} title={rest.title} aria-label={rest['aria-label']}>{children}</span>;
}

/** The × that takes something away: 20px, 16px inside a small chip. `reveal` hides it until its row is hovered. */
export function RemoveButton({ label, onClick, reveal, disabled, className, buttonRef }: {
  label: string; onClick: () => void; reveal?: boolean; disabled?: boolean; className?: string; buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <button ref={buttonRef} type="button" className={cx('x-btn', reveal && 'reveal', className)} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Icon d={I.x} size={10} sw={1.6} />
    </button>
  );
}

/** A chip with an × (a filter, a domain, a person to add). */
export function RemovableChip({ label, onRemove, removeLabel, size = 'md', icon, disabled, title, className, removeRef }: {
  label: ReactNode; onRemove: () => void; removeLabel: string; size?: 'sm' | 'md';
  /** A mark before the label (a dot, an avatar): a picture only, the label says it. */
  icon?: ReactNode;
  disabled?: boolean; title?: string; className?: string; removeRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <span className={cx('chip', 'removable', size === 'sm' && 'sm', className)} title={title}>
      {icon && <span className="chip-icon" aria-hidden="true">{icon}</span>}
      <span className="chip-val">{label}</span>
      <RemoveButton label={removeLabel} onClick={onRemove} disabled={disabled} buttonRef={removeRef} />
    </span>
  );
}
