import { useEffect, useRef, useState } from 'react';
import type { Attachment } from '../api';
import { fileSize } from '../lib';
import { Skel } from '../ui';
import { downloadUrl, useFileLink } from './FileViewer';
import { I, Icon } from './icons';

export type PageSelection = { attachmentId: string; page: number } | null;

export const isImage = (a: Pick<Attachment, 'contentType'>) => /^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/.test(a.contentType);
export const isPdf = (a: Pick<Attachment, 'contentType'>) => a.contentType === 'application/pdf';
const isMedia = (a: Pick<Attachment, 'contentType'>) => /^(video|audio)\//.test(a.contentType);

/** A file's tooltip: its name, and its size when known. */
export const fileTitle = (a: Pick<Attachment, 'filename' | 'size'>) => `${a.filename}${a.size !== null ? ` · ${fileSize(a.size)}` : ''}`;

/**
 * A PDF as a strip of pages, images as thumbnails, audio and video as players, anything else as a file chip.
 * Names, thumbnails and chips open the file viewer.
 */
export function AttachmentGroup({ files, selection, onSelect }: { files: Attachment[]; selection?: PageSelection; onSelect?: (s: PageSelection) => void }) {
  const link = useFileLink();
  const images = files.filter(isImage);
  const pdfs = files.filter(isPdf);
  const media = files.filter(isMedia);
  const other = files.filter((a) => !isImage(a) && !isPdf(a) && !isMedia(a));
  return (
    <div className="td-files">
      {pdfs.map((a) => <PdfStrip key={a.id} file={a} selection={selection ?? null} onSelect={onSelect} />)}
      {images.length > 0 && (
        <div className="td-thumbs">
          {images.map((a) => (
            <a key={a.id} {...link(a)} className="td-thumb" title={fileTitle(a)}>
              <img src={a.url} alt={a.filename} loading="lazy" />
              <span>{a.filename}</span>
            </a>
          ))}
        </div>
      )}
      {media.map((a) => (
        <div key={a.id} className="td-media">
          {a.contentType.startsWith('video/')
            ? <video src={a.url} controls preload="metadata" aria-label={a.filename} />
            : <audio src={a.url} controls preload="metadata" aria-label={a.filename} />}
          <a {...link(a)} className="td-media-name">{a.filename}</a>
        </div>
      ))}
      {other.length > 0 && (
        <div className="td-file-chips">
          {other.map((a) => <FileChip key={a.id} file={a} />)}
        </div>
      )}
    </div>
  );
}

/** A file the page cannot show: a chip that opens the viewer (a chip's look on a link). */
function FileChip({ file }: { file: Attachment }) {
  const link = useFileLink();
  return (
    <a {...link(file)} className="chip btnlike td-file-chip" title={fileTitle(file)}>
      <span className="chip-val">{file.filename}</span>
    </a>
  );
}

type PdfPageProxy = { getViewport: (o: { scale: number }) => { width: number; height: number }; render: (o: unknown) => { promise: Promise<void>; cancel: () => void }; cleanup: () => void };
type PdfDoc = { numPages: number; getPage: (n: number) => Promise<PdfPageProxy>; destroy: () => Promise<void> };
type LoadingTask = { promise: Promise<PdfDoc>; destroy: () => Promise<void> };
let pdfjs: Promise<{ getDocument: (o: unknown) => LoadingTask }> | null = null;

async function loadPdfjs() {
  pdfjs ??= (async () => {
    const lib = await import('pdfjs-dist');
    const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib as unknown as { getDocument: (o: unknown) => LoadingTask };
  })();
  return pdfjs;
}

const MAX_PAGES = 30;
/** Bigger PDFs are not previewed: they would download in full in every viewer's browser. */
const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;
/** Every page thumbnail is 225px tall; wide pages stop at 400px. */
const PAGE_H = 225;
const PAGE_MAX_W = 400;
/** A page while the PDF loads: a portrait page's width. */
const PAGE_BLANK_W = 180;

function useNearScreen<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !ref.current) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), { rootMargin: '400px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [near]);
  return { ref, near };
}

/** Clicking a page selects it, so a comment can point at it. */
function PdfStrip({ file, selection, onSelect }: { file: Attachment; selection: PageSelection; onSelect?: (s: PageSelection) => void }) {
  const link = useFileLink();
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [failed, setFailed] = useState(false);
  const tooBig = (file.size ?? 0) > MAX_PREVIEW_BYTES;
  const { ref, near } = useNearScreen<HTMLDivElement>();
  useEffect(() => {
    if (!near || tooBig) return;
    let cancelled = false;
    let task: LoadingTask | null = null;
    let loaded: PdfDoc | null = null;
    void (async () => {
      try {
        const lib = await loadPdfjs();
        if (cancelled) return;
        task = lib.getDocument({
          url: file.url, isEvalSupported: false, enableXfa: false,
          // Limits for hostile files: no huge images or canvases.
          maxImageSize: 16 * 1024 * 1024, canvasMaxAreaInBytes: 64 * 1024 * 1024,
        });
        loaded = await task.promise;
        if (cancelled) void loaded.destroy();
        else setDoc(loaded);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      void task?.destroy();
      void loaded?.destroy();
    };
  }, [file.url, near, tooBig]);
  const total = doc?.numPages ?? (typeof file.meta?.pages === 'number' ? file.meta.pages : null);
  const pages = doc ? Math.min(doc.numPages, MAX_PAGES) : 0;
  const selected = selection?.attachmentId === file.id ? selection.page : null;
  return (
    <div ref={ref} className="td-pdf">
      {failed || tooBig ? (
        <p className="td-pdf-msg">{tooBig ? 'This PDF is too large to preview here. Download it below.' : 'This PDF could not be previewed. Download it below.'}</p>
      ) : (
        <div className="td-pdf-pages" role="group" aria-label={`Pages of ${file.filename}`}>
          {!doc && <><span className="sr" role="status">Loading PDF</span><Skel shape="square" w={PAGE_BLANK_W} h={PAGE_H} /></>}
          {doc && Array.from({ length: pages }, (_, i) => (
            <PdfPage key={i} doc={doc} page={i + 1} filename={file.filename} selected={selected === i + 1}
              onClick={onSelect ? () => onSelect(selected === i + 1 ? null : { attachmentId: file.id, page: i + 1 }) : undefined} />
          ))}
        </div>
      )}
      <div className="td-pdf-foot">
        <Icon d={I.file} size={14} sw={1.3} color="var(--text-4)" />
        <a {...link(file)} className="td-pdf-name">{file.filename}</a>
        {total !== null
          ? <span>{total} {total === 1 ? 'page' : 'pages'}{total > MAX_PAGES && doc ? ` (first ${MAX_PAGES} shown)` : ''}</span>
          : file.size !== null && <span>{fileSize(file.size)}</span>}
        <span className="spacer" />
        {selected && <span aria-live="polite">Page {selected} selected</span>}
        {/* An icon button's look on a link: a download is a link, so it can be saved or copied. */}
        <a className="icon-btn" href={downloadUrl(file)} rel="noopener noreferrer" aria-label={`Download ${file.filename}`} title="Download">
          <Icon d={I.download} size={14} sw={1.5} />
        </a>
      </div>
    </div>
  );
}

function PdfPage({ doc, page, filename, selected, onClick }: { doc: PdfDoc; page: number; filename: string; selected: boolean; onClick?: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: PAGE_BLANK_W, h: PAGE_H });
  const { ref: holder, near: visible } = useNearScreen<HTMLButtonElement>();
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let render: { cancel: () => void } | null = null;
    let proxy: PdfPageProxy | null = null;
    void (async () => {
      proxy = await doc.getPage(page);
      const base = proxy.getViewport({ scale: 1 });
      // Same height for every page; width follows the page's shape.
      const fit = Math.min(PAGE_H / base.height, PAGE_MAX_W / base.width);
      const scale = Math.min(3, fit * (window.devicePixelRatio || 1));
      const vp = proxy.getViewport({ scale });
      const c = canvas.current;
      if (!c || cancelled) return;
      setSize({ w: Math.round(base.width * fit), h: Math.round(base.height * fit) });
      c.width = Math.min(Math.round(vp.width), 1200);
      c.height = Math.min(Math.round(vp.height), 1800);
      const task = proxy.render({ canvasContext: c.getContext('2d'), viewport: vp, canvas: c });
      render = task;
      await task.promise;
    })().catch(() => {});
    return () => {
      cancelled = true;
      render?.cancel();
      proxy?.cleanup();
    };
  }, [doc, page, visible]);
  return (
    <button ref={holder} type="button" className="td-page" onClick={onClick} disabled={!onClick} aria-pressed={onClick ? selected : undefined}
      aria-label={`Page ${page} of ${filename}`} title={onClick ? (selected ? 'Selected for your comment. Click to unselect.' : 'Comment on this page') : undefined}>
      <canvas ref={canvas} style={{ width: size.w, height: size.h }} />
    </button>
  );
}
