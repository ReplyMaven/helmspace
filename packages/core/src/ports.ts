import type { Db } from '@helmspace/db';

export interface BlobObject {
  body: ReadableStream;
  size: number;
  contentType?: string;
  range?: { offset: number; length: number };
}

export interface BlobStore {
  /** `length`: the exact byte length of a stream body that has none of its own (R2 needs it up front). */
  put(key: string, body: ReadableStream | ArrayBuffer | Uint8Array | string, opts: { contentType: string; length?: number }): Promise<{ size: number }>;
  get(key: string, range?: { offset: number; length?: number }): Promise<BlobObject | null>;
  head(key: string): Promise<{ size: number; contentType?: string } | null>;
  delete(keys: string[]): Promise<void>;
}

export interface MailMessage {
  to: string;
  /** Who it is from, shown as "Olivia via Helmspace". The address stays Helmspace's own. */
  fromName?: string;
  /**
   * The name before the @, for email that belongs to a workspace: its slug, so Acme's email comes from acme@ the
   * configured sender's domain. Without it (a sign-in code), the configured address as it is.
   */
  fromLocal?: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/** Only the cursor: every socket in the workspace gets it, including people who cannot see a private project's tasks. */
export interface RealtimeNudge {
  cursor: number;
}

export interface Realtime {
  publish(workspaceId: string, nudge: RealtimeNudge): Promise<void>;
  /** Closes open connections of a person (removed from the workspace) or of one session (signed out). */
  disconnect(workspaceId: string, match: { userId?: string; sessionHash?: string }): Promise<void>;
}

export interface Clock {
  now(): number;
}

export interface Ports {
  db: Db;
  blobs: BlobStore;
  /** Files that belong to a person rather than a task (profile photos), in their own bucket. */
  userBlobs: BlobStore;
  mailer: Mailer;
  realtime?: Realtime;
  clock?: Clock;
  /** Runs work after the response is sent (Workers: ctx.waitUntil). */
  defer?: (promise: Promise<unknown>) => void;
  /** Outbound fetch, used for attach_from_url. Injectable for tests. */
  fetch?: typeof fetch;
  config: CoreConfig;
}

export interface CoreConfig {
  /** Public base URL of the app, e.g. https://helmspace.example.com */
  publicUrl: string;
  /** Base URL that serves user files (separate origin in production). */
  filesUrl: string;
  /** Secret that signs links and codes (file and upload URLs, login codes, consent forms) and seals stored secrets. */
  signingSecret: string;
  /**
   * The signing secret being replaced, set only during a rotation. Everything is signed and sealed with
   * `signingSecret`; what was signed or sealed with this one still opens, and the `secrets` job re-seals what is stored.
   */
  previousSigningSecret?: string;
  /** Sender address for email. */
  mailFrom: string;
  /** One-time code that lets the first user create the workspace. */
  setupCode?: string;
  /** Max inline (base64) attachment size in bytes. */
  maxInlineBytes?: number;
  /** Max upload size via upload URL in bytes. */
  maxUploadBytes?: number;
  /** Per-agent write quota per minute. */
  agentWritesPerMinute?: number;
  /** Allows attach_from_url to fetch private addresses (tests only). */
  allowPrivateFetch?: boolean;
  /** Shows signed-out visitors the Helmspace landing page at `/` instead of sign-in. For helmspace.sh itself. */
  landingPage?: boolean;
}
