// Bundles the Node server into one file, dist/server.mjs. better-sqlite3 stays outside: it is a native module.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['better-sqlite3', 'bufferutil', 'utf-8-validate'],
  // Some bundled packages are CommonJS and call require(); give the ES module one.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  sourcemap: true,
  logLevel: 'info',
});
