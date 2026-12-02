/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach } from 'vitest';
import { sentMail, testing } from '../src';

// Every test starts from an empty, migrated database, the real clock, and no mail.
beforeEach(async () => {
  testing.now = null;
  testing.deferred.length = 0;
  sentMail.length = 0;
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

// Work a test left running must not land in the next test's database.
afterEach(async () => {
  while (testing.deferred.length) await Promise.allSettled(testing.deferred.splice(0));
});
