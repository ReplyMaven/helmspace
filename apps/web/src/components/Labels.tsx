type Named = { name: string; color: string };

/** A label's colour by name, from the first list that has it (the task's own, then the workspace's). Grey if none. */
export function labelColor(name: string, ...lists: (Named[] | undefined)[]): string {
  const n = name.toLowerCase();
  for (const list of lists) {
    const hit = list?.find((l) => l.name.toLowerCase() === n);
    if (hit) return hit.color;
  }
  return 'var(--text-4)';
}

export function LabelDot({ color }: { color: string }) {
  return <span className="label-dot" style={{ background: color }} aria-hidden="true" />;
}

/** A label on its own: a round pill with its colour's dot. */
export function LabelPill({ name, color }: Named) {
  return (
    <span className="pill">
      <span className="dot" style={{ background: color }} aria-hidden="true" />
      <span className="cap">{name}</span>
    </span>
  );
}

/** "+2": what a row or chip has no room to name. */
export function MoreCount({ n, variant = 'inline' }: { n: number; variant?: 'pill' | 'inline' }) {
  if (n <= 0) return null;
  return variant === 'pill' ? <span className="pill"><span className="cap">+{n}</span></span> : <span className="chip-count">+{n}</span>;
}

/**
 * Labels, `max` of them and then "+n". `pill`: each its own pill (a list row, a property). `inline`: dot and name in
 * a run, for inside a chip. `wrap`: onto more lines when they do not fit (a property with room to grow).
 */
export function LabelList({ labels, max = Infinity, variant = 'pill', wrap }: { labels: Named[]; max?: number; variant?: 'pill' | 'inline'; wrap?: boolean }) {
  const shown = labels.slice(0, max);
  return (
    <span className={['label-list', variant === 'inline' && 'inline', wrap && 'wrap'].filter(Boolean).join(' ')}>
      {shown.map((l) => variant === 'pill'
        ? <LabelPill key={l.name} name={l.name} color={l.color} />
        : <span key={l.name} className="label-pill"><LabelDot color={l.color} />{l.name}</span>)}
      <MoreCount n={labels.length - shown.length} variant={variant} />
    </span>
  );
}
