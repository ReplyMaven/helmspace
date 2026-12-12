/**
 * Packs the runner into the tarballs a Helmspace server hands out, so `npx <your-helmspace>/runner.tgz` runs it with
 * nothing published anywhere. Three files go in the web app's public folder:
 *
 *   runner.tgz           What people run. The address never changes, so a command copied once works for good.
 *   runner-<id>.tgz      The same bytes under a name that changes with every version. npx keeps whatever it installed
 *                        for an address and runs that copy again, so the launcher in runner.tgz fetches this one to
 *                        run the server's current version.
 *   runner.json          { id, tarball }: which version this server hands out.
 *
 * The id is a hash of the files and goes inside the package too (build.json), so a runner knows its own version. The
 * same files give the same bytes (fixed times, a fixed order).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const FILES = ['package.json', 'launcher.mjs', 'runner.mjs', 'lib.mjs', 'ask.mjs', 'README.md'];
/** The package's command (bin): npx runs it, so it must be executable. */
const EXECUTABLE = 'launcher.mjs';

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

/** The version: a hash of each file's name and bytes, in a fixed order. */
export function versionOf(files) {
  const h = createHash('sha256');
  for (const [name, data] of files) h.update(`${name}\0${data.length}\0`).update(data);
  return h.digest('hex').slice(0, 10);
}

/** Returns { id, name, bytes }: the version, the versioned file name, and the tarball. */
export function pack() {
  const files = FILES.map((file) => [file, readFileSync(join(here, file))]);
  const id = versionOf(files);
  files.push(['build.json', Buffer.from(`${JSON.stringify({ id })}\n`)]);
  const blocks = [];
  for (const [file, data] of files) {
    blocks.push(header(`package/${file}`, data.length, file === EXECUTABLE ? 0o755 : 0o644), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  const bytes = gzipSync(Buffer.concat(blocks), { level: 9 });
  // gzip's own header has a time and an OS byte; fix both so the bytes depend on the files alone.
  bytes.writeUInt32LE(0, 4);
  bytes[9] = 255;
  return { id, name: `runner-${id}.tgz`, bytes };
}

/** Writes runner.tgz, runner-<id>.tgz and runner.json into `dir`, removing older versions, and returns the id. */
export function writeTo(dir) {
  const { id, name, bytes } = pack();
  mkdirSync(dir, { recursive: true });
  for (const old of readdirSync(dir)) if (/^runner-[0-9a-f]+\.tgz$/.test(old) && old !== name) rmSync(join(dir, old));
  writeFileSync(join(dir, name), bytes);
  writeFileSync(join(dir, 'runner.tgz'), bytes);
  writeFileSync(join(dir, 'runner.json'), `${JSON.stringify({ id, tarball: name })}\n`);
  return id;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(writeTo(process.argv[2] ?? join(here, 'dist')));
