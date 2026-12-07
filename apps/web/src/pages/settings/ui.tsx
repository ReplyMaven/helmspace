import type { UseQueryResult } from '@tanstack/react-query';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { RowMenu } from '../../components/RowMenu';
import { useAsyncForm, useInlineEdit, useOptimisticSave, useQueryView } from '../../hooks';
import { when } from '../../lib';
import {
  Button, Card, CardEmpty, CardLoading, ErrorText, Field, ListRow, LoadError, MenuItem, MenuSep, RowText, Section, Switch, TextInput,
} from '../../ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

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

type Named = { id: string; name: string; archived_at: number | null };
type NamedKind = 'projects' | 'labels';

/**
 * The line that adds one, shown once it is asked for: it stays open for the next one, until Done or Escape. `picker`
 * gets the name typed so far, so a project's glyph can follow it. `onAdd` throws when it fails.
 */
export function AddNamed({ one, placeholder, picker, onAdd, clash, onClose }: {
  one: string; placeholder: string; picker: (name: string) => ReactNode; onAdd: (name: string) => Promise<unknown>;
  clash: (e: unknown, name: string) => string | undefined; onClose: () => void;
}) {
  const [name, setName] = useState('');
  const typed = name.trim();
  const form = useAsyncForm(async () => {
    await onAdd(typed);
    return typed;
  }, {
    fallback: 'Could not add it', settle: true,
    error: (e) => clash(e, typed),
    ok: (n) => `Added ${n}`,
    onDone: (n) => setName((cur) => (cur.trim() === n ? '' : cur)),
  });
  return (
    <InlineForm label={`New ${one} name`} hideLabel error={form.error} onSubmit={(e) => { e.preventDefault(); if (typed) void form.submit(); }}>
      {(w) => (
        <>
          {picker(name)}
          <TextInput {...w} autoFocus maxLength={80} placeholder={placeholder} value={name} onChange={(e) => { setName(e.target.value); form.clearError(); }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }} />
          <Button type="submit" variant="primary" size="lg" disabled={!typed || form.busy}>Add {one}</Button>
          <Button variant="ghost" size="lg" onClick={onClose}>Done</Button>
        </>
      )}
    </InlineForm>
  );
}

/** The open ones, then the archived ones. `action` sits beside the title ("Add label"); `adding` is the line it opens, over the list. */
export function NamedLists<T extends Named>({ title, kind, query, emptyGlyph, row, action, adding }: {
  title: string; kind: NamedKind; query: UseQueryResult<T[]>; emptyGlyph: ReactNode; row: (r: T) => ReactNode;
  action?: ReactNode; adding?: ReactNode;
}) {
  const rows = query.data ?? [];
  const active = rows.filter((r) => !r.archived_at);
  const archived = rows.filter((r) => r.archived_at);
  const view = useQueryView(query, (d) => d.every((r) => r.archived_at));
  return (
    <>
      <Section title={title} count={query.data ? active.length : undefined} action={action}>
        {adding}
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
 * A project or label: its picker, its name (edited in place), and Rename / Archive (and Delete, for a label). `save` throws when it fails;
 * `clash` says what a name clash means.
 */
export function NamedRow({ row: r, picker, save, clash, onArchive, onDelete }: {
  row: Named; picker: ReactNode; save: (patch: { name: string }) => Promise<unknown>;
  clash: (e: unknown, name: string) => string | undefined; onArchive: (archived: boolean) => void;
  /** Deleting for good, where the thing can be (a label). It asks first. */
  onDelete?: () => void;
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
              : <MenuItem label="Archive" danger={!onDelete} onSelect={() => { close(); onArchive(true); }} />}
            {onDelete && <MenuItem label="Delete…" danger onSelect={() => { close(); onDelete(); }} />}
          </>
        )}
      </RowMenu>
    </ListRow>
  );
}
