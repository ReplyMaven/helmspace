import { fileKind, TEXT_KINDS, type FileKind } from '@helmspace/core/file-kinds';
import { useQuery } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type MouseEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { Attachment } from '../api';
import { useWs } from '../data';
import { isComposing, useQueryView } from '../hooks';
import { fileSize, fullTime, when } from '../lib';
import { IconButton, LinkButton, Modal } from '../ui';
import { Avatar } from './Avatar';
import { I, Icon } from './icons';
import { Markdown } from './Markdown';

/** When a signed file URL stops working (its `exp`, in milliseconds); Infinity when it has none. */
function linkExpiresAt(url: string): number {
  const exp = Number(new URL(url, location.href).searchParams.get('exp'));
  return Number.isFinite(exp) && exp > 0 ? exp : Infinity;
}

/** The same signed URL, served as a download. */
export const downloadUrl = (file: Attachment) => `${file.url}${file.url.includes('?') ? '&' : '?'}download=1`;

/** Bigger text files are offered as a download: they would be slow to lay out. */
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_TABLE_ROWS = 1000;

/** A file's glyph: a page of code, a picture, or a plain file. */
export const fileIcon = (kind: FileKind) => (kind === 'html' ? I.code : kind === 'image' ? I.image : I.file);

/** How the viewer shows a file. The server serves each kind to match (packages/core/src/file-kinds.ts). */
export function viewKind(file: Attachment): FileKind {
  const kind = fileKind(file.contentType, file.filename);
  return TEXT_KINDS.has(kind) && (file.size ?? 0) > MAX_TEXT_BYTES ? 'download' : kind;
}

type Host = { open: (id: string) => void; has: (id: string) => boolean };
const ViewerContext = createContext<Host | null>(null);

/**
 * Props for a link to a file. A plain click opens the file in the viewer; a modified click (new tab, save link) keeps
 * the browser's own behavior, and so does a page without a viewer.
 */
export function useFileLink() {
  const host = useContext(ViewerContext);
  return (file: Attachment) => {
    const download = viewKind(file) === 'download';
    return {
      href: download ? downloadUrl(file) : file.url,
      ...(download ? {} : { target: '_blank' }),
      rel: 'noopener noreferrer',
      onClick: (e: MouseEvent<HTMLAnchorElement>) => {
        if (!host?.has(file.id) || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        host.open(file.id);
      },
    };
  };
}

type ViewerState = { fileViewer?: boolean } | null;

/**
 * Opens a task's files over the page. The open file is in the URL (?file=<attachmentId>), so a link can point at it;
 * opening adds a history entry, so Back closes it.
 */
export function FileViewerHost({ files, onStale, children }: { files: Attachment[]; onStale?: () => void; children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const id = new URLSearchParams(location.search).get('file');
  const index = id ? files.findIndex((f) => f.id === id) : -1;
  const pushed = !!(location.state as ViewerState)?.fileViewer;
  const url = index >= 0 ? files[index]!.url : null;

  // File links are signed for a while. A page left open longer gets fresh ones before the file loads.
  useEffect(() => {
    if (url && linkExpiresAt(url) < Date.now() + 2 * 60_000) onStale?.();
  }, [url, onStale]);

  const show = useCallback((next: string | null, replace: boolean) => {
    const params = new URLSearchParams(location.search);
    if (next) params.set('file', next);
    else params.delete('file');
    const search = params.toString();
    navigate({ search: search ? `?${search}` : '', hash: location.hash }, { replace, state: next ? { fileViewer: replace ? pushed : true } : null });
  }, [location.search, location.hash, navigate, pushed]);

  const host = useMemo<Host>(() => ({ open: (fileId) => show(fileId, !!id), has: (fileId) => files.some((f) => f.id === fileId) }), [show, id, files]);
  const close = useCallback(() => (pushed ? navigate(-1) : show(null, true)), [pushed, navigate, show]);
  const move = useCallback((step: number) => {
    const next = files[index + step];
    if (next) show(next.id, true);
  }, [files, index, show]);

  return (
    <ViewerContext.Provider value={host}>
      {children}
      {index >= 0 && <FileViewer files={files} index={index} onMove={move} onClose={close} />}
    </ViewerContext.Provider>
  );
}

const TYPE_LABELS: Record<string, string> = {
  ppt: 'PowerPoint', pptx: 'PowerPoint', doc: 'Word', docx: 'Word', xls: 'Excel', xlsx: 'Excel',
  key: 'Keynote', numbers: 'Numbers', pages: 'Pages', zip: 'ZIP archive',
};
function typeLabel(file: Attachment): string {
  const ext = /\.([a-z0-9]+)$/i.exec(file.filename)?.[1]?.toLowerCase();
  return ext ? TYPE_LABELS[ext] ?? ext.toUpperCase() : 'File';
}

function FileViewer({ files, index, onMove, onClose }: { files: Attachment[]; index: number; onMove: (step: number) => void; onClose: () => void }) {
  const { info } = useWs();
  const file = files[index]!;
  const kind = viewKind(file);
  const compact = kind === 'download';
  const by = file.uploadedBy ? (file.uploadedBy.id === info.you.actorId ? 'You' : file.uploadedBy.name) : null;
  const hasPrev = index > 0;
  const hasNext = index < files.length - 1;
  const body = useRef<HTMLDivElement>(null);

  // Each file starts with focus on its body (so the keys scroll it), unless focus is on the viewer's own buttons.
  useEffect(() => {
    const el = body.current;
    if (el && !el.closest('.fv')?.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [file.id]);

  // ← and → move between files, unless a field or a media player has the keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || isComposing(e) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, select, video, audio, [contenteditable]')) return;
      const modals = document.querySelectorAll('[data-modal]');
      if (!modals[modals.length - 1]?.querySelector('.fv') || document.querySelector('[data-popover]')) return;
      e.preventDefault();
      onMove(e.key === 'ArrowLeft' ? -1 : 1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onMove]);

  return (
    <Modal open onClose={onClose} label={file.filename} className={compact ? 'fv compact' : 'fv'}>
      <header className="fv-head">
        {!compact && <Icon d={fileIcon(kind)} size={15} sw={1.3} color="var(--text-3)" />}
        <span className="fv-name" title={file.filename}>{file.filename}</span>
        {!compact && (
          <span className="fv-meta" title={fullTime(file.createdAt)}>
            {file.uploadedBy && <Avatar actor={file.uploadedBy} size={16} />}
            {[by, fileSize(file.size), when(file.createdAt)].filter(Boolean).join(' · ')}
          </span>
        )}
        <span className="spacer" />
        {files.length > 1 && (
          <>
            <span className="fv-count">{index + 1} of {files.length}</span>
            <IconButton label="Previous file" icon={I.back} sw={1.6} disabled={!hasPrev} onClick={() => onMove(-1)} />
            <IconButton label="Next file" icon={I.chevRight} sw={1.6} disabled={!hasNext} onClick={() => onMove(1)} />
          </>
        )}
        {!compact && (
          <>
            {/* An HTML file runs only in the viewer's frame (the server serves its source anywhere else). These two are
                links with an icon button's look, so they open and save like links. */}
            {kind !== 'html' && (
              <a className="icon-btn" href={file.url} target="_blank" rel="noopener noreferrer" aria-label="Open in a new tab" title="Open in a new tab">
                <Icon d={I.external} size={14} sw={1.5} />
              </a>
            )}
            <a className="icon-btn" href={downloadUrl(file)} rel="noopener noreferrer" aria-label={`Download ${file.filename}`} title="Download">
              <Icon d={I.download} size={14} sw={1.5} />
            </a>
          </>
        )}
        <IconButton label="Close" icon={I.x} sw={1.6} onClick={onClose} />
      </header>
      {/* Keyed by file: a new file starts at the top. */}
      <div key={file.id} ref={body} className="fv-body" data-kind={kind} tabIndex={-1} data-autofocus>
        <FileBody file={file} kind={kind} by={by} />
      </div>
    </Modal>
  );
}

function FileBody({ file, kind, by }: { file: Attachment; kind: FileKind; by: string | null }) {
  switch (kind) {
    case 'markdown': case 'json': case 'text': case 'csv': case 'tsv':
      return <TextFile file={file} kind={kind} by={by} />;
    case 'html':
      // Scripts run, in an opaque origin: no allow-same-origin, so the page reaches neither Helmspace nor its cookies.
      return <iframe className="fv-frame html" src={file.url} sandbox="allow-scripts" referrerPolicy="no-referrer" title={file.filename} />;
    case 'pdf':
      // The browser's own PDF viewer. It refuses to run in a sandbox; the server keeps the file from running script.
      return <iframe className="fv-frame" src={file.url} referrerPolicy="no-referrer" title={file.filename} />;
    case 'image':
      return <div className="fv-stage"><img src={file.url} alt={file.filename} /></div>;
    case 'video':
      return <div className="fv-stage"><video src={file.url} controls playsInline preload="metadata" aria-label={file.filename} /></div>;
    case 'audio':
      return <div className="fv-stage"><audio src={file.url} controls preload="metadata" aria-label={file.filename} /></div>;
    default:
      return <DownloadPanel file={file} by={by} />;
  }
}

function DownloadPanel({ file, by }: { file: Attachment; by: string | null }) {
  return (
    <div className="fv-dl">
      <span className="fv-dl-icon"><Icon d={I.file} size={24} sw={1.2} color="var(--text-3)" /></span>
      <span className="fv-dl-text">
        <span className="fv-dl-name">{file.filename}</span>
        <span className="fv-dl-meta">{[typeLabel(file), fileSize(file.size), by].filter(Boolean).join(' · ')}</span>
      </span>
      {/* A link, so the download can be saved or copied. */}
      <LinkButton variant="primary" size="lg" icon={I.download} href={downloadUrl(file)} sameTab>Download</LinkButton>
    </div>
  );
}

function TextFile({ file, kind, by }: { file: Attachment; kind: FileKind; by: string | null }) {
  const { ws } = useWs();
  const text = useQuery({
    // The workspace's, but outside ['w', ws]: a file never changes, so realtime refreshes need not download it again.
    queryKey: ['file-text', ws, file.id],
    queryFn: async ({ signal }) => {
      const res = await fetch(file.url, { signal });
      if (!res.ok) throw new Error(`Could not load ${file.filename}`);
      return res.text();
    },
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  // A failed refetch keeps the text it already has.
  const view = useQueryView(text, () => false);
  if (view === 'error') return <DownloadPanel file={file} by={by} />;
  if (text.data === undefined) return <span className="sr" role="status">Loading…</span>;
  if (kind === 'markdown') return <article className="fv-doc"><Markdown text={text.data} className="fv-md" /></article>;
  if (kind === 'csv' || kind === 'tsv') return <Table text={text.data} tabs={kind === 'tsv'} />;
  return <pre className="fv-pre">{kind === 'json' ? prettyJson(text.data) : text.data}</pre>;
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** Rows of a CSV or TSV file (quoted fields may hold the delimiter, quotes and line breaks). Blank lines are skipped. */
function parseDelimited(text: string, delim: string, max: number): { rows: string[][]; total: number } {
  const rows: string[][] = [];
  let total = 0;
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endRow = () => {
    row.push(field);
    field = '';
    if (row.length > 1 || row[0] !== '') {
      total++;
      if (rows.length < max) rows.push(row);
    }
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else field += c;
  }
  if (field !== '' || row.length) endRow();
  return { rows, total };
}

const NUMBER = /^[-+]?[$€£¥]?\d[\d,]*(\.\d+)?%?$/;

/** The first row is the header. Columns of numbers align right. */
function Table({ text, tabs }: { text: string; tabs: boolean }) {
  const { head, body, total, numeric } = useMemo(() => {
    const clean = text.replace(/^﻿/, '');
    const first = clean.slice(0, clean.search(/\r?\n|$/));
    // Files named .csv are sometimes tab or semicolon separated.
    const delim = tabs || (first.includes('\t') && !first.includes(',')) ? '\t' : !first.includes(',') && first.includes(';') ? ';' : ',';
    const { rows, total } = parseDelimited(clean, delim, MAX_TABLE_ROWS + 1);
    const [head = [], ...body] = rows;
    const cols = Math.max(head.length, ...body.map((r) => r.length));
    const numeric = Array.from({ length: cols }, (_, c) => {
      const cells = body.map((r) => r[c]?.trim() ?? '').filter(Boolean);
      return cells.length > 0 && cells.every((v) => NUMBER.test(v));
    });
    return { head: Array.from({ length: cols }, (_, c) => head[c] ?? ''), body, total: Math.max(0, total - 1), numeric };
  }, [text, tabs]);
  return (
    <div className="fv-table-wrap">
      <table className="fv-table">
        <thead><tr>{head.map((h, c) => <th key={c} className={numeric[c] ? 'num' : undefined}>{h}</th>)}</tr></thead>
        <tbody>
          {body.map((r, i) => <tr key={i}>{head.map((_, c) => <td key={c} className={numeric[c] ? 'num' : undefined}>{r[c] ?? ''}</td>)}</tr>)}
        </tbody>
      </table>
      {total > body.length && <p className="fv-table-more">{body.length.toLocaleString()} of {total.toLocaleString()} rows</p>}
    </div>
  );
}
