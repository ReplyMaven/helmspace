// The web app imports this file: it must not import anything with runtime code (zod, kysely).

/**
 * How a file is shown. The server picks its headers by this and the web viewer picks its renderer, so the two always
 * agree: the viewer frames a file as HTML only when the server serves it as sandboxed HTML.
 */
export type FileKind = 'markdown' | 'csv' | 'tsv' | 'json' | 'text' | 'html' | 'pdf' | 'image' | 'video' | 'audio' | 'download';

/** Served inline as plain text, whatever type they were uploaded as. */
export const TEXT_KINDS: ReadonlySet<FileKind> = new Set(['markdown', 'csv', 'tsv', 'json', 'text']);

const BY_EXT: Record<string, FileKind> = { md: 'markdown', markdown: 'markdown', csv: 'csv', tsv: 'tsv', json: 'json', geojson: 'json' };
const CODE_EXT = /^(txt|text|log|ya?ml|toml|ini|cfg|conf|xml|sql|sh|bash|zsh|py|js|mjs|cjs|ts|tsx|jsx|css|scss|go|rs|rb|java|kt|swift|c|h|cc|cpp|hpp|cs|php|lua|r|diff|patch|jsonl|ndjson|srt|vtt)$/;
const TEXTY = /^(text\/[\w.+-]+|application\/(xml|x-yaml|yaml|toml|javascript|x-javascript|typescript|x-sh|sql|x-ndjson|jsonl))$/;
/** Uploads that say nothing about their type: the extension decides. */
const GENERIC = /^(|application\/octet-stream|binary\/octet-stream|application\/unknown)$/;

/** "Text/HTML; charset=utf-8" → "text/html". */
export const mimeOf = (contentType: string) => (contentType.split(';')[0] ?? '').trim().toLowerCase();

export function fileKind(contentType: string, filename: string): FileKind {
  const t = mimeOf(contentType);
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? '';
  if (/^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/.test(t)) return 'image';
  if (/^video\/[\w.+-]+$/.test(t)) return 'video';
  if (/^audio\/[\w.+-]+$/.test(t)) return 'audio';
  if (t === 'application/pdf') return 'pdf';
  if (t === 'text/html' || t === 'application/xhtml+xml') return 'html';
  if (t === 'text/markdown' || t === 'text/x-markdown') return 'markdown';
  if (t === 'text/csv') return 'csv';
  if (t === 'text/tab-separated-values') return 'tsv';
  if (t === 'application/json' || /^application\/[\w.-]+\+json$/.test(t)) return 'json';
  const texty = TEXTY.test(t);
  if (!texty && !GENERIC.test(t)) return 'download';
  const byExt = BY_EXT[ext];
  if (byExt) return byExt;
  if (texty || CODE_EXT.test(ext)) return 'text';
  // Only a file that did not say what it is becomes HTML by its name; one that said text/plain stays text.
  return ext === 'html' || ext === 'htm' ? 'html' : 'download';
}
