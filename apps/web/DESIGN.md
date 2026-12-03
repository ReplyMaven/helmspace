# Helmspace design system

One look, one feel, one behaviour. Every screen is built from the pieces below. When two places show the same thing,
they render the same component. When two places do the same thing, they call the same hook. A new screen should need
no new CSS for its fields, buttons, rows, menus, dialogs or states.

- Primitives (no product knowledge): `src/ui/`. Import from `'../ui'` (the barrel).
- Behaviour: `src/hooks/`. Import from `'../hooks'`.
- Product pieces shared across screens (a task's line, a criterion, labels, people): `src/components/`.
- Styles: `src/styles/`, one file per area, loaded in order by `src/styles.css`.
  - `tokens.css`: tokens.
  - `base.css`: element defaults and utilities.
  - `ui.css`: the primitives.
  - `domain.css`: the shared product pieces.
  - One file per area: `shell.css`, `lists.css`, `task.css`, `compose.css`, `agents.css`, `settings.css`, `auth.css`.
  - Each area keeps its own phone rules at the end of its file.

## Rules

1. **Tokens only.**
   - No hex, rgb or px font sizes outside `tokens.css`. Use a token, or a step of the spacing scale below.
   - For a status tint, use `color-mix(in srgb, var(--running) 16%, transparent)`, not an rgba copy.
2. **No inline `style` except for values that are truly dynamic.** Dynamic means a position, a size passed as a prop,
   a person's or label's colour, or a stagger index as `--i`. Everything else is a class.
3. **Every text field is a primitive.** Use `TextInput`, `SearchField`, `DocTitle`, `DocBody`, `AutoTextarea`, or
   `SmartTitle`, which takes `doc-title` type. Phones raise primitives to 16px through `--field-fs`. There is no
   global input rule and no exclusion list.
4. **Every keyboard handler goes through `keyHandler`** (or a hook built on it). That gives one IME guard, and Escape
   and ⌘↵ behave the same everywhere.
5. **Every mutation goes through `useWsAction`, `useOptimisticSave`, `useInlineEdit` or `useAsyncForm`.** That gives
   one toast wording, one invalidation and one re-entry guard.
6. **Focus.**
   - Buttons, links and rows show the 2px `--running` ring.
   - Fields show focus on their own border or fill.
   - Menu items and options show it as the raised hover fill.
   - Use `data-autofocus` and never React's `autoFocus`.
   - Defer focus with `useFocusLater`, which is cancelled on unmount, and never with a bare `requestAnimationFrame`.
7. **Hover.**
   - On the page: `--hover`.
   - On a raised surface (menu, popover, card, dialog, sidebar): `--hover-raised`.
   - Hovers are instant. Motion is only for the things listed under Motion.
8. **Controls revealed on hover use `.reveal`.**
   - They show on the row's hover or focus-within at full opacity.
   - On touch screens they always show.
9. **Disabled** is `opacity: .5`, no hover change and `cursor: default`, the same for every control.
10. **Loading, empty and error.** Every query renders through `useQueryView`. An error replaces content only when
    there is no data (`error && !data`).

## Tokens (`styles/tokens.css`)

**Colour.** The existing palette stays. Role tokens are added on top:

| Token | Value | Use |
|---|---|---|
| `--text-placeholder` | `--text-5` | every placeholder |
| `--hover` | `--bg-hover` | rows on the page |
| `--hover-raised` | `--bg-active` | items on raised surfaces; retires `--bg-hover-2` |
| `--field-bg` | `--bg` | boxed field fill |
| `--field-line` | `--line-input` | boxed field border |
| `--field-line-focus` | `--line-focus` | boxed field border on focus |
| `--sep` | `--line-soft` on the page, `--line-row` inside `.card` | row separators |
| `--scrim-strong` | | the file viewer's scrim |

**Type.**

| Token | Size | Use |
|---|---|---|
| `--fs-xs` | 11 | keys, calendar heads |
| `--fs-sm` | 12 | secondary, captions, mono |
| `--fs` | 13 | UI |
| `--fs-md` | 14 | reading, briefs, criteria |
| `--fs-lg` | 15 | dialog and empty-state titles |
| `--fs-xl` | 18 | a title typed in a dialog |
| `--fs-2xl` | 22 | page title |
| `--fs-3xl` | 26 | the task's own title |

- Line heights: `--lh-tight` 1.25 (titles), `--lh` 1.4 (UI), `--lh-prose` 1.6 (prose).
- `--lh-brief` is 23px. It is the brief's reading grid, shared by reading and editing.
- Weights: 400 and 500 only. 600 survives on the workspace letter-mark alone.
- Mono is `--fs-sm`.
- Off-scale sizes map as follows:
  - 12.5 → 12
  - 13.5 → 14
  - 16 → 15, except the phone field size
  - 17, 19 → 18
  - 24 → 22

**Size.**

| Token | Size | Use |
|---|---|---|
| `--h-xs` | 20 | × inside a chip |
| `--h-sm` | 24 | small icon button, small chip, `.btn.sm` |
| `--h-chip` | 28 | chips, medium icon button |
| `--h` | 30 | buttons, icon buttons, nav items |
| `--h-lg` | 36 | fields, `.btn.lg`, field triggers |
| `--h-touch` | 44 | code field, phone targets |

- Rows: `--row-sm` 32 (menus, light lists), `--row` 44 (list rows), `--row-lg` 56 (two-line rows, card rows).
- Spacing steps: 2 4 6 8 10 12 16 20 24 32 40 48 64.
- Page inset: 16. Dialog inset: 20.
- Radius: `--r-sm` 4, `--r` 6, `--r-md` 8, `--r-lg` 10, `--r-xl` 12, `--r-dialog` 14, `--r-full` 999.

**Motion.** Durations: `--dur-fast` 120ms, `--dur` 200ms, `--dur-slow` 260ms, `--dur-emph` 600ms. Easing:
`--ease-out` is `cubic-bezier(.2,.8,.2,1)`.

- Used only by: the scrim, sheets and the drawer (`--dur` / `--dur-slow`), thumbnails (`--dur-fast`), the arrival
  highlight (`--dur-emph`), and skeleton and running loops.
- Everything stops under `prefers-reduced-motion`.

**Breakpoints.** 560, 760 (phone, `PHONE` in lib.ts) and 960. A layout that wraps on its own content uses a
container query.

## Primitives (`src/ui`)

| Component | Replaces |
|---|---|
| `Button({ variant: 'primary'\|'secondary'\|'ghost'\|'danger'\|'link', size: 'sm'\|'md'\|'lg', block, kbd?: ShortcutName })` | raw `.btn*`, `.au-link`, `.wk-retry`, `.qa-send` |
| `IconButton({ label, icon, size: 'sm'\|'md'\|'default'\|'lg', iconSize? })` (24/28/30/36) | `.sb-icon`, `.cn-close`, `.s-more` sizing, `.td-*-btn`, `.wk-clear`, `.ctl-cal-nav`, inline sizes |
| `Kbd({ shortcut })` and `shortcutHint(name)` | hard-coded ⌘ in labels |
| `TextInput({ variant: 'boxed'\|'filled'\|'inline', size: 'md'\|'lg', mono, invalid })` (`.field`) | `.s-input`, `.au-input`, `.cn-name-input`, `.s-inline` |
| `Field({ label, hint, error, layout: 'stack'\|'row', children })` | `.s-field/.s-label/.s-note`, `.au-label/.au-hint/.au-error`, `.sf-label` |
| `SearchField({ variant: 'menu'\|'bare'\|'bar', value, onChange, label, placeholder, icon?, onEnter?, onKeyDown?, inputRef? })` | `MenuSearch`, `.menu-search` copies, `.pi-search`, `.palette-input` |
| `AutoTextarea` | the NewTask copy of `useFitHeight` |
| `DocTitle({ size: 'dialog'\|'page' })` and `DocBody` | `.sf-title`, `.composer-st` type, `.sf-brief`, `.np-brief`, `.composer-brief`, `.td-brief-input` type |
| `Dialog({ open, onClose, label, width, guard?: { dirty, mode: 'confirm'\|'keep', onKeep? } })` with `Dialog.Head({ title } \| { crumbs })`, `Dialog.Body`, `Dialog.Foot({ start })` and `Dialog.Close` | `DialogHead`, `.composer-head`, `.cn-close`, the dirty-guard copies |
| `FormDialog({ title \| crumbs, submitLabel, busyLabel, canSubmit, onSubmit, dirty, start, width })` | New project, New workspace, Scheduled task, and the form, busy, error and ⌘↵ wiring |
| `MenuList`, `MenuItem({ icon, label, hint, kbd, checked, danger, role, onSelect, to, href, disabled })`, `MenuHeading`, `MenuEmpty`, `MenuSep` | hand-written `menu-item` buttons, `.ctl-opt`, the 7 check columns, the empty texts that misuse `menu-heading` |
| `ListRow({ as: 'link'\|'button'\|'div', density: 'sm'\|'md'\|'lg', focusable })`, `RowText({ title, sub, warn })`, `RowActions` | the 12 row systems' shared base, hover, separator and focus bar |
| `SectionHead({ title, count, action })`, `Caption`, `Count({ n, tone })` | `.td-sec-head`, `.s-head`, the eleven 12px eyebrow labels, the count styles |
| `Chip({ size: 'sm'\|'md', round })`, `RemovableChip({ label, onRemove, removeLabel })`, `RemoveButton({ label, reveal })` | the 9 chip variants and 5 sizes of × |
| `Skel({ shape: 'line'\|'circle'\|'square'\|'title', w, i })`, `SkeletonRows` | about 30 inline skeleton shapes |
| `Empty`, `LoadError`, `CardEmpty`, `CardLoading`, `PageError({ title, text, action })` | settings "Loading…" rows, `.s-empty`, inline error headings |
| `SuggestList({ id, items, active, onPick, placement, render })` | SmartTitle's `.st-suggest` and MentionArea's `.td-mentions`. It always carries `data-popover`. |
| `Crumbs({ items })` | the topbar, task header, shared page and dialog breadcrumbs (one separator) |
| `NavItem({ to, icon, label, count, countTone })` | sidebar and settings nav items, and their inline group styles |
| `StatusDot({ tone, label })`, `PrivateMark` | `.cn-on`, `.cn-state i`, `.wk-connected`, the three lock spans |

## Hooks (`src/hooks`)

- `isComposing(e)` and `keyHandler({ enter, modEnter, escape, stopEscape, tab })`.
  - Ignores IME composition.
  - Calls `preventDefault` when a handler runs.
  - `enter` is Enter without ⌘/Ctrl/Shift.
- `useWsAction()` returns `{ run(work, { ok, fail, settle, error }): Promise<boolean>, pending }`.
  - Ignores re-entry.
  - Always invalidates the workspace, after a failure too.
  - Toasts `ok` on success. On failure it toasts `error(e) ?? errorMessage(e, fail)`.
- `useAsyncForm(submit, { fallback, error, onDone })` returns `{ busy, error, setError, clearError, submit, onSubmit }`.
- `useOptimisticSave(server, save, { same, fail })` returns `[value, set]`. It holds the value until the server agrees,
  and rolls back on failure.
- `useInlineEdit({ value, onSave, multiline, normalize, allowEmpty, selectOnFocus })` returns
  `{ shown, editing, start(caret), commit, cancel, fieldProps }`.
  - Enter commits, or ⌘↵ when `multiline`.
  - Blur commits.
  - Escape discards without closing the dialog around it.
- `useActiveOption({ items, getKey, wrap, onPick })` returns `{ active, activeId, setActiveKey, onKeyDown, optionProps }`.
  It powers listboxes, comboboxes and suggestions. Options pick on click, after a mousedown `preventDefault`.
- `useRovingFocus(ref, selector, { wrap, homeEnd, cols, onExitUp })` handles menus and grids (icons, calendar).
- `useMenuSearch(items, { text, open })` returns `{ q, setQ, shown, first }`.
- `useDirtyGuard({ dirty, onClose, mode, onKeep })` returns `{ dismiss, guardBackdrop, dialog }`. Dialogs use it
  through the `guard` prop.
- `useCopy()` returns `{ copied, copy(text, what) }`.
- Other hooks:
  - `useTimeoutFlag(ms)`
  - `useDebouncedValue(v, ms)`
  - `useFocusLater()`
  - `useFocusAfterRemove(ref, selector)`
  - `useSessionState(key, init)`
  - `useClamp(ref, { maxPx })`
  - `useDismiss(refs, onDismiss, { ignore })`
  - `useQueryView(query, isEmpty)`
  - `useVisualViewport()`

## Shared product pieces (`src/components`)

- `TaskLine({ status, assignees, taskRef, title, note })`: the status, ref and title of a task, wherever one is listed.
- `CriterionCheck({ met, onToggle })`, `CriterionRow({ text, met, owner, onToggle, onRemove, readOnly })` and
  `AddRow({ label, placeholder, onAdd, splitPaste, popOnBackspace })`.
- `labelColor(labels, name)`, `LabelDot({ color, size })`, `LabelList({ labels, max, variant: 'pill'\|'inline' })` and
  `MoreCount({ n })`.
- `FaceStack({ actors, max, size })`, `Unassigned({ size })`, `assigneeSummary(actors, all, meId)` and
  `PersonRow({ actor, note, onRemove })`.
