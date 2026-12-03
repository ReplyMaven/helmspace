import { Fragment, type ReactNode } from 'react';

/** `row` draws one placeholder row from its width (a percentage) and its place, which staggers its pulse (`Skel`'s `i`). */
export function SkeletonRows({ label, widths, className, head, row }: {
  label: string; widths: number[]; className?: string; head?: ReactNode; row: (width: number, i: number) => ReactNode;
}) {
  return (
    <div className={className} aria-busy="true">
      <span className="sr" role="status">{label}</span>
      <div className="skel-rows" aria-hidden="true">
        {head}
        {widths.map((w, i) => <Fragment key={i}>{row(w, i)}</Fragment>)}
      </div>
    </div>
  );
}
