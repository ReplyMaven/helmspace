#!/usr/bin/env node
/**
 * What `npx -y <your-helmspace>/runner.tgz` runs. It starts the runner version the server hands out now, whichever
 * copy npx happens to have.
 *
 * npx keeps the copy it installed for an address and runs that one again, however the file there has changed since.
 * So the command people copy stays the same for good, and this launcher looks up the server's current version
 * (runner.json) when it starts. If that is another version, it has npx fetch that one under its own address
 * (runner-<id>.tgz), then runs it in this process. A runner that is already running is never switched: a newer
 * version waits until the command is run again.
 *
 * Whichever copy npx keeps, this file is what runs first, so what it relies on must not change: runner.json's
 * { id }, runner-<id>.tgz, and `--where` (prints the package's folder).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(realpathSync(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);

if (args[0] === '--where') {
  console.log(here);
  process.exit(0);
}

const idOf = (dir) => {
  try {
    const id = JSON.parse(readFileSync(join(dir, 'build.json'), 'utf8')).id;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
};

const originOf = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
};

/**
 * The Helmspace that handed this package out: where npx says it got it from, unless --server says otherwise. The
 * runner checks the address itself (https, or http to this machine) before it sends anything there.
 */
function server() {
  const i = args.indexOf('--server');
  if (i >= 0) return originOf(args[i + 1]);
  try {
    // npx installs the package into a folder of its own, whose package.json names where it came from.
    const deps = JSON.parse(readFileSync(join(here, '..', '..', 'package.json'), 'utf8')).dependencies ?? {};
    return originOf(deps['helmspace-runner']);
  } catch {
    return null;
  }
}

/** The folder of the version the server hands out, fetched with npx; null to run the copy here. */
async function current(origin) {
  const own = idOf(here);
  let id;
  try {
    const res = await fetch(`${origin}/runner.json`, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    id = res.ok ? (await res.json()).id : null;
  } catch {
    id = null;
  }
  if (typeof id !== 'string' || !/^[0-9a-f]{10,64}$/.test(id)) return null;
  if (id === own) return null;
  // npm sets npm_execpath to its own script while it runs a package. Run that with this Node: no shell, on any OS.
  const npm = process.env.npm_execpath;
  if (!npm || !/^np[mx]-cli\.js$/.test(basename(npm))) return null;
  const url = `${origin}/runner-${id}.tgz`;
  const npmArgs = basename(npm) === 'npx-cli.js' ? ['--yes', url, '--where'] : ['exec', '--yes', '--', url, '--where'];
  const r = spawnSync(process.execPath, [npm, ...npmArgs], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
  const dir = (r.stdout ?? '').trim().split('\n').at(-1)?.trim() ?? '';
  if (r.status !== 0 || !isAbsolute(dir) || idOf(dir) !== id || !existsSync(join(dir, 'runner.mjs'))) {
    // npm's own first error line says what went wrong; the lines after it point at its log.
    const why = (r.stderr ?? '').split('\n').map((l) => l.replace(/^npm (error|ERR!)\s*/, '').trim()).find((l) => l && !/^(A complete log|code\b)/i.test(l));
    console.error(`Could not get runner ${id} from ${origin}${why || r.error ? ` (${why || r.error?.message})` : ''}. Starting the one already here.`);
    return null;
  }
  return dir;
}

const origin = server();
// For --help too: it describes the version that would run, not whichever copy npx kept.
const dir = (origin ? await current(origin) : null) ?? here;
const runner = join(dir, 'runner.mjs');
process.argv = [process.argv[0], runner, ...args, ...(origin && !args.includes('--server') ? ['--server', origin] : [])];
await import(pathToFileURL(runner).href);
