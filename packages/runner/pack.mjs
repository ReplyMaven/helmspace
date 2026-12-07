/**
 * Packs the runner into the tarball a Helmspace server hands out, so `npx <your-helmspace>/runner-<hash>.tgz` runs it
 * with nothing published anywhere. The same bytes come out for the same files (fixed times, sorted names), and the
 * name carries their hash: a server that is upgraded hands out a new name, and npx never runs a stale copy.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const FILES = ['package.json', 'runner.mjs', 'lib.mjs', 'README.md'];

function header(name, size, mode) {
  const b = Buffer.alloc(512);
  const put = (text, at, len) => b.write(text.padEnd(len, '\0').slice(0, len), at, len, 'latin1');
  const octal = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
  put(name, 0, 100);
  put(octal(mode, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(size, 12), 124, 12);
  put(octal(0, 12), 136, 12);
  put('        ', 148, 8);
  put('0', 156, 1);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  let sum = 0;
  for (const byte of b) sum += byte;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return b;
}

/** Returns { name, bytes }: the tarball and the file name to serve it under. */
export function pack() {
  const blocks = [];
  for (const file of FILES) {
    const data = readFileSync(join(here, file));
    blocks.push(header(`package/${file}`, data.length, file === 'runner.mjs' ? 0o755 : 0o644), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  const bytes = gzipSync(Buffer.concat(blocks), { level: 9 });
  // gzip's own header has a time and an OS byte; fix both so the bytes depend on the files alone.
  bytes.writeUInt32LE(0, 4);
  bytes[9] = 255;
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 10);
  return { name: `runner-${hash}.tgz`, bytes };
}

/** Writes the tarball into `dir`, removing older ones, and returns its file name. */
export function writeTo(dir) {
  const { name, bytes } = pack();
  mkdirSync(dir, { recursive: true });
  for (const old of readdirSync(dir)) if (/^runner-[0-9a-f]+\.tgz$/.test(old) && old !== name) rmSync(join(dir, old));
  writeFileSync(join(dir, name), bytes);
  return name;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(writeTo(process.argv[2] ?? join(here, 'dist')));
