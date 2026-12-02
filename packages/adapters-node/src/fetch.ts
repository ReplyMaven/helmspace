import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { Agent, fetch as undiciFetch } from 'undici';
import { isPrivateHost } from '@helmspace/core';

type Lookup = (hostname: string, options: { all: true }, callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;

/**
 * Outbound fetch for files from a URL, webhooks and wake-up calls. Core already refuses private addresses written in
 * a URL; this closes the other door, a public-looking name whose DNS points inside (127.0.0.1.nip.io, a record set to
 * 169.254.169.254, a name that changes its answer between check and use). The name is resolved here, every address
 * it resolves to is checked, and the connection goes to the checked address itself.
 */
export function publicOnlyFetch(opts: { lookup?: Lookup } = {}): typeof fetch {
  const resolve = opts.lookup ?? (dnsLookup as unknown as Lookup);
  const agent = new Agent({
    connect: {
      lookup(hostname, options, callback) {
        resolve(hostname, { all: true }, (err, addresses) => {
          if (err) return callback(err, [] as never);
          const usable = addresses.filter((a) => !options.family || a.family === options.family);
          const blocked = addresses.find((a) => isPrivateHost(a.family === 6 ? `[${a.address}]` : a.address));
          if (blocked || usable.length === 0) {
            const e = Object.assign(new Error(`${hostname} resolves to an address that is not allowed`), { code: 'ENOTALLOWED' });
            return callback(e, [] as never);
          }
          if (options.all) return callback(null, usable as never);
          callback(null, usable[0]!.address, usable[0]!.family);
        });
      },
    },
  });
  return ((input: RequestInfo | URL, init?: RequestInit) =>
    undiciFetch(input as never, { ...(init as object), dispatcher: agent } as never)) as unknown as typeof fetch;
}
