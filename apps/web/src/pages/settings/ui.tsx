import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, wsPath } from '../../api';
import { LoadError } from '../../components/Empty';
import { RowMenu } from '../../components/RowMenu';
import { refreshActive, useWs, useWsMutation } from '../../data';
import { errorMessage, when } from '../../lib';
import { toast } from '../../toast';

export function Title({ title }: { title: string }) {
  return <h1 style={{ margin: 0, fontSize: 22, fontWeight: 500, letterSpacing: '-0.01em' }}>{title}</h1>;
}

export function Section({ title, count, children }: { title: string; count?: number | string; children: ReactNode }) {
  return (
    <section className="s-section">
      <div className="s-head"><h2>{title}</h2>{count !== undefined && <span className="count">{count}</span>}</div>
      {children}
    </section>
  );
}

export function RowText({ title, sub }: { title: ReactNode; sub?: ReactNode }) {
  return (
    <span className="s-row-text">
      <span className="ellipsis">{title}</span>
      {sub && <span className="s-sub ellipsis">{sub}</span>}
    </span>
  );
}

/** Waits for the list on screen to show a change, so it is already there when the toast about it appears. */
export function useSettle() {
  const { ws } = useWs();
  const qc = useQueryClient();
  return () => refreshActive(qc, ws);
}

type NamedKind = 'projects' | 'labels';
type Named = { id: string; name: string; archived_at: number | null };

/** Saves a project or label change. A clash with an existing name points at the archived one when that is the clash. */
export function useNamedEdits(kind: NamedKind, rows: Named[]) {
  const { ws } = useWs();
  const settle = useSettle();
  const one = kind === 'projects' ? 'project' : 'label';
  const change = useWsMutation(ws, ({ id, patch }: { id: string; patch: Record<string, unknown> }) => api.patch(wsPath(ws, `/${kind}/${id}`), patch));
  const clash = (e: unknown, name: string, fallback: string) => {
    if (!(e instanceof ApiError) || e.code !== 'conflict') return errorMessage(e, fallback);
    const hidden = rows.some((r) => r.archived_at && r.name.toLowerCase() === name.toLowerCase());
    return hidden ? `An archived ${one} is already named “${name}”. Restore it under Archived instead.` : `There is already a ${one} named “${name}”.`;
  };
  const run = (id: string, patch: Record<string, unknown>, ok?: string) => change.mutateAsync({ id, patch }).then(settle).then(() => { if (ok) toast(ok); return true; })
    .catch((e) => { toast(clash(e, String(patch.name ?? ''), 'Could not save')); return false; });
  return { one, clash, run };
}

/** `picker` gets the name typed so far, so a project's glyph can follow it. */
export function AddNamed({ one, placeholder, picker, onAdd, clash }: {
  one: string; placeholder: string; picker: (name: string) => ReactNode; onAdd: (name: string) => Promise<unknown>;
  clash: (e: unknown, name: string, fallback: string) => string;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    setError('');
    setBusy(true);
    onAdd(n)
      .then(() => { setName((cur) => (cur.trim() === n ? '' : cur)); toast(`Added ${n}`); })
      .catch((err) => setError(clash(err, n, 'Could not add it')))
      .finally(() => setBusy(false));
  };
  return (
    <Section title={`Add a ${one}`}>
      <form style={{ display: 'flex', flexDirection: 'column', gap: 6 }} onSubmit={submit}>
        <div style={{ display: 'flex', gap: 6 }}>
          {picker(name)}
          <input className="s-input" aria-label={`New ${one} name`} maxLength={80} placeholder={placeholder} value={name} aria-invalid={!!error || undefined}
            onChange={(e) => { setName(e.target.value); setError(''); }} />
          <button className="btn btn-primary lg" disabled={!name.trim() || busy}>Add {one}</button>
        </div>
        {error && <p className="error-text" role="alert">{error}</p>}
      </form>
    </Section>
  );
}

/** The open ones, then the archived ones. */
export function NamedLists<T extends Named>({ title, kind, query, emptyGlyph, row }: {
  title: string; kind: NamedKind; query: UseQueryResult<T[]>; emptyGlyph: ReactNode; row: (r: T) => ReactNode;
}) {
  const rows = query.data ?? [];
  const active = rows.filter((r) => !r.archived_at);
  const archived = rows.filter((r) => r.archived_at);
  return (
    <>
      <Section title={title} count={query.data ? active.length : undefined}>
        {query.error && !query.data ? <LoadError what={kind} error={query.error} onRetry={() => void query.refetch()} /> : (
          <div className="s-card">
            {query.isPending && <div className="s-row s-empty">Loading…</div>}
            {query.data && active.length === 0 && (
              <div className="s-row s-empty">
                <span className="s-empty-tile" aria-hidden="true">{emptyGlyph}</span>
                <RowText title={`No ${kind} yet`} />
              </div>
            )}
            {active.map(row)}
          </div>
        )}
      </Section>
      {archived.length > 0 && (
        <Section title="Archived" count={archived.length}>
          <div className="s-card">{archived.map(row)}</div>
        </Section>
      )}
    </>
  );
}

/** A project or label: its picker, its name (edited in place), and Rename / Archive. */
export function NamedRow({ row: r, picker, onRename, onArchive }: {
  row: Named; picker: ReactNode; onRename: (v: string) => Promise<boolean>; onArchive: (archived: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const isArchived = !!r.archived_at;
  return (
    <div className="s-row">
      <span style={{ display: 'flex', opacity: isArchived ? 0.5 : 1 }}>{picker}</span>
      <input ref={input} className="s-inline" aria-label={`Name of ${r.name}`} defaultValue={r.name} key={r.name} style={{ opacity: isArchived ? 0.5 : 1 }}
        onBlur={(e) => {
          const el = e.target;
          const v = el.value.trim();
          if (v && v !== r.name) void onRename(v).then((ok) => { if (!ok) el.value = r.name; });
          else el.value = r.name;
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') { e.currentTarget.value = r.name; e.currentTarget.blur(); }
        }} />
      {isArchived && <span className="hide-sm muted small" style={{ flex: 'none' }}>Archived {when(r.archived_at!)}</span>}
      <RowMenu label={`Options for ${r.name}`}>
        {(close) => (
          <>
            <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); }); }}>Rename</button>
            <span className="menu-sep" />
            {isArchived
              ? <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); onArchive(false); }}>Restore</button>
              : <button type="button" role="menuitem" className="menu-item danger" onClick={() => { close(); onArchive(true); }}>Archive</button>}
          </>
        )}
      </RowMenu>
    </div>
  );
}
