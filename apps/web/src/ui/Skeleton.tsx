import { Fragment, type ReactNode } from 'react';

/** `row` draws one placeholder row from its width (a percentage) and its stagger delay. */
export function SkeletonRows({ label, widths, className, head, row }: {
  label: string; widths: number[]; className?: string; head?: ReactNode; row: (width: number, delay: string) => ReactNode;
}) {
  return (
    <div className={className} aria-busy="true">
      <span className="sr" role="status">{label}</span>
      <div className="skel-rows" aria-hidden="true">
        {head}
        {widths.map((w, i) => <Fragment key={i}>{row(w, `${i * 0.08}s`)}</Fragment>)}
      </div>
    </div>
  );
}
