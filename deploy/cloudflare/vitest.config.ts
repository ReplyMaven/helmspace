import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, '../../packages/db/migrations/sqlite'));
  // The app's tokens, so a test can hold the emails' copied tokens to them.
  const appCss = await readFile(path.join(import.meta.dirname, '../../apps/web/src/styles/tokens.css'), 'utf8');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            APP_CSS: appCss,
            SIGNING_SECRET: 'test-signing-secret-0123456789abcdef',
            SETUP_CODE: 'test-setup-code-0001',
            ALLOW_PRIVATE_FETCH: 'true',
            PUBLIC_URL: 'https://helmspace.test',
            EMAIL_DRIVER: 'memory',
          },
        },
      }),
    ],
    test: { setupFiles: ['./test/setup.ts'] },
  };
});
