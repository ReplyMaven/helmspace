import type { ReactNode } from 'react';
import { I } from './icons';
import { IconButton, MenuList, Popover, usePopover } from '../ui';

/**
 * A "⋯" menu. `children` gets a close that hands focus back to the button, for dialogs opened from an item.
 * `className` adds to the button (a row that hides it until hovered, say).
 */
export function RowMenu({ label, className, title, align = 'end', size, reveal, children }: {
  label: string; className?: string; title?: string; align?: 'start' | 'end';
  size?: 'sm' | 'md' | 'default';
  /** Hidden until its row is hovered or focused; stays while the menu is open. */
  reveal?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const pop = usePopover();
  const close = () => {
    pop.close();
    pop.anchor.current?.focus();
  };
  return (
    <>
      <IconButton ref={pop.anchor} label={label} title={title} icon={I.more} iconSize={16} sw={2.2} size={size} reveal={reveal} className={className}
        aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle} />
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label={label} width={220} align={align}>
        <MenuList>{children(close)}</MenuList>
      </Popover>
    </>
  );
}
