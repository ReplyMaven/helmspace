export type ErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'conflict'
  | 'rate_limited'
  | 'too_large'
  | 'review_required';

const STATUS: Record<ErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  invalid: 400,
  conflict: 409,
  rate_limited: 429,
  too_large: 413,
  review_required: 409,
};

export class HelmspaceError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HelmspaceError';
  }

  get status(): number {
    return STATUS[this.code];
  }
}

export const notFound = (what: string) => new HelmspaceError('not_found', `${what} not found`);
export const forbidden = (why: string) => new HelmspaceError('forbidden', why);
export const invalid = (why: string, details?: Record<string, unknown>) => new HelmspaceError('invalid', why, details);
export const conflict = (why: string) => new HelmspaceError('conflict', why);

/**
 * A step that is for a person, which an agent's own person can take through it: `question` is what they confirm. The
 * MCP server asks them in their chat app when it can, and otherwise gives the agent `url` to hand them.
 */
export const needsPerson = (question: string, url: string) =>
  new HelmspaceError('review_required', `${question} This is for your person to confirm: ask them, or give them this link: ${url}`, { confirm: question, url });

/** A step for another person, who takes it at `url` (or through their own agent). */
export const forOtherPerson = (why: string, url: string) => new HelmspaceError('forbidden', `${why} They can do it here: ${url}`, { url });

/** A refusal from `promise` (not found, not a member, ...) becomes `what` not found; database failures pass through. */
export async function asNotFound<T>(promise: Promise<T>, what: string): Promise<T> {
  try {
    return await promise;
  } catch (e) {
    if (e instanceof HelmspaceError) throw notFound(what);
    throw e;
  }
}
