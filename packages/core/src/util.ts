const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

/** UUIDv7: time-ordered, so ids sort by creation time. */
export function uuid7(now = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const ts = BigInt(now);
  for (let i = 0; i < 6; i++) bytes[i] = Number((ts >> BigInt(8 * (5 - i))) & 0xffn);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const h = Array.from(bytes, (b) => HEX[b]).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return base64url(b);
}

export function randomDigits(n: number): string {
  const b = new Uint32Array(n);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => String(x % 10)).join('');
}

export function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/^data:[^;]+;base64,/, '').replace(/-/g, '+').replace(/_/g, '/').replace(/\s/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => HEX[b]).join('');
}

export async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return base64url(new Uint8Array(sig));
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Text for a one-line email header (a subject, a sender's name): control characters, line breaks among them, become spaces. */
export const headerText = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** Fractional index helpers for manual ordering. Keys are base-36 strings compared lexically. */
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
export function sortKeyBetween(a: string | null, b: string | null): string {
  const lo = a ?? '';
  const hi = b ?? '';
  let out = '';
  for (let i = 0; ; i++) {
    const l = i < lo.length ? DIGITS.indexOf(lo[i]!) : 0;
    const h = i < hi.length ? DIGITS.indexOf(hi[i]!) : DIGITS.length;
    if (h - l > 1) return out + DIGITS[Math.floor((l + h) / 2)];
    out += DIGITS[l];
  }
}

/** Sort key for "append at the end", derived from time so later tasks sort after earlier ones. */
export function sortKeyForTime(ms: number): string {
  return ms.toString(36).padStart(10, '0') + 'i';
}

async function aesKey(secret: string, purpose: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${purpose}\n${secret}`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** AES-GCM with a key derived from the secret for one purpose. Output: base64url(iv || ciphertext). */
export async function seal(secret: string, purpose: string, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret, purpose), new TextEncoder().encode(plaintext)));
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv);
  out.set(ct, 12);
  return base64url(out);
}

export async function unseal(secret: string, purpose: string, sealed: string): Promise<string | null> {
  try {
    const bytes = base64ToBytes(sealed);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await aesKey(secret, purpose), bytes.slice(12));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

/** Rate-limit bucket for an IP: IPv4 as is, IPv6 by its /64 (one subscriber usually owns a whole /64). */
export function ipBucket(ip: string | null | undefined): string {
  if (!ip) return 'unknown';
  // An IPv4 address seen through an IPv6 socket (::ffff:203.0.113.9) is that IPv4 address, not one shared /64.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (!ip.includes(':')) return ip;
  const [head = '', tail = ''] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  // The same mapped address written in hex (::ffff:7f00:1) is 127.0.0.1 too.
  if (groups.length === 8 && groups.slice(0, 5).every((g) => /^0{1,4}$/.test(g)) && /^0{0,3}ffff$/.test(groups[5]!)
    && groups.slice(6).every((g) => /^[0-9a-f]{1,4}$/.test(g))) {
    const [hi, lo] = [parseInt(groups[6]!, 16), parseInt(groups[7]!, 16)];
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** Splits a list for `IN (...)` queries: D1 allows at most 100 bound values per statement. */
export function chunks<T>(items: T[], size = 90): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Idempotency keys are per actor and per operation: reusing a key on another tool never replays the wrong result. */
export const opKey = (op: string, key: string | undefined) => (key ? `${op}:${key}` : undefined);
