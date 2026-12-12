import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { api, ApiError, wsPath, type ActorRef, type TaskDetail } from '../api';
import { keys, useWs } from '../data';
import { keyHandler, useFocusAfterRemove, useWsAction } from '../hooks';
import { errorMessage, newKey } from '../lib';
import { toast } from '../toast';
import { Button, IconButton, RemovableChip, RemoveButton, shortcutHint } from '../ui';
import { isPdf, type PageSelection } from './Attachments';
import { useWaitingQuestion } from './Activity';
import { ActorAvatar } from './Avatar';
import { HandIcon, I } from './icons';
import { MentionArea, toStored, type Mentions } from './MentionArea';

export interface ReplyTo { cursor: number; actor: ActorRef | null; name: string; mine: boolean; snippet: string }

/** Mentions are stored as @[actor:id]. Files upload as they are added but join the task only with the comment. */
export function Composer({ task, selection, onClearSelection, area, replyTo, onCancelReply }: {
  task: TaskDetail; selection: PageSelection; onClearSelection: () => void;
  area: RefObject<HTMLTextAreaElement | null>; replyTo: ReplyTo | null; onCancelReply: () => void;
}) {
  const { ws } = useWs();
  const question = useWaitingQuestion(task);
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<Mentions>(new Map());
  // Unused uploads expire on their own.
  const [files, setFiles] = useState<{ id: string; filename: string }[]>([]);
  const [uploading, setUploading] = useState(0);
  const { run, pending: busy } = useWsAction();
  const [dragging, setDragging] = useState(false);
  // One key per draft: a retried post never creates a second comment.
  const draftKey = useRef(newKey());
  const fileInput = useRef<HTMLInputElement>(null);
  const selFile = selection ? task.attachments.find((a) => a.id === selection.attachmentId) : undefined;
  // Name the file only when the task has more than one PDF to point at.
  const manyPdfs = task.attachments.filter(isPdf).length > 1;

  // Files upload on their own, each saying if it failed: one bad file never stops the rest, and a second drop while
  // the first uploads still goes. Nothing on the task changes until the comment is posted.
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
  // A chip's × hands focus to the next chip, else the box.
  const focusAfterRemove = useFocusAfterRemove(form, '.td-composer-chips .x-btn, textarea');
  // Holding the box in place ends when the page goes.
  const unpin = useRef<(() => void) | null>(null);
  useEffect(() => () => unpin.current?.(), []);
  const empty = !text.trim() && files.length === 0;
  const submit = async () => {
    if (empty) { area.current?.focus(); return; }
    if (uploading) return;
    const body = toStored(text.trim(), mentions) || (files.length === 1 ? `Attached ${files[0]!.filename}` : `Attached ${files.length} files`);
    // A failure keeps the draft and its key, so trying again never posts it twice.
    await run(async () => {
      const { commentId } = await api.post<{ commentId: string }>(wsPath(ws, `/tasks/${task.ref}/comments`), {
        body,
        ...(selection ? { anchor: { attachmentId: selection.attachmentId, page: selection.page } } : {}),
        idempotencyKey: draftKey.current,
      });
      for (const f of files) await api.post(wsPath(ws, `/uploads/${f.id}/finalize`), { commentId });
      // The box keeps its place on screen while the thread above it changes (the new comment, a raised hand that
      // closes); the thread moves up instead. The thread and the task load before the box empties, so the words move
      // from one to the other at once.
      if (form.current) { unpin.current?.(); unpin.current = pinOnScreen(form.current); }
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
    }, { fail: 'Could not post the comment' });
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
          <RemoveButton label={`Stop replying to ${replyName} raised hand`} onClick={onCancelReply} className="td-replyto-x" />
        </div>
      )}
      {(selection || files.length > 0 || uploading > 0) && (
        <div className="td-composer-chips">
          {selection && (
            <RemovableChip size="sm" removeLabel="Remove page from comment" onRemove={() => { focusAfterRemove(0); onClearSelection(); }}
              label={<span title={selFile ? `Page ${selection.page} of ${selFile.filename}` : undefined}>On page {selection.page}{manyPdfs && selFile ? ` of ${selFile.filename}` : ''}</span>} />
          )}
          {files.map((f, i) => (
            <RemovableChip key={f.id} size="sm" className="td-chip-file" removeLabel={`Remove ${f.filename}`}
              onRemove={() => { focusAfterRemove(i + (selection ? 1 : 0)); setFiles(files.filter((x) => x.id !== f.id)); }}
              label={<span title={f.filename}>{f.filename}</span>} />
          ))}
          {uploading > 0 && <span className="td-uploading" aria-live="polite">Uploading…</span>}
        </div>
      )}
      <label htmlFor="comment" className="sr">Comment</label>
      <MentionArea id="comment" task={task} area={area} value={text} onChange={setText} mentions={mentions} onMentionsChange={setMentions}
        placeholder={replyTo && !replyTo.mine ? `What should ${replyTo.name} change?` : question?.byReply ? 'Reply yes or no, or use Allow and Deny.'
          : question?.mine ? 'Use Allow or Deny on each question.'
          : task.status === 'needs_attention' && !question ? 'Answer the raised hand. Your reply sends the task back to work.'
            : 'Leave a comment. @mention an assignee to ask for a change.'}
        // ⌘↵ sends (the box submits its form). Like the title and brief, Escape leaves the box (the draft stays), so the
        // page's keys work again.
        onKeyDown={keyHandler({ escape: (e) => e.currentTarget.blur() })}
        onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void upload(e.clipboardData.files); } }} />
      <div className="td-composer-foot">
        <IconButton label="Attach a file" icon={I.clip} iconSize={16} sw={1.3} onClick={() => fileInput.current?.click()} />
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) void upload(e.target.files); e.target.value = ''; }} />
        <span className="spacer" />
        <Button type="submit" variant="primary" disabled={busy || uploading > 0} title={`Comment (${shortcutHint('send')})`}>
          {busy ? 'Sending…' : replyTo && !replyTo.mine ? `Send to ${replyTo.name}` : 'Comment'}
        </Button>
      </div>
    </form>
  );
}

/**
 * Holds `el` at its place on screen for a few seconds while content above it changes size, by scrolling its scroller
 * by the same amount. ResizeObserver runs after layout and before paint, so nothing visibly jumps. The reader
 * scrolling or typing ends it, and so does the function it returns.
 */
function pinOnScreen(el: HTMLElement, ms = 3000): () => void {
  const scroller = scrollParent(el);
  if (!scroller) return () => undefined;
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
  return stop;
}

/** The nearest ancestor that scrolls, or the page. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if ((overflowY === 'auto' || overflowY === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement as HTMLElement | null;
}
