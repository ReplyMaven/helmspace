import { HelmspaceError } from '@helmspace/core';

/** An empty body is an empty object; anything that is not a JSON object (arrays, null, malformed JSON) is a 400. */
export function parseJsonObject(text: string): Record<string, unknown> {
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HelmspaceError('invalid', 'Body must be JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HelmspaceError('invalid', 'Body must be a JSON object');
  return parsed as Record<string, unknown>;
}
