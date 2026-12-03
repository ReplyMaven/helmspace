import { useId, useRef, type ComponentProps, type KeyboardEvent, type ReactElement, type ReactNode, type Ref, type RefObject } from 'react';
import { I, Icon } from '../components/icons';
import { keyHandler } from '../hooks';
import { useFitHeight } from '../lib';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/**
 * Every one-line text field. `boxed` (a border), `filled` (a fill, no border) or `inline` (bare until hovered: a name
 * renamed in place). md is 36px, lg 44px (a one-time code). Phones raise the type to 16px so iOS does not zoom in.
 */
export function TextInput({ variant = 'boxed', size = 'md', mono, invalid, className, ...rest }: Omit<ComponentProps<'input'>, 'size'> & {
  variant?: 'boxed' | 'filled' | 'inline'; size?: 'md' | 'lg'; mono?: boolean; invalid?: boolean;
}) {
  return (
    <input type="text" aria-invalid={invalid || undefined} {...rest}
      className={cx('field', variant !== 'boxed' && variant, size === 'lg' && 'lg', mono && 'mono', className)} />
  );
}

type FieldWiring = { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true };

/**
 * A label over its control, with a hint or an error under it. `children` may be a function, to wire the control to
 * the label and the message (id, aria-describedby, aria-invalid). `row` puts the label beside the control.
 */
export function Field({ label, hideLabel, hint, error, layout = 'stack', className, children }: {
  label: ReactNode; hint?: ReactNode; error?: ReactNode; layout?: 'stack' | 'row'; className?: string;
  /** The label names the control for screen readers only (the row it sits in already says what it is). */
  hideLabel?: boolean;
  children: ReactNode | ((wiring: FieldWiring) => ReactNode);
}) {
  const id = useId();
  const note = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  const wiring: FieldWiring = { id, ...(note ? { 'aria-describedby': note } : {}), ...(error ? { 'aria-invalid': true as const } : {}) };
  return (
    <div className={cx('fld', layout === 'row' && 'row', className)}>
      <label className={hideLabel ? 'sr' : 'fld-label'} htmlFor={id}>{label}</label>
      {typeof children === 'function' ? children(wiring) : children}
      {error ? <ErrorText id={`${id}-error`}>{error}</ErrorText> : hint ? <p id={`${id}-hint`} className="fld-hint">{hint}</p> : null}
    </div>
  );
}

/** A form's error: red, announced when it appears. */
export function ErrorText({ id, children, className }: { id?: string; children: ReactNode; className?: string }) {
  return <p id={id} className={cx('error-text', className)} role="alert">{children}</p>;
}

/** A quiet note under a control or a section. */
export function Hint({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx('fld-hint', className)}>{children}</p>;
}

/**
 * A search box. `menu`: at the top of a menu or picker. `bar`: a page's own search, filled. `bare`: the whole top of a
 * dialog (the command palette), with no box. Enter picks the first match; ↓ moves into the list (the Popover does that).
 */
export function SearchField({ variant = 'menu', value, onChange, label, placeholder, icon = I.search, onEnter, onKeyDown, onClear, inputRef, autoFocus, end, className, ...rest }: {
  variant?: 'menu' | 'bare' | 'bar'; value: string; onChange: (v: string) => void; label: string; placeholder: string;
  icon?: string; onEnter?: () => void; onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  /** Shows an × while there is text. */
  onClear?: () => void;
  inputRef?: Ref<HTMLInputElement>;
  /** Takes focus when it appears (sets data-autofocus; dialogs and popovers honour it). */
  autoFocus?: boolean;
  /** At the field's end, after the clear button (a key cap). */
  end?: ReactNode;
  className?: string;
} & Pick<ComponentProps<'input'>, 'id' | 'role' | 'aria-controls' | 'aria-activedescendant' | 'aria-expanded' | 'aria-autocomplete' | 'onFocus' | 'onBlur'>) {
  const enter = keyHandler({ enter: onEnter });
  return (
    <label className={cx('search', variant, className)}>
      <Icon d={icon} size={variant === 'bare' ? 16 : 14} sw={1.4} />
      <span className="sr">{label}</span>
      <input ref={inputRef} type="text" autoComplete="off" spellCheck={false} placeholder={placeholder} value={value} data-autofocus={autoFocus || undefined}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { onKeyDown?.(e); if (!e.defaultPrevented && onEnter) enter(e); }} {...rest} />
      {onClear && value && (
        <button type="button" className="x-btn" aria-label="Clear search" onClick={onClear}><Icon d={I.x} size={10} sw={1.6} /></button>
      )}
      {end}
    </label>
  );
}

/**
 * A textarea that grows with its text, up to the max-height its class sets, then scrolls. ⌘↵ submits its form
 * unless `onModEnter` says otherwise.
 */
export function AutoTextarea({ value, onModEnter, textareaRef, onKeyDown, className, rows = 1, ...rest }: Omit<ComponentProps<'textarea'>, 'value'> & {
  value: string; onModEnter?: () => void; textareaRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = textareaRef ?? own;
  useFitHeight(ref, value);
  const keys = keyHandler({ modEnter: onModEnter ?? (() => ref.current?.form?.requestSubmit()) });
  return (
    <textarea ref={ref} rows={rows} value={value} {...rest} className={cx('auto-ta', className)}
      onKeyDown={(e) => { onKeyDown?.(e); if (!e.defaultPrevented) keys(e); }} />
  );
}

type TitleSize = { size?: 'dialog' | 'page' };
type LineTitle = Omit<ComponentProps<'input'>, 'size'> & TitleSize & { wrap?: false };
type WrapTitle = Omit<Parameters<typeof AutoTextarea>[0], 'wrap'> & TitleSize & { wrap: true };

/**
 * A title typed where it will show, with no box: `dialog` (18px, a new project or schedule) or `page` (26px, a task's
 * own title). `wrap` makes it a textarea that grows, so a long title wraps instead of scrolling sideways (line breaks
 * are the caller's to drop, as `useInlineEdit` does).
 */
export function DocTitle(props: LineTitle): ReactElement;
export function DocTitle(props: WrapTitle): ReactElement;
export function DocTitle(props: LineTitle | WrapTitle): ReactElement {
  const cls = cx('doc-title', props.size === 'page' && 'page', props.wrap && 'wrap', props.className);
  if (props.wrap) {
    const { size: _s, className: _c, wrap: _w, ...rest } = props;
    return <AutoTextarea autoComplete="off" {...rest} className={cls} />;
  }
  const { size: _s, className: _c, wrap: _w, ...rest } = props;
  return <input type="text" autoComplete="off" {...rest} className={cls} />;
}

/** A brief or description typed where it will show, with no box. It grows with its text; ⌘↵ submits. */
export function DocBody({ className, ...rest }: Parameters<typeof AutoTextarea>[0]) {
  return <AutoTextarea spellCheck {...rest} className={cx('doc-body', className)} />;
}
