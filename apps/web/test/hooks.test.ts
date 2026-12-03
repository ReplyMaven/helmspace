// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/toast', () => ({ toast: vi.fn() }));

import { ApiError } from '../src/api';
import { Modal } from '../src/ui/Popover';
import { WorkspaceCtx } from '../src/data';
import {
  isComposing, keyHandler, useActiveOption, useAsyncForm, useDirtyGuard, useInlineEdit, useMenuSearch, useOptimisticSave,
  useQueryView, useRovingFocus, useSessionState, useTimeoutFlag, useWsAction,
} from '../src/hooks';
import { isMac } from '../src/shortcuts';
import { toast } from '../src/toast';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ---------------------------------------------------------------- harness

const mounted: Root[] = [];
afterEach(() => {
  act(() => { for (const r of mounted.splice(0)) r.unmount(); });
  document.body.innerHTML = '';
  vi.mocked(toast).mockClear();
  vi.useRealTimers();
});

function mount(node: ReactNode) {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  mounted.push(root);
  act(() => root.render(node));
  return {
    host,
    rerender: (next: ReactNode) => act(() => root.render(next)),
    unmount: () => act(() => { mounted.splice(mounted.indexOf(root), 1); root.unmount(); }),
  };
}

/** Renders `use(props)` in a probe component; `result.current` is its latest return. */
function renderHook<P, R>(use: (p: P) => R, props: P, wrap: (n: ReactNode) => ReactNode = (n) => n) {
  const result = { current: undefined as unknown as R };
  function Probe({ p }: { p: P }) {
    result.current = use(p);
    return null;
  }
  const m = mount(wrap(createElement(Probe, { p: props })));
  return { result, rerender: (p: P) => m.rerender(wrap(createElement(Probe, { p }))), unmount: m.unmount };
}

/** A workspace and a query client around a hook, as the app has them. */
function workspace(qc = new QueryClient()) {
  return (n: ReactNode) => createElement(QueryClientProvider, { client: qc }, createElement(WorkspaceCtx.Provider, { value: { ws: 'acme' } as never }, n));
}

function key(el: Element, k: string, init: KeyboardEventInit & { keyCode?: number } = {}) {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  if (init.keyCode !== undefined) Object.defineProperty(e, 'keyCode', { value: init.keyCode });
  act(() => { el.dispatchEvent(e); });
  return e;
}
const MOD = isMac ? { metaKey: true } : { ctrlKey: true };

/** Types into a controlled field the way a person does, so React's onChange runs. */
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event('input', { bubbles: true })); });
}
const focus = (el: HTMLElement) => act(() => el.focus());
const blur = (el: HTMLElement) => act(() => el.blur());

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
/** Lets every pending promise settle. */
const flush = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

const toasts = () => vi.mocked(toast).mock.calls.map((c) => c[0]);

// ---------------------------------------------------------------- keys

describe('keyHandler', () => {
  it('isComposing reads the native flag and the IME key code', () => {
    const composing = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true });
    const ime = new KeyboardEvent('keydown', { key: 'Enter' });
    Object.defineProperty(ime, 'keyCode', { value: 229 });
    expect(isComposing(composing)).toBe(true);
    expect(isComposing(ime)).toBe(true);
    expect(isComposing(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(false);
    expect(isComposing({ nativeEvent: composing } as never)).toBe(true);
  });

  it('sends bare ↑ and ↓ to up and down, and leaves modified arrows alone', () => {
    const h = { up: vi.fn(), down: vi.fn() };
    const { host } = mount(createElement('input', { onKeyDown: keyHandler(h), defaultValue: 'x' }));
    const input = host.querySelector('input')!;
    expect(key(input, 'ArrowDown').defaultPrevented).toBe(true);
    expect(key(input, 'ArrowUp').defaultPrevented).toBe(true);
    expect(key(input, 'ArrowUp', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(h.down).toHaveBeenCalledTimes(1);
    expect(h.up).toHaveBeenCalledTimes(1);
  });

  it('sends Enter, ⌘↵, Tab and Backspace-when-empty to their handlers and prevents the default', () => {
    const h = { enter: vi.fn(), modEnter: vi.fn(), tab: vi.fn(), backspaceEmpty: vi.fn() };
    const { host } = mount(createElement('input', { onKeyDown: keyHandler(h), defaultValue: '' }));
    const input = host.querySelector('input')!;

    expect(key(input, 'Enter').defaultPrevented).toBe(true);
    expect(h.enter).toHaveBeenCalledTimes(1);
    expect(h.enter.mock.calls[0]![0].key).toBe('Enter');

    expect(key(input, 'Enter', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(key(input, 'Enter', { altKey: true }).defaultPrevented).toBe(false);
    expect(h.enter).toHaveBeenCalledTimes(1);

    expect(key(input, 'Enter', MOD).defaultPrevented).toBe(true);
    expect(h.modEnter).toHaveBeenCalledTimes(1);
    // The other platform's modifier is not ⌘↵ here.
    key(input, 'Enter', isMac ? { ctrlKey: true } : { metaKey: true });
    key(input, 'Enter', { ...MOD, shiftKey: true });
    expect(h.modEnter).toHaveBeenCalledTimes(1);

    expect(key(input, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(h.tab).toHaveBeenCalledTimes(1);

    key(input, 'Backspace');
    expect(h.backspaceEmpty).toHaveBeenCalledTimes(1);
    input.value = 'a';
    expect(key(input, 'Backspace').defaultPrevented).toBe(false);
    expect(h.backspaceEmpty).toHaveBeenCalledTimes(1);
  });

  it('ignores keys while an input method is composing', () => {
    const enter = vi.fn();
    const { host } = mount(createElement('input', { onKeyDown: keyHandler({ enter }) }));
    const input = host.querySelector('input')!;
    expect(key(input, 'Enter', { isComposing: true }).defaultPrevented).toBe(false);
    key(input, 'Enter', { keyCode: 229 });
    expect(enter).not.toHaveBeenCalled();
  });

  it('a handler returning false lets the key through', () => {
    const { host } = mount(createElement('input', { onKeyDown: keyHandler({ enter: () => false, escape: () => false, stopEscape: true }) }));
    const input = host.querySelector('input')!;
    expect(key(input, 'Enter').defaultPrevented).toBe(false);
    const seen = vi.fn();
    document.addEventListener('keydown', seen);
    key(input, 'Escape');
    document.removeEventListener('keydown', seen);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('stopEscape keeps Escape in the field: the dialog around it stays open', () => {
    const onClose = vi.fn();
    const escape = vi.fn();
    mount(createElement(Modal, {
      open: true, onClose, label: 'Edit', children: [
        createElement('input', { key: 1, 'aria-label': 'stops', onKeyDown: keyHandler({ escape, stopEscape: true }) }),
        createElement('input', { key: 2, 'aria-label': 'stops alone', onKeyDown: keyHandler({ stopEscape: true }) }),
        createElement('input', { key: 3, 'aria-label': 'passes', onKeyDown: keyHandler({ escape }) }),
      ],
    }));
    const field = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;

    expect(key(field('stops'), 'Escape').defaultPrevented).toBe(true);
    expect(escape).toHaveBeenCalledTimes(1);
    key(field('stops alone'), 'Escape');
    expect(onClose).not.toHaveBeenCalled();

    // Without it, the field's handler runs and the dialog closes too.
    key(field('passes'), 'Escape');
    expect(escape).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------- mutations

describe('useWsAction', () => {
  const setup = () => {
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const h = renderHook(() => useWsAction(), undefined, workspace(qc));
    return { qc, invalidate, ...h };
  };

  it('says nothing when silent, either way', async () => {
    const { result } = setup();
    await act(async () => { await result.current.run(() => Promise.resolve(), { ok: 'Saved', silent: true }); });
    await act(async () => { expect(await result.current.run(() => Promise.reject(new Error('x')), { silent: true })).toBe(false); });
    expect(toasts()).toEqual([]);
  });

  it('runs the work, toasts ok, refreshes the workspace and resolves true', async () => {
    const { result, invalidate } = setup();
    const work = vi.fn(() => Promise.resolve());
    let ok: boolean | undefined;
    await act(async () => { ok = await result.current.run(work, { ok: 'Saved' }); });
    expect(ok).toBe(true);
    expect(work).toHaveBeenCalledTimes(1);
    expect(toasts()).toEqual(['Saved']);
    expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ['w', 'acme'] }));
    // A promise already started works as well.
    await act(async () => { ok = await result.current.run(Promise.resolve()); });
    expect(ok).toBe(true);
  });

  it('on failure toasts the error, the custom message or the fallback, and still refreshes', async () => {
    const { result, invalidate } = setup();
    const fail = (e: unknown, opts?: Parameters<typeof result.current.run>[1]) =>
      act(async () => { expect(await result.current.run(() => Promise.reject(e), opts)).toBe(false); });
    await fail(new Error('network'));
    await fail(new Error('network'), { fail: 'Could not rename' });
    await fail(new ApiError(400, 'invalid', 'Enter a domain like company.com'), { fail: 'Could not rename' });
    const clash = (e: unknown) => (e instanceof ApiError && e.code === 'conflict' ? 'That name is taken.' : undefined);
    await fail(new ApiError(409, 'conflict', 'conflict'), { error: clash });
    await fail(new Error('network'), { error: clash, fail: 'Could not rename' });
    expect(toasts()).toEqual([
      'Could not save. Try again.', 'Could not rename', 'Enter a domain like company.com', 'That name is taken.', 'Could not rename',
    ]);
    expect(invalidate).toHaveBeenCalledTimes(5);
  });

  it('ignores a second run while one is pending', async () => {
    const { result } = setup();
    const d = deferred();
    let first: Promise<boolean> | undefined;
    act(() => { first = result.current.run(() => d.promise); });
    expect(result.current.pending).toBe(true);
    const second = vi.fn(() => Promise.resolve());
    await act(async () => { expect(await result.current.run(second)).toBe(false); });
    expect(second).not.toHaveBeenCalled();
    await act(async () => { d.resolve(); expect(await first).toBe(true); });
    expect(result.current.pending).toBe(false);
    await act(async () => { expect(await result.current.run(second)).toBe(true); });
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('settle waits for what is on screen to refetch before it toasts and resolves', async () => {
    const { qc, invalidate, result } = setup();
    const refetch = deferred();
    vi.spyOn(qc, 'refetchQueries').mockReturnValue(refetch.promise);
    let done: boolean | undefined;
    act(() => { void result.current.run(() => Promise.resolve(), { ok: 'Renamed', settle: true }).then((ok) => { done = ok; }); });
    await flush();
    expect(qc.refetchQueries).toHaveBeenCalledWith({ queryKey: ['w', 'acme'], type: 'active' });
    // The refetch is refreshActive's; the invalidation only marks the rest stale.
    expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ['w', 'acme'], refetchType: 'none' }));
    expect(toasts()).toEqual([]);
    expect(done).toBeUndefined();
    await act(async () => { refetch.resolve(); });
    await flush();
    expect(toasts()).toEqual(['Renamed']);
    expect(done).toBe(true);
  });
});

describe('useAsyncForm', () => {
  it('is busy while it runs, hands the result to onDone and resolves true', async () => {
    const d = deferred<number>();
    const onDone = vi.fn();
    const { result } = renderHook(() => useAsyncForm(() => d.promise, { onDone }), undefined, workspace());
    const preventDefault = vi.fn();
    act(() => result.current.onSubmit({ preventDefault } as never));
    expect(preventDefault).toHaveBeenCalled();
    expect(result.current.busy).toBe(true);
    // Submitting again while busy does nothing.
    await act(async () => { expect(await result.current.submit()).toBe(false); });
    await act(async () => { d.resolve(42); });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith(42);
    expect(result.current.busy).toBe(false);
    expect(result.current.error).toBe('');
  });

  it('shows the error under the form: its own message, the custom one or the fallback', async () => {
    let next: unknown = new ApiError(400, 'invalid', 'Pick a later date.');
    const custom = (e: unknown) => (e instanceof ApiError && e.code === 'conflict' ? 'Already taken.' : undefined);
    const { result } = renderHook(() => useAsyncForm(() => Promise.reject(next), { fallback: 'Could not create it', error: custom }), undefined, workspace());
    await act(async () => { expect(await result.current.submit()).toBe(false); });
    expect(result.current.error).toBe('Pick a later date.');
    next = new Error('offline');
    await act(async () => { await result.current.submit(); });
    expect(result.current.error).toBe('Could not create it');
    next = new ApiError(409, 'conflict', 'conflict');
    await act(async () => { await result.current.submit(); });
    expect(result.current.error).toBe('Already taken.');
    act(() => result.current.clearError());
    expect(result.current.error).toBe('');
    act(() => result.current.setError('Name it first.'));
    expect(result.current.error).toBe('Name it first.');
    expect(toasts()).toEqual([]);
  });

  it('with settle, refetches the workspace before it counts as done, then says ok', async () => {
    const qc = new QueryClient();
    const order: string[] = [];
    vi.spyOn(qc, 'refetchQueries').mockImplementation(async () => { order.push('refetch'); });
    const { result } = renderHook(() => useAsyncForm(async () => 'Bo', {
      settle: true, ok: (n) => `Added ${n}`, onDone: () => order.push('done'),
    }), undefined, workspace(qc));
    await act(async () => { expect(await result.current.submit()).toBe(true); });
    expect(order).toEqual(['refetch', 'done']);
    expect(toasts()).toEqual(['Added Bo']);
  });

  it('sets no state once the form has gone', async () => {
    const d = deferred<number>();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result, unmount } = renderHook(() => useAsyncForm(() => d.promise), undefined, workspace());
    let submitting: Promise<boolean> | undefined;
    act(() => { submitting = result.current.submit(); });
    unmount();
    d.reject(new Error('late'));
    expect(await submitting).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('useOptimisticSave', () => {
  it('shows the new value at once and keeps it until the server has it', async () => {
    const d = deferred();
    const save = vi.fn(() => d.promise);
    const { result, rerender } = renderHook((server: string) => useOptimisticSave(server, save), 'todo' as string, workspace());
    act(() => result.current[1]('done'));
    expect(result.current[0]).toBe('done');
    await flush();
    expect(save).toHaveBeenCalledWith('done');
    await act(async () => { d.resolve(); });
    // Saved, but the refetch has not landed: the new value stays rather than flashing back.
    expect(result.current[0]).toBe('done');
    rerender('done');
    expect(result.current[0]).toBe('done');
    // Caught up: the server's value shows from here on.
    rerender('blocked');
    expect(result.current[0]).toBe('blocked');
  });

  it('a failed save toasts and goes back to the server’s value', async () => {
    const save = vi.fn(() => Promise.reject(new Error('offline')));
    const { result } = renderHook((server: string) => useOptimisticSave(server, save, { fail: 'Could not change the status' }), 'todo' as string, workspace());
    act(() => result.current[1]('done'));
    expect(result.current[0]).toBe('done');
    await flush();
    expect(toasts()).toEqual(['Could not change the status']);
    expect(result.current[0]).toBe('todo');
  });

  it('changes made while one saves wait their turn, and only the latest is sent', async () => {
    const first = deferred();
    const save = vi.fn((v: string) => (v === 'b' ? first.promise : Promise.resolve()));
    const { result } = renderHook((server: string) => useOptimisticSave(server, save), 'a' as string, workspace());
    act(() => result.current[1]('b'));
    await flush();
    act(() => result.current[1]('c'));
    act(() => result.current[1]('d'));
    await flush();
    expect(save.mock.calls.map((c) => c[0])).toEqual(['b']);
    expect(result.current[0]).toBe('d');
    await act(async () => { first.resolve(); });
    await flush();
    expect(save.mock.calls.map((c) => c[0])).toEqual(['b', 'd']);
    expect(result.current[0]).toBe('d');
  });
});

// ---------------------------------------------------------------- inline edit

type EditProps = { value: string; onSave: (v: string) => Promise<unknown>; multiline?: boolean; allowEmpty?: boolean; toggle?: boolean };
let edit: ReturnType<typeof useInlineEdit<HTMLTextAreaElement>> | undefined;
function Editor({ toggle, ...o }: EditProps) {
  const e = useInlineEdit(o);
  edit = e;
  if (toggle && !e.editing) return createElement('span', { className: 'read' }, e.shown);
  return createElement(o.multiline ? 'textarea' : 'input', { 'aria-label': 'Title', ...e.fieldProps } as never);
}
function editor(props: EditProps, around?: (n: ReactNode) => ReactNode) {
  const ws = workspace();
  const wrap = (n: ReactNode) => ws(around ? around(n) : n);
  const m = mount(wrap(createElement(Editor, props)));
  const field = () => document.querySelector<HTMLInputElement | HTMLTextAreaElement>('[aria-label="Title"]')!;
  return { ...m, field, rerender: (p: EditProps) => m.rerender(wrap(createElement(Editor, p))) };
}

describe('useInlineEdit', () => {
  it('Enter saves the trimmed text and leaves the field; the saved text shows until the server has it', async () => {
    const d = deferred();
    const onSave = vi.fn(() => d.promise);
    const { field, rerender } = editor({ value: 'Old title', onSave });
    focus(field());
    expect(edit!.editing).toBe(true);
    type(field(), '  New title  ');
    key(field(), 'Enter');
    expect(document.activeElement).not.toBe(field());
    expect(edit!.editing).toBe(false);
    await flush();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith('New title');
    expect(field().value).toBe('New title');
    await act(async () => { d.resolve(); });
    expect(field().value).toBe('New title');
    rerender({ value: 'New title', onSave });
    rerender({ value: 'Renamed elsewhere', onSave });
    expect(field().value).toBe('Renamed elsewhere');
  });

  it('Escape drops the change and leaves the field without closing the dialog around it', async () => {
    const onSave = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    const { field } = editor({ value: 'Old', onSave }, (n) => createElement(Modal, { open: true, onClose, label: 'Edit', children: n }));
    focus(field());
    type(field(), 'Changed');
    key(field(), 'Escape');
    await flush();
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(field().value).toBe('Old');
    expect(document.activeElement).not.toBe(field());
  });

  it('blur saves; an unchanged or emptied field saves nothing', async () => {
    const onSave = vi.fn(() => Promise.resolve());
    const { field } = editor({ value: 'Old', onSave });
    focus(field());
    type(field(), ' Old ');
    blur(field());
    focus(field());
    type(field(), '   ');
    blur(field());
    await flush();
    expect(onSave).not.toHaveBeenCalled();
    expect(field().value).toBe('Old');
    focus(field());
    type(field(), 'New');
    blur(field());
    await flush();
    expect(onSave).toHaveBeenCalledWith('New');
  });

  it('allowEmpty saves an emptied field', async () => {
    const onSave = vi.fn(() => Promise.resolve());
    const { field } = editor({ value: 'A brief', onSave, allowEmpty: true, multiline: true });
    focus(field());
    type(field(), '  ');
    blur(field());
    await flush();
    expect(onSave).toHaveBeenCalledWith('');
  });

  it('multiline: Enter types a new line and ⌘↵ saves', async () => {
    const onSave = vi.fn(() => Promise.resolve());
    const { field } = editor({ value: 'Line', onSave, multiline: true });
    focus(field());
    type(field(), 'Line\nTwo');
    expect(key(field(), 'Enter').defaultPrevented).toBe(false);
    expect(edit!.editing).toBe(true);
    expect(key(field(), 'Enter', MOD).defaultPrevented).toBe(true);
    await flush();
    expect(onSave).toHaveBeenCalledWith('Line\nTwo');
  });

  it('single line: line breaks typed or pasted are dropped', () => {
    const { field } = editor({ value: '', onSave: () => Promise.resolve() });
    focus(field());
    type(field(), 'One\nTwo');
    expect(field().value).toBe('OneTwo');
  });

  it('the Enter that ends an input method’s composition does not save', async () => {
    const onSave = vi.fn(() => Promise.resolve());
    const { field } = editor({ value: 'Old', onSave });
    focus(field());
    type(field(), '新しい');
    key(field(), 'Enter', { isComposing: true });
    await flush();
    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field());
  });

  it('start() shows the field, focused, with the caret placed', () => {
    const { field } = editor({ value: 'Hello world', onSave: () => Promise.resolve(), toggle: true });
    expect(document.querySelector('.read')?.textContent).toBe('Hello world');
    act(() => edit!.start(5));
    expect(document.activeElement).toBe(field());
    expect([field().selectionStart, field().selectionEnd]).toEqual([5, 5]);
    key(field(), 'Escape');
    expect(document.querySelector('.read')).not.toBeNull();
    act(() => edit!.start('all'));
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 11]);
    act(() => edit!.cancel());
    act(() => edit!.start());
    expect(field().selectionStart).toBe(11);
  });

  it('a failed save toasts and the server’s value comes back', async () => {
    const onSave = vi.fn(() => Promise.reject(new Error('offline')));
    const { field } = editor({ value: 'Old', onSave });
    focus(field());
    type(field(), 'New');
    key(field(), 'Enter');
    await flush();
    expect(toasts()).toEqual(['Could not save. Try again.']);
    expect(field().value).toBe('Old');
  });
});

// ---------------------------------------------------------------- options

type Fruit = { id: string; name: string };
const fruit = (...names: string[]): Fruit[] => names.map((name) => ({ id: name.toLowerCase(), name }));
type ListProps = { items: Fruit[]; onPick: (f: Fruit) => void; wrap?: boolean; typeahead?: boolean; pickOnTab?: boolean; initialKey?: string; onExitUp?: () => void };
let opts: ReturnType<typeof useActiveOption<Fruit>> | undefined;
function List({ items, typeahead, ...rest }: ListProps) {
  const o = useActiveOption({ items, getKey: (f) => f.id, ...(typeahead ? { typeahead: (f: Fruit) => f.name } : {}), ...rest });
  opts = o;
  const onKeyDown = (e: Parameters<typeof o.onKeyDown>[0]) => { o.onKeyDown(e); };
  return createElement('div', null,
    createElement('input', { 'aria-label': 'Search', 'aria-activedescendant': o.activeId, onKeyDown }),
    createElement('div', { role: 'listbox', tabIndex: 0, onKeyDown }, items.map((f, i) => createElement('div', { key: f.id, ...o.optionProps(f, i) }, f.name))));
}
function list(props: ListProps) {
  const m = mount(createElement(List, props));
  return {
    ...m,
    input: () => m.host.querySelector<HTMLInputElement>('[aria-label="Search"]')!,
    box: () => m.host.querySelector<HTMLElement>('[role="listbox"]')!,
    activeName: () => opts!.active?.name,
    rerender: (p: ListProps) => m.rerender(createElement(List, p)),
  };
}

describe('useActiveOption', () => {
  it('arrows move, stopping at the ends or wrapping; the active option is named for assistive tech', () => {
    const l = list({ items: fruit('Apple', 'Banana', 'Cherry'), onPick: vi.fn() });
    expect(l.activeName()).toBe('Apple');
    key(l.input(), 'ArrowUp');
    expect(l.activeName()).toBe('Apple');
    key(l.input(), 'ArrowDown');
    key(l.input(), 'ArrowDown');
    key(l.input(), 'ArrowDown');
    expect(l.activeName()).toBe('Cherry');
    const option = document.getElementById(opts!.activeId!)!;
    expect(option.textContent).toBe('Cherry');
    expect(option.getAttribute('aria-selected')).toBe('true');
    expect(l.input().getAttribute('aria-activedescendant')).toBe(option.id);

    const w = list({ items: fruit('Apple', 'Banana'), onPick: vi.fn(), wrap: true });
    key(w.input(), 'ArrowUp');
    expect(w.activeName()).toBe('Banana');
    key(w.input(), 'ArrowDown');
    expect(w.activeName()).toBe('Apple');
  });

  it('stays on its item as results change, and keeps its place when that item goes', () => {
    const onPick = vi.fn();
    const l = list({ items: fruit('Apple', 'Banana', 'Cherry'), onPick, initialKey: 'banana' });
    expect(l.activeName()).toBe('Banana');
    l.rerender({ items: fruit('Date', 'Apple', 'Banana', 'Cherry'), onPick });
    expect(l.activeName()).toBe('Banana');
    expect(opts!.activeIndex).toBe(2);
    l.rerender({ items: fruit('Date', 'Apple', 'Cherry'), onPick });
    expect(l.activeName()).toBe('Cherry');
    l.rerender({ items: fruit('Date'), onPick });
    expect(l.activeName()).toBe('Date');
    l.rerender({ items: [], onPick });
    expect(opts!.active).toBeUndefined();
    expect(opts!.activeId).toBeUndefined();
    expect(key(l.input(), 'ArrowDown').defaultPrevented).toBe(false);
    // A new query starts from the top.
    l.rerender({ items: fruit('Apple', 'Banana', 'Cherry'), onPick });
    act(() => opts!.setActiveKey(undefined));
    expect(l.activeName()).toBe('Apple');
  });

  it('Home and End in the list, PageUp and PageDown anywhere; Home and End stay with the caret in a text field', () => {
    const names = Array.from({ length: 20 }, (_, i) => `Item ${i}`);
    const l = list({ items: fruit(...names), onPick: vi.fn() });
    key(l.box(), 'End');
    expect(l.activeName()).toBe('Item 19');
    key(l.box(), 'Home');
    expect(l.activeName()).toBe('Item 0');
    key(l.input(), 'PageDown');
    expect(l.activeName()).toBe('Item 8');
    key(l.input(), 'PageDown');
    key(l.input(), 'PageDown');
    expect(l.activeName()).toBe('Item 19');
    key(l.input(), 'PageUp');
    expect(l.activeName()).toBe('Item 11');
    expect(key(l.input(), 'Home').defaultPrevented).toBe(false);
    expect(l.activeName()).toBe('Item 11');
  });

  it('Enter picks (⌘↵ is left to the form); Tab picks only when asked', () => {
    const onPick = vi.fn();
    const l = list({ items: fruit('Apple', 'Banana'), onPick });
    key(l.input(), 'ArrowDown');
    expect(key(l.input(), 'Enter').defaultPrevented).toBe(true);
    expect(onPick).toHaveBeenCalledWith({ id: 'banana', name: 'Banana' });
    expect(key(l.input(), 'Enter', MOD).defaultPrevented).toBe(false);
    expect(key(l.input(), 'Tab').defaultPrevented).toBe(false);
    expect(onPick).toHaveBeenCalledTimes(1);
    l.rerender({ items: fruit('Apple', 'Banana'), onPick, pickOnTab: true });
    key(l.input(), 'Tab');
    expect(onPick).toHaveBeenCalledTimes(2);
  });

  it('typeahead jumps by the first letters typed within half a second; Space picks', () => {
    vi.useFakeTimers();
    const onPick = vi.fn();
    const l = list({ items: fruit('Apple', 'Avocado', 'Banana', 'Blueberry'), onPick, typeahead: true });
    key(l.box(), 'a');
    expect(l.activeName()).toBe('Avocado');
    act(() => { vi.advanceTimersByTime(600); });
    key(l.box(), 'a');
    expect(l.activeName()).toBe('Apple');
    act(() => { vi.advanceTimersByTime(600); });
    key(l.box(), 'b');
    key(l.box(), 'l');
    expect(l.activeName()).toBe('Blueberry');
    key(l.box(), ' ');
    expect(onPick).toHaveBeenCalledWith({ id: 'blueberry', name: 'Blueberry' });
    // Letters typed in a text field are text.
    act(() => { vi.advanceTimersByTime(600); });
    expect(key(l.input(), 'a').defaultPrevented).toBe(false);
    expect(l.activeName()).toBe('Blueberry');
  });

  it('ignores keys while composing; ↑ on the first can go back to a search box', () => {
    const onExitUp = vi.fn();
    const l = list({ items: fruit('Apple', 'Banana'), onPick: vi.fn(), onExitUp });
    key(l.input(), 'ArrowDown', { isComposing: true });
    expect(l.activeName()).toBe('Apple');
    key(l.box(), 'ArrowUp');
    expect(onExitUp).toHaveBeenCalledTimes(1);
  });

  it('the pointer highlights on move and picks on click, keeping focus where it was', () => {
    const onPick = vi.fn();
    const l = list({ items: fruit('Apple', 'Banana'), onPick });
    const banana = Array.from(document.querySelectorAll('[role="option"]'))[1]!;
    act(() => { banana.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); });
    expect(l.activeName()).toBe('Banana');
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => { banana.dispatchEvent(down); });
    expect(down.defaultPrevented).toBe(true);
    act(() => { banana.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onPick).toHaveBeenCalledWith({ id: 'banana', name: 'Banana' });
  });
});

describe('useRovingFocus', () => {
  function Menu({ cols, wrap, onExitUp }: { cols?: number; wrap?: boolean; onExitUp?: () => void }) {
    const ref = { current: null as HTMLDivElement | null };
    const onKeyDown = useRovingFocus(ref, 'button', { cols, wrap, homeEnd: true, onExitUp });
    return createElement('div', { ref: (el: HTMLDivElement | null) => { ref.current = el; }, onKeyDown },
      createElement('input', { 'aria-label': 'Search' }),
      ...['1', '2', '3', '4', '5'].map((n) => createElement('button', { key: n, type: 'button' }, n)));
  }
  const focused = () => document.activeElement?.textContent;
  const btn = (n: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === n)!;

  it('moves through a menu, from the search box into it, wrapping when asked', () => {
    const exit = vi.fn();
    mount(createElement(Menu, { wrap: true, onExitUp: exit }));
    const search = document.querySelector('input')!;
    focus(search);
    key(search, 'ArrowDown');
    expect(focused()).toBe('1');
    key(btn('1'), 'ArrowUp');
    expect(exit).toHaveBeenCalledTimes(1);
    key(btn('1'), 'End');
    expect(focused()).toBe('5');
    key(btn('5'), 'ArrowDown');
    expect(focused()).toBe('1');
  });

  it('moves through a grid by rows and columns', () => {
    mount(createElement(Menu, { cols: 2 }));
    focus(btn('1'));
    key(btn('1'), 'ArrowRight');
    expect(focused()).toBe('2');
    key(btn('2'), 'ArrowDown');
    expect(focused()).toBe('4');
    // Nothing under 4 in the short last row: its last cell.
    key(btn('4'), 'ArrowDown');
    expect(focused()).toBe('5');
    key(btn('5'), 'ArrowDown');
    expect(focused()).toBe('5');
    key(btn('5'), 'ArrowUp');
    expect(focused()).toBe('3');
  });
});

describe('useMenuSearch', () => {
  const items = ['Launch plan', 'Plan the launch party', 'Budget'];
  it('keeps the items that contain every word typed, in any case and order', () => {
    const { result } = renderHook(() => useMenuSearch(items, { text: (s) => s }), undefined);
    expect(result.current.shown).toEqual(items);
    act(() => result.current.setQ('  LAUNCH  pl '));
    expect(result.current.shown).toEqual(['Launch plan', 'Plan the launch party']);
    act(() => result.current.setQ('party launch'));
    expect(result.current.shown).toEqual(['Plan the launch party']);
    expect(result.current.first).toBe('Plan the launch party');
    act(() => result.current.setQ('nothing'));
    expect(result.current.first).toBeUndefined();
  });

  it('clears the query when the menu closes', () => {
    const { result, rerender } = renderHook((open: boolean) => useMenuSearch(items, { text: (s) => s, open }), true as boolean);
    act(() => result.current.setQ('budget'));
    rerender(true);
    expect(result.current.q).toBe('budget');
    rerender(false);
    expect(result.current.q).toBe('');
    expect(result.current.shown).toEqual(items);
  });
});

// ---------------------------------------------------------------- the rest

describe('useDirtyGuard', () => {
  it('closes at once with nothing typed; keep mode keeps the draft and says so', () => {
    const onClose = vi.fn();
    const onKeep = vi.fn();
    const { result, rerender } = renderHook((dirty: boolean) => useDirtyGuard({ dirty, onClose, mode: 'keep', onKeep }), false as boolean);
    expect(result.current.guardBackdrop).toBe(false);
    act(() => result.current.dismiss());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onKeep).not.toHaveBeenCalled();
    rerender(true);
    expect(result.current.guardBackdrop).toBe(true);
    act(() => result.current.dismiss());
    expect(onKeep).toHaveBeenCalledTimes(1);
    expect(toasts()).toEqual(['Draft kept']);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('confirm mode asks first and closes only on yes', async () => {
    const onClose = vi.fn();
    function Form() {
      const g = useDirtyGuard({ dirty: true, onClose, mode: 'confirm' });
      return createElement('div', null, createElement('button', { type: 'button', onClick: g.dismiss }, 'Close'), g.dialog);
    }
    mount(createElement(Form));
    const click = (text: string) => act(() => { Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text)!.click(); });
    click('Close');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Discard changes?');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('What you typed here will be lost.');
    click('Cancel');
    await flush();
    expect(onClose).not.toHaveBeenCalled();
    click('Close');
    click('Discard');
    await flush();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('useSessionState', () => {
  it('outlives the component for the session, per key', () => {
    const a = renderHook(() => useSessionState('test:folds', () => ({ done: true })), undefined);
    expect(a.result.current[0]).toEqual({ done: true });
    act(() => a.result.current[1]((f) => ({ ...f, done: false })));
    expect(a.result.current[0]).toEqual({ done: false });
    a.unmount();
    const b = renderHook(() => useSessionState('test:folds', { done: true }), undefined);
    expect(b.result.current[0]).toEqual({ done: false });
    const other = renderHook(() => useSessionState('test:other', 7), undefined);
    expect(other.result.current[0]).toBe(7);
  });

  it('components on the same key share it', () => {
    const a = renderHook(() => useSessionState('test:shared', 0), undefined);
    const b = renderHook(() => useSessionState('test:shared', 0), undefined);
    act(() => a.result.current[1](3));
    expect(b.result.current[0]).toBe(3);
  });
});

describe('useTimeoutFlag', () => {
  it('raises the flag for the time given; triggering again restarts it', () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useTimeoutFlag(1000), undefined);
    expect(result.current[0]).toBe(false);
    act(() => result.current[1]());
    expect(result.current[0]).toBe(true);
    act(() => { vi.advanceTimersByTime(600); });
    act(() => result.current[1]());
    act(() => { vi.advanceTimersByTime(600); });
    expect(result.current[0]).toBe(true);
    act(() => { vi.advanceTimersByTime(400); });
    expect(result.current[0]).toBe(false);
    act(() => result.current[1]());
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('useQueryView', () => {
  it('shows an error only when there is no data to show', () => {
    const err = new Error('offline');
    expect(useQueryView({ data: undefined, error: null, isPending: true })).toBe('loading');
    expect(useQueryView({ data: undefined, error: err, isPending: false })).toBe('error');
    expect(useQueryView({ data: [1], error: err, isPending: false })).toBe('ready');
    expect(useQueryView({ data: [], error: null, isPending: false })).toBe('empty');
    expect(useQueryView({ data: { items: [] }, error: null, isPending: false }, (d) => d.items.length === 0)).toBe('empty');
  });
});
