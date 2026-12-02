import type { Realtime, RealtimeNudge } from '@helmspace/core';

/** The little a hub needs from a socket, so it works with any WebSocket library. */
export interface HubSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

interface Member { workspaceId: string; socket: HubSocket; userId: string; sessionHash: string; expiresAt: number }

/** Sockets one person may hold open at once, over every tab, device and workspace. */
export const MAX_SOCKETS_PER_USER = 20;
/** Close codes the web app acts on: the session ended (check who is signed in), or too many tabs (poll instead). */
const SESSION_ENDED = 4001;
const TOO_MANY = 4008;

/**
 * Live updates inside one server process: the Node counterpart of the Workers' Durable Object room. It holds each
 * workspace's open sockets and sends them the same small "something changed" nudges. One process only, which is what
 * a single SQLite server is.
 */
export class LiveHub implements Realtime {
  private readonly rooms = new Map<string, Set<Member>>();
  /** Each person's sockets, oldest first. */
  private readonly users = new Map<string, Set<Member>>();

  join(workspaceId: string, socket: HubSocket, who: { userId: string; sessionHash: string; expiresAt: number }) {
    const m: Member = { workspaceId, socket, ...who };
    const room = this.rooms.get(workspaceId) ?? new Set<Member>();
    room.add(m);
    this.rooms.set(workspaceId, room);
    const mine = this.users.get(who.userId) ?? new Set<Member>();
    mine.add(m);
    this.users.set(who.userId, mine);
    // Past the cap their oldest socket (most likely a forgotten tab) is closed, so one account cannot hold sockets
    // open without limit. 4008 tells the app to keep that tab current by polling, and to reconnect only when it is
    // looked at again, so tabs never take turns closing each other.
    for (const old of mine) {
      if (mine.size <= MAX_SOCKETS_PER_USER) break;
      this.close(old, 'too many connections', TOO_MANY);
    }
  }

  leave(workspaceId: string, socket: HubSocket) {
    const room = this.rooms.get(workspaceId);
    if (!room) return;
    for (const m of [...room]) if (m.socket === socket) this.drop(m);
  }

  async publish(workspaceId: string, nudge: RealtimeNudge) {
    const room = this.rooms.get(workspaceId);
    if (!room) return;
    const data = JSON.stringify(nudge);
    const now = Date.now();
    for (const m of [...room]) {
      if (m.expiresAt && m.expiresAt < now) {
        this.close(m, 'session expired');
        continue;
      }
      try {
        m.socket.send(data);
      } catch {
        this.drop(m);
      }
    }
  }

  async disconnect(workspaceId: string, match: { userId?: string; sessionHash?: string }) {
    const room = this.rooms.get(workspaceId);
    if (!room || (!match.userId && !match.sessionHash)) return;
    for (const m of [...room]) {
      if ((match.sessionHash && m.sessionHash === match.sessionHash) || (!match.sessionHash && match.userId && m.userId === match.userId)) {
        this.close(m, 'signed out');
      }
    }
  }

  /** Closes every socket (going away), for a clean shutdown: the app reconnects to whichever server comes next. */
  closeAll() {
    for (const [workspaceId, room] of this.rooms) {
      for (const m of [...room]) {
        try {
          m.socket.close(1001, 'server restarting');
        } catch {
          /* already closed */
        }
      }
      this.rooms.delete(workspaceId);
    }
    this.users.clear();
  }

  /** How many sockets are open, for tests and the health check. */
  get size() {
    let n = 0;
    for (const room of this.rooms.values()) n += room.size;
    return n;
  }

  private close(m: Member, reason: string, code = SESSION_ENDED) {
    try {
      m.socket.close(code, reason);
    } catch {
      /* already closed */
    }
    this.drop(m);
  }

  /** Forgets a socket in its room and in its person's list. */
  private drop(m: Member) {
    const room = this.rooms.get(m.workspaceId);
    room?.delete(m);
    if (room?.size === 0) this.rooms.delete(m.workspaceId);
    const mine = this.users.get(m.userId);
    mine?.delete(m);
    if (mine?.size === 0) this.users.delete(m.userId);
  }
}
