import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVENTS, TOOL_COUNT, TOOL_GROUPS } from '../src/pages/landing/tools';

const server = readFileSync(resolve(__dirname, '../../../packages/mcp/src/index.ts'), 'utf8');
const registered = [...server.matchAll(/\btool\('([a-z_]+)'/g)].map((m) => m[1]!);

describe('landing page MCP list', () => {
  it('lists every tool the MCP server registers, once', () => {
    const listed = TOOL_GROUPS.flatMap((g) => g.tools);
    expect(registered.length).toBeGreaterThan(20);
    expect([...listed].sort()).toEqual([...registered].sort());
    expect(new Set(listed).size).toBe(listed.length);
    expect(TOOL_COUNT).toBe(registered.length);
  });

  it('names only events the server offers', () => {
    for (const e of EVENTS) expect(server).toContain(e);
  });
});
