import type { Core } from '../core';
import { HelmspaceError, invalid } from '../errors';

/** IPv4 ranges that are not the public internet (RFC 6890 special-purpose and private blocks). */
const PRIVATE_V4: [number, number][] = [
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8], [0xa9fe0000, 16], [0xac100000, 12], [0xc0000000, 24],
  [0xc0000200, 24], [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24], [0xcb007100, 24], [0xe0000000, 4], [0xf0000000, 4],
];

function v4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
  return parts.reduce((n, p) => n * 256 + Number(p), 0);
}

const privateV4 = (n: number) => PRIVATE_V4.some(([base, bits]) => (n >>> (32 - bits)) === (base >>> (32 - bits)));

/** Expands an IPv6 literal (no brackets) into 8 numbers, or null. */
function v6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase();
  let tail: number[] = [];
  const m = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (m) {
    const n = v4ToInt(m[2]!);
    if (n === null) return null;
    tail = [n >>> 16, n & 0xffff];
    text = m[1]!.endsWith('::') ? m[1]! : m[1]!.slice(0, -1);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parse = (h: string) => (h ? h.split(':').map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)) : []);
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  const fill = 8 - tail.length - head.length - rest.length;
  if (fill < 0 || (halves.length === 1 && fill !== 0)) return null;
  const groups = [...head, ...new Array<number>(halves.length === 2 ? fill : 0).fill(0), ...rest, ...tail];
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/**
 * True when a URL hostname (as normalised by the URL parser) is not a public internet address: loopback, private,
 * link-local, carrier-grade NAT, multicast, IPv6 forms that carry one of those IPv4 addresses, and local-only names.
 * Names are not resolved here; on Workers outbound fetches cannot reach private networks, and the Node adapter
 * must pin DNS to a checked address.
 */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.+$/, '');
  if (h.startsWith('[')) {
    const g = v6Groups(h.slice(1, -1));
    if (!g) return true;
    const embedded = (hi: number, lo: number) => privateV4(((hi << 16) >>> 0) + lo);
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return embedded(g[6]!, g[7]!); // ::ffff:a.b.c.d
    if (g.slice(0, 6).every((x) => x === 0)) return true; // ::, ::1 and the deprecated IPv4-compatible form
    if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return true; // ::ffff:0:a.b.c.d, IPv4-translated
    if (g[0] === 0x64 && g[1] === 0xff9b) return g.slice(2, 6).every((x) => x === 0) ? embedded(g[6]!, g[7]!) : true; // NAT64
    if (g[0] === 0x100 && g.slice(1, 4).every((x) => x === 0)) return true; // 100::/64 discard
    if (g[0] === 0x2002) return embedded(g[1]!, g[2]!); // 6to4
    // 2001::/23 is IANA's special-purpose block: Teredo, benchmarking, ORCHID and the like.
    if (g[0] === 0x2001 && g[1]! < 0x200) return true;
    if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10, the old site-local
    if ((g[0]! & 0xff00) === 0xff00) return true; // multicast
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
    return false;
  }
  // "a..b" or ".a" is not a name the parser would make from a real host; refuse it rather than guess.
  if (h.split('.').some((label) => label === '')) return true;
  const n = v4ToInt(h);
  if (n !== null) return privateV4(n);
  if (/^\d+$/.test(h) || /^0x/i.test(h)) return true; // numeric forms the parser did not normalise
  return h === 'localhost' || /\.(localhost|local|internal|intranet|lan|home\.arpa|corp)$/.test(h) || !h.includes('.');
}

/** A URL, or the 400 a bad one deserves (never a TypeError, which would surface as a 500). */
function parseUrl(text: string, base?: URL): URL {
  try {
    return new URL(text, base);
  } catch {
    throw invalid(base ? 'The server redirected to an address that is not a valid URL' : 'That is not a valid URL');
  }
}

/** Lets go of a response body we will not read, so its connection is freed now rather than at garbage collection. */
const discard = (res: Response) => res.body?.cancel().catch(() => {});

/** Fetches a public URL with redirect re-checks, one timeout for the whole fetch and a size cap. */
export async function guardedFetch(core: Core, url: string, maxBytes: number, opts: { redirects?: number } = {}): Promise<{ bytes: Uint8Array; contentType: string; finalUrl: URL }> {
  const f = core.ports.fetch ?? fetch;
  const maxRedirects = opts.redirects ?? 3;
  // One deadline across every hop and the body, so a chain of slow redirects cannot hold the request open per hop.
  const signal = AbortSignal.timeout(15_000);
  let current = parseUrl(url);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!['http:', 'https:'].includes(current.protocol)) throw invalid('Only http and https URLs are allowed');
    if (current.username || current.password) throw invalid('URLs with credentials are not allowed');
    if (!core.ports.config.allowPrivateFetch && isPrivateHost(current.hostname)) throw invalid('That address is not allowed');
    const res = await f(current.toString(), { redirect: 'manual', signal });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await discard(res);
      if (hop === maxRedirects) break;
      current = parseUrl(location, current);
      continue;
    }
    if (!res.ok || !res.body) {
      await discard(res);
      throw invalid(`Fetching the file failed with HTTP ${res.status}`);
    }
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > maxBytes) {
      await discard(res);
      throw new HelmspaceError('too_large', `File is larger than ${maxBytes} bytes`);
    }
    const reader = res.body.getReader();
    // Content-Length is only a claim: start at most 1 MiB from it and grow as bytes arrive, so a server cannot make
    // us set aside the whole limit up front for a body it never sends.
    let buf = new Uint8Array(declared > 0 ? Math.min(declared, 1024 * 1024) : 64 * 1024);
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HelmspaceError('too_large', `File is larger than ${maxBytes} bytes`);
      }
      if (total + value.byteLength > buf.byteLength) {
        const grown = new Uint8Array(Math.min(maxBytes, Math.max(buf.byteLength * 2, total + value.byteLength)));
        grown.set(buf.subarray(0, total));
        buf = grown;
      }
      buf.set(value, total);
      total += value.byteLength;
    }
    const bytes = buf.byteLength === total ? buf : buf.slice(0, total);
    return { bytes, contentType: (res.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim(), finalUrl: current };
  }
  throw invalid('Too many redirects');
}
