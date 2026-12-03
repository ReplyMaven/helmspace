import type { ReactNode } from 'react';
import { I, Icon } from './icons';
import { MenuList } from './pickers';
import { Popover, usePopover } from '../ui/Popover';

/** A "⋯" menu. `children` gets a close that hands focus back to the button, for dialogs opened from an item. */
export function RowMenu({ label, className = 's-more', title, align = 'end', children }: {
  label: string; className?: string; title?: string; align?: 'start' | 'end'; children: (close: () => void) => ReactNode;
}) {
  const pop = usePopover();
  const close = () => {
    pop.close();
    pop.anchor.current?.focus();
  };
  return (
    <>
      <button ref={pop.anchor} type="button" className={className} aria-label={label} title={title} aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <Icon d={I.more} sw={2.2} />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label={label} width={220} align={align}>
        <MenuList>{children(close)}</MenuList>
      </Popover>
    </>
  );
}
