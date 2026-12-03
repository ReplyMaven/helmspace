import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, wsPath } from '../../api';
import { RowMenu } from '../../components/RowMenu';
import { keys, refreshActive, useWs } from '../../data';
import { useAsyncForm, useInlineEdit, useOptimisticSave, useQueryView, useWsAction } from '../../hooks';
import { when } from '../../lib';
import { toast } from '../../toast';
import {
  Button, Card, CardEmpty, CardLoading, ErrorText, Field, ListRow, LoadError, MenuItem, MenuSep, RowText, Section, Switch, TextInput,
} from '../../ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/**
 * Marks the workspace's data stale and waits for what is on screen to refetch, so a change is already there when the
 * toast about it appears. For forms (`useAsyncForm`), which do not refresh on their own; actions get this from
 * `useWsAction`'s `settle`.
 */
export function useSettle() {
  const { ws } = useWs();
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: keys.ws(ws), refetchType: 'none' });
    return refreshActive(qc, ws);
  };
}

/** Quiet text at a row's end: a role, a state, who can change it. Amber when it `warn`s. */
export function RowNote({ warn, className, children }: { warn?: boolean; className?: string; children: ReactNode }) {
  return <span className={cx('s-row-note', warn && 'warn', className)}>{children}</span>;
}

/** Where a row's ⋯ menu sits, kept as wide when the row has none, so the columns before it line up. */
export function MenuSlot({ children }: { children?: ReactNode }) {
  return <span className="s-menu-slot">{children}</span>;
}

/** A switch that saves as it flips: it shows the new state at once, and goes back if the save fails. */
export function SaveSwitch({ label, value, save, ok, fail, disabled }: {
  label: string; value: boolean; save: (v: boolean) => Promise<unknown>; ok?: string | ((v: boolean) => string); fail?: string; disabled?: boolean;
}) {
  const [on, set] = useOptimisticSave(value, save, { ok, fail });
  return <Switch label={label} on={on} onChange={set} disabled={disabled} />;
}

/** A card row that is one setting: what it does (which names its switch), and the switch. */
export function SwitchRow({ title, sub, ...rest }: { title: string; sub?: string } & Omit<Parameters<typeof SaveSwitch>[0], 'label'>) {
  return (
    <ListRow density="lg">
      <RowText title={title} sub={sub} />
      <SaveSwitch label={title} {...rest} />
    </ListRow>
  );
}

type Wiring = { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true };

/**
 * A field and its button on one line, the error under them: an invite, a label, a domain, a token, your name. `label`
 * shows above the line, or only to screen readers with `hideLabel`. `children` gets the field's wiring (its id, and
 * the error it is described by).
 */
export function InlineForm({ label, hideLabel, hint, error, onSubmit, className, rowClassName, children }: {
  label: string; hideLabel?: boolean; hint?: ReactNode; error?: string; onSubmit: (e: FormEvent) => void;
  className?: string; rowClassName?: string; children: (field: Wiring) => ReactNode;
}) {
  const id = useId();
  const row = (w: Wiring) => <div className={cx('s-inline-row', rowClassName)}>{children(w)}</div>;
  if (!hideLabel) {
    return (
      <form className={className} onSubmit={onSubmit}>
        <Field label={label} hint={hint} error={error}>{row}</Field>
      </form>
    );
  }
  const errorId = `${id}-error`;
  return (
    <form className={cx('s-inline-form', className)} onSubmit={onSubmit}>
      <label className="sr" htmlFor={id}>{label}</label>
      {row({ id, ...(error ? { 'aria-describedby': errorId, 'aria-invalid': true as const } : {}) })}
      {error && <ErrorText id={errorId}>{error}</ErrorText>}
    </form>
  );
}

type NamedKind = 'projects' | 'labels';
type Named = { id: string; name: string; archived_at: number | null };

/** Saves a project or label change. A clash with an existing name points at the archived one when that is the clash. */
export function useNamedEdits(kind: NamedKind, rows: Named[]) {
  const { ws } = useWs();
  const { run: act } = useWsAction();
  const one = kind === 'projects' ? 'project' : 'label';
  /** What to say about a name clash; undefined for any other failure. */
  const clash = (e: unknown, name: string) => {
    if (!(e instanceof ApiError) || e.code !== 'conflict') return undefined;
    const hidden = rows.some((r) => r.archived_at && r.name.toLowerCase() === name.toLowerCase());
    return hidden ? `An archived ${one} is already named “${name}”. Restore it under Archived instead.` : `There is already a ${one} named “${name}”.`;
  };
  /** The change itself, for a hook that saves and reports on its own (an inline rename). */
  const save = (id: string, patch: Record<string, unknown>) => api.patch(wsPath(ws, `/${kind}/${id}`), patch);
  /** Saves and says how it went. Resolves true when it worked. */
  const run = (id: string, patch: Record<string, unknown>, ok?: string) =>
    act(() => save(id, patch), { ok, settle: true, key: id, error: (e) => clash(e, String(patch.name ?? '')) });
  return { one, clash, save, run };
}

/** `picker` gets the name typed so far, so a project's glyph can follow it. `onAdd` throws when it fails. */
export function AddNamed({ one, placeholder, picker, onAdd, clash }: {
  one: string; placeholder: string; picker: (name: string) => ReactNode; onAdd: (name: string) => Promise<unknown>;
  clash: (e: unknown, name: string) => string | undefined;
}) {
  const [name, setName] = useState('');
  const settle = useSettle();
  const typed = name.trim();
  const form = useAsyncForm(async () => {
    await onAdd(typed);
    await settle();
    return typed;
  }, {
    fallback: 'Could not add it',
    error: (e) => clash(e, typed),
    onDone: (n) => { setName((cur) => (cur.trim() === n ? '' : cur)); toast(`Added ${n}`); },
  });
  return (
    <Section title={`Add a ${one}`}>
      <InlineForm label={`New ${one} name`} hideLabel error={form.error} onSubmit={(e) => { e.preventDefault(); if (typed) void form.submit(); }}>
        {(w) => (
          <>
            {picker(name)}
            <TextInput {...w} maxLength={80} placeholder={placeholder} value={name} onChange={(e) => { setName(e.target.value); form.clearError(); }} />
            <Button type="submit" variant="primary" size="lg" disabled={!typed || form.busy}>Add {one}</Button>
          </>
        )}
      </InlineForm>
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
  const view = useQueryView(query, (d) => d.every((r) => r.archived_at));
  return (
    <>
      <Section title={title} count={query.data ? active.length : undefined}>
        {view === 'error' ? <LoadError what={kind} error={query.error!} onRetry={() => void query.refetch()} /> : (
          <Card>
            {view === 'loading' && <CardLoading label={`Loading ${kind}…`} />}
            {view === 'empty' && <CardEmpty icon={emptyGlyph} title={`No ${kind} yet`} />}
            {view === 'ready' && active.map(row)}
          </Card>
        )}
      </Section>
      {archived.length > 0 && (
        <Section title="Archived" count={archived.length}>
          <Card>{archived.map(row)}</Card>
        </Section>
      )}
    </>
  );
}

/**
 * A project or label: its picker, its name (edited in place), and Rename / Archive. `save` throws when it fails;
 * `clash` says what a name clash means.
 */
export function NamedRow({ row: r, picker, save, clash, onArchive }: {
  row: Named; picker: ReactNode; save: (patch: { name: string }) => Promise<unknown>;
  clash: (e: unknown, name: string) => string | undefined; onArchive: (archived: boolean) => void;
}) {
  const tried = useRef('');
  const name = useInlineEdit<HTMLInputElement>({
    value: r.name,
    onSave: (v) => { tried.current = v; return save({ name: v }); },
    ok: (v) => `Renamed to ${v}`,
    error: (e) => clash(e, tried.current),
  });
  const isArchived = !!r.archived_at;
  return (
    <ListRow density="lg">
      <span className={cx('s-mark', isArchived && 's-dim')}>{picker}</span>
      <TextInput variant="inline" aria-label={`Name of ${r.name}`} maxLength={80} className={isArchived ? 's-dim' : undefined} {...name.fieldProps} />
      {isArchived && <RowNote className="hide-sm">Archived {when(r.archived_at!)}</RowNote>}
      <RowMenu label={`Options for ${r.name}`}>
        {(close) => (
          <>
            <MenuItem label="Rename" onSelect={() => { close(); name.start('all'); }} />
            <MenuSep />
            {isArchived
              ? <MenuItem label="Restore" onSelect={() => { close(); onArchive(false); }} />
              : <MenuItem label="Archive" danger onSelect={() => { close(); onArchive(true); }} />}
          </>
        )}
      </RowMenu>
    </ListRow>
  );
}
