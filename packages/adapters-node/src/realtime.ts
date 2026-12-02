import type { Realtime, RealtimeNudge } from '@helmspace/core';

/** The little a hub needs from a socket, so it works with any WebSocket library. */
export interface HubSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

interface Member { socket: HubSocket; userId: string; sessionHash: string; expiresAt: number }

/**
 * Live updates inside one server process: the Node counterpart of the Workers' Durable Object room. It holds each
 * workspace's open sockets and sends them the same small "something changed" nudges. One process only, which is what
 * a single SQLite server is.
 */
export class LiveHub implements Realtime {
  private readonly rooms = new Map<string, Set<Member>>();

  join(workspaceId: string, socket: HubSocket, who: { userId: string; sessionHash: string; expiresAt: number }) {
    const room = this.rooms.get(workspaceId) ?? new Set<Member>();
    room.add({ socket, ...who });
    this.rooms.set(workspaceId, room);
  }

  leave(workspaceId: string, socket: HubSocket) {
    const room = this.rooms.get(workspaceId);
    if (!room) return;
    for (const m of room) if (m.socket === socket) room.delete(m);
    if (room.size === 0) this.rooms.delete(workspaceId);
  }

  async publish(workspaceId: string, nudge: RealtimeNudge) {
    const room = this.rooms.get(workspaceId);
    if (!room) return;
    const data = JSON.stringify(nudge);
    const now = Date.now();
    for (const m of [...room]) {
      if (m.expiresAt && m.expiresAt < now) {
        this.close(workspaceId, m, 'session expired');
        continue;
      }
      try {
        m.socket.send(data);
      } catch {
        room.delete(m);
      }
    }
  }

  async disconnect(workspaceId: string, match: { userId?: string; sessionHash?: string }) {
    const room = this.rooms.get(workspaceId);
    if (!room || (!match.userId && !match.sessionHash)) return;
    for (const m of [...room]) {
      if ((match.sessionHash && m.sessionHash === match.sessionHash) || (!match.sessionHash && match.userId && m.userId === match.userId)) {
        this.close(workspaceId, m, 'signed out');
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
  }

  /** How many sockets are open, for tests and the health check. */
  get size() {
    let n = 0;
    for (const room of this.rooms.values()) n += room.size;
    return n;
  }

  private close(workspaceId: string, m: Member, reason: string) {
    try {
      m.socket.close(4001, reason);
    } catch {
      /* already closed */
    }
    this.rooms.get(workspaceId)?.delete(m);
  }
}
