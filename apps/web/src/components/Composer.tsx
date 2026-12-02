import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type RefObject } from 'react';
import { api, ApiError, wsPath, type ActorRef, type TaskDetail } from '../api';
import { keys, useWs } from '../data';
import { errorMessage, newKey } from '../lib';
import { toast } from '../toast';
import { isPdf, type PageSelection } from './Attachments';
import { ActorAvatar } from './Avatar';
import { HandIcon, I, Icon } from './icons';
import { MentionArea, toStored, type Mentions } from './MentionArea';

export interface ReplyTo { cursor: number; actor: ActorRef | null; name: string; mine: boolean; snippet: string }

/** Mentions are stored as @[actor:id]. Files upload as they are added but join the task only with the comment. */
export function Composer({ task, selection, onClearSelection, area, replyTo, onCancelReply }: {
  task: TaskDetail; selection: PageSelection; onClearSelection: () => void;
  area: RefObject<HTMLTextAreaElement | null>; replyTo: ReplyTo | null; onCancelReply: () => void;
}) {
  const { ws } = useWs();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<Mentions>(new Map());
  // Unused uploads expire on their own.
  const [files, setFiles] = useState<{ id: string; filename: string }[]>([]);
  const [uploading, setUploading] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  // One key per draft: a retried post never creates a second comment.
  const draftKey = useRef(newKey());
  const fileInput = useRef<HTMLInputElement>(null);
  const selFile = selection ? task.attachments.find((a) => a.id === selection.attachmentId) : undefined;
  // Name the file only when the task has more than one PDF to point at.
  const manyPdfs = task.attachments.filter(isPdf).length > 1;

  const upload = async (list: FileList | File[]) => {
    for (const f of Array.from(list)) {
      setUploading((n) => n + 1);
      try {
        const up = await api.post<{ attachmentId: string; uploadUrl: string }>(wsPath(ws, '/uploads'), {
          taskId: task.ref, filename: f.name || 'file', contentType: f.type || 'application/octet-stream', size: f.size,
        });
        const res = await fetch(up.uploadUrl, { method: 'PUT', body: f, headers: { 'Content-Type': f.type || 'application/octet-stream' } });
        if (!res.ok) throw new ApiError(res.status, 'upload', `Upload failed (${res.status})`);
        setFiles((prev) => [...prev, { id: up.attachmentId, filename: f.name || 'file' }]);
      } catch (e) {
        toast(`${f.name}: ${errorMessage(e, 'could not upload')}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const form = useRef<HTMLFormElement>(null);
  const empty = !text.trim() && files.length === 0;
  const submit = async () => {
    if (empty) { area.current?.focus(); return; }
    if (busy || uploading) return;
    setBusy(true);
    const body = toStored(text.trim(), mentions) || (files.length === 1 ? `Attached ${files[0]!.filename}` : `Attached ${files.length} files`);
    try {
      const { commentId } = await api.post<{ commentId: string }>(wsPath(ws, `/tasks/${task.ref}/comments`), {
        body,
        ...(selection ? { anchor: { attachmentId: selection.attachmentId, page: selection.page } } : {}),
        idempotencyKey: draftKey.current,
      });
      for (const f of files) await api.post(wsPath(ws, `/uploads/${f.id}/finalize`), { commentId });
      // The box keeps its place on screen while the thread above it changes (the new comment, a raised hand that
      // closes); the thread moves up instead. The thread and the task load before the box empties, so the words move
      // from one to the other at once.
      if (form.current) pinOnScreen(form.current);
      await Promise.all([
        qc.refetchQueries({ queryKey: keys.activity(ws, task.ref), exact: true }),
        qc.refetchQueries({ queryKey: keys.task(ws, task.ref), exact: true }),
      ]).catch(() => undefined);
      draftKey.current = newKey();
      setText('');
      setFiles([]);
      setMentions(new Map());
      onClearSelection();
      onCancelReply();
      void qc.invalidateQueries({ queryKey: keys.ws(ws) });
    } catch (e) {
      toast(errorMessage(e, 'Could not post the comment'));
    } finally {
      setBusy(false);
    }
  };

  const replyName = replyTo ? (replyTo.mine ? 'your' : `${replyTo.name}'s`) : '';
  return (
    <form ref={form} className={`td-composer${dragging ? ' dragging' : ''}`} aria-label="Add a comment" onSubmit={(e) => { e.preventDefault(); void submit(); }}
      onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer.types.includes('Files')) setDragging(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) void upload(e.dataTransfer.files); }}>
      {replyTo && (
        <div className="td-replyto">
          {replyTo.actor && <ActorAvatar actor={replyTo.actor} size={16} ring="var(--bg-input)" />}
          <a href={`#act-${replyTo.cursor}`} className="td-replyto-link"
            onClick={(e) => { e.preventDefault(); document.getElementById(`act-${replyTo.cursor}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }}>
            Replying to <span className="td-replyto-who">{replyName} raised hand</span><HandIcon size={12} />
          </a>
          {replyTo.snippet && <span className="td-replyto-quote">“{replyTo.snippet}”</span>}
          <button type="button" className="icon-btn td-replyto-x" aria-label={`Stop replying to ${replyName} raised hand`} onClick={onCancelReply}>
            <Icon d={I.x} size={10} sw={1.8} />
          </button>
        </div>
      )}
      {(selection || files.length > 0 || uploading > 0) && (
        <div className="td-composer-chips">
          {selection && (
            <span className="td-chip" title={selFile ? `Page ${selection.page} of ${selFile.filename}` : undefined}>
              <span className="td-chip-label">On page {selection.page}{manyPdfs && selFile ? ` of ${selFile.filename}` : ''}</span>
              <button type="button" aria-label="Remove page from comment" onClick={onClearSelection}><Icon d={I.x} size={10} sw={1.8} /></button>
            </span>
          )}
          {files.map((f) => (
            <span key={f.id} className="td-chip file" title={f.filename}>
              <span className="td-chip-label">{f.filename}</span>
              <button type="button" aria-label={`Remove ${f.filename}`} onClick={() => setFiles(files.filter((x) => x.id !== f.id))}><Icon d={I.x} size={10} sw={1.8} /></button>
            </span>
          ))}
          {uploading > 0 && <span className="td-uploading" aria-live="polite">Uploading…</span>}
        </div>
      )}
      <label htmlFor="comment" className="sr">Comment</label>
      <MentionArea id="comment" task={task} area={area} value={text} onChange={setText} mentions={mentions} onMentionsChange={setMentions}
        placeholder={replyTo && !replyTo.mine ? `What should ${replyTo.name} change?` : task.status === 'needs_attention'
          ? 'Answer the raised hand. Your reply sends the task back to work.'
          : 'Leave a comment. @mention an assignee to ask for a change.'}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); }
          // Like the title and description: Escape leaves the box (the draft stays), so the page's keys work again.
          if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.blur(); }
        }}
        onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void upload(e.clipboardData.files); } }} />
      <div className="td-composer-foot">
        <button type="button" className="icon-btn td-attach" aria-label="Attach a file" title="Attach a file" onClick={() => fileInput.current?.click()}>
          <Icon d={I.clip} sw={1.3} />
        </button>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) void upload(e.target.files); e.target.value = ''; }} />
        <span className="spacer" />
        <button type="submit" className="btn btn-primary" disabled={busy || uploading > 0} title="Comment (⌘↵)">
          {busy ? 'Sending…' : replyTo && !replyTo.mine ? `Send to ${replyTo.name}` : 'Comment'}
        </button>
      </div>
    </form>
  );
}

/**
 * Holds `el` at its place on screen for a few seconds while content above it changes size, by scrolling its scroller
 * by the same amount. ResizeObserver runs after layout and before paint, so nothing visibly jumps. The reader
 * scrolling or typing ends it.
 */
function pinOnScreen(el: HTMLElement, ms = 3000) {
  const scroller = scrollParent(el);
  if (!scroller) return;
  const top = el.getBoundingClientRect().top;
  // The browser's scroll anchoring does it within the frame once nothing above `el` can be the anchor.
  const above: HTMLElement[] = [];
  for (let n: HTMLElement | null = el; n && n !== scroller; n = n.parentElement) {
    for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s instanceof HTMLElement) above.push(s);
  }
  const anchors = above.map((n) => n.style.overflowAnchor);
  for (const n of above) n.style.overflowAnchor = 'none';
  const hold = () => {
    const drift = el.getBoundingClientRect().top - top;
    if (Math.abs(drift) >= 1) scroller.scrollTop += drift;
  };
  const ro = new ResizeObserver(hold);
  for (const child of Array.from(scroller.children)) ro.observe(child);
  const target = scroller === document.scrollingElement ? window : scroller;
  const stop = () => {
    above.forEach((n, i) => { n.style.overflowAnchor = anchors[i]!; });
    ro.disconnect();
    clearTimeout(timer);
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) target.removeEventListener(type, stop);
  };
  const timer = setTimeout(stop, ms);
  for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) target.addEventListener(type, stop, { passive: true });
}

/** The nearest ancestor that scrolls, or the page. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if ((overflowY === 'auto' || overflowY === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement as HTMLElement | null;
}
