/**
 * `pnpm run deploy [wrangler options]`: builds the web app, applies the database migrations this version needs, then
 * deploys the Worker. Options such as `-c wrangler.production.jsonc` go to both wrangler commands.
 *
 * Migrations go first, while the previous Worker still serves, so each one must keep that Worker working: add tables
 * and columns, and drop them only in a later version.
 */
import { spawnSync } from 'node:child_process';

const options = process.argv.slice(2);

function run(command, args) {
  const r = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

run('pnpm', ['--filter', '@helmspace/web', 'build']);
run('wrangler', ['d1', 'migrations', 'apply', 'DB', '--remote', ...options]);
run('wrangler', ['deploy', ...options]);
