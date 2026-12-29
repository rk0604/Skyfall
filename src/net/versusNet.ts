import Peer, { type DataConnection } from 'peerjs';
import { deserializeCommand, serializeCommand, type VersusCommand } from '../sim/versus/commands';
import {
  buildFogFilteredDelta,
  buildFogFilteredSnapshot,
  createPrevSentState,
  type VersusSyncPacket,
} from '../sim/versus/versusSync';
import type { VersusWorld } from '../sim/versus/versusWorld';

export type NetRole = 'host' | 'guest';
export type NetStatus =
  | 'offline'
  | 'hosting'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

interface WireEnvelope {
  t: 'cmd' | 'sync' | 'ping' | 'pong';
  payload?: string | VersusSyncPacket;
}

const HEARTBEAT_INTERVAL_MS = 2000;
const HEARTBEAT_TIMEOUT_MS = 6500;
const SYNC_HZ = 10;

export interface HostCallbacks {
  getWorld: () => VersusWorld | null;
  onStatus: (status: NetStatus, info?: string) => void;
  onGuestCommand: (cmd: VersusCommand) => void;
}

export interface GuestCallbacks {
  onStatus: (status: NetStatus, info?: string) => void;
  onSyncPacket: (packet: VersusSyncPacket) => void;
}

export interface VersusNetSession {
  readonly role: NetRole;
  readonly roomId: string;
  readonly inviteUrl: string;
  sendCommand(cmd: VersusCommand): void;
  sendSnapshotNow(): void;
  stepHostSync(dt: number): void;
  dispose(): void;
}

function makeRoomId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `skyfall-${rand}`;
}

export function buildInviteUrl(roomId: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set('versus', roomId);
  return url.toString();
}

/** Host a 1v1 Versus match via PeerJS WebRTC DataChannel. */
export function hostVersusRoom(cb: HostCallbacks): VersusNetSession {
  const roomId = makeRoomId();
  const inviteUrl = buildInviteUrl(roomId);
  const peer = new Peer(roomId);
  const prevSent = createPrevSentState();
  let conn: DataConnection | null = null;
  let syncSeq = 0;
  let syncAccum = 0;
  let lastSeenMs = 0;
  let disposed = false;

  cb.onStatus('hosting', inviteUrl);

  const sendPacket = (packet: VersusSyncPacket) => {
    if (conn && conn.open) {
      conn.send({ t: 'sync', payload: packet } satisfies WireEnvelope);
    }
  };

  const sendSnapshotNow = () => {
    const w = cb.getWorld();
    if (!w || !conn || !conn.open) return;
    syncSeq++;
    sendPacket(buildFogFilteredSnapshot(w, 'north', syncSeq, prevSent));
  };

  peer.on('open', () => {
    if (!disposed) cb.onStatus('hosting', inviteUrl);
  });

  peer.on('connection', (incoming) => {
    if (disposed) {
      incoming.close();
      return;
    }
    if (conn && conn.open) {
      conn.close();
    }
    conn = incoming;
    lastSeenMs = Date.now();
    cb.onStatus('connecting', 'Guest joining...');

    incoming.on('open', () => {
      if (disposed) return;
      lastSeenMs = Date.now();
      cb.onStatus('connected', 'Guest connected (1v1 Live)');
      sendSnapshotNow();
    });

    incoming.on('data', (raw) => {
      if (disposed) return;
      lastSeenMs = Date.now();
      const msg = raw as WireEnvelope;
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'ping') {
        incoming.send({ t: 'pong' } satisfies WireEnvelope);
      } else if (msg.t === 'cmd' && typeof msg.payload === 'string') {
        const cmd = deserializeCommand(msg.payload);
        // Host strictly enforces guest owns only 'north'!
        if (cmd && cmd.side === 'north') {
          cb.onGuestCommand(cmd);
        }
      }
    });

    incoming.on('close', () => {
      if (disposed) return;
      cb.onStatus('reconnecting', 'Guest disconnected — waiting to rejoin...');
    });
  });

  peer.on('error', (err) => {
    if (!disposed) cb.onStatus('disconnected', String(err.message || err.type));
  });

  const hbTimer = window.setInterval(() => {
    if (disposed || !conn || !conn.open) return;
    if (Date.now() - lastSeenMs > HEARTBEAT_TIMEOUT_MS) {
      cb.onStatus('reconnecting', 'Connection lost — waiting for guest rejoin...');
      conn.close();
      conn = null;
      return;
    }
    conn.send({ t: 'ping' } satisfies WireEnvelope);
  }, HEARTBEAT_INTERVAL_MS);

  return {
    role: 'host',
    roomId,
    inviteUrl,
    sendCommand() {
      // Host applies its own commands directly to VersusWorld
    },
    sendSnapshotNow,
    stepHostSync(dt: number) {
      if (disposed || !conn || !conn.open) return;
      const w = cb.getWorld();
      if (!w) return;
      syncAccum += dt;
      const interval = 1 / SYNC_HZ;
      if (syncAccum >= interval) {
        syncAccum -= interval;
        syncSeq++;
        sendPacket(buildFogFilteredDelta(w, 'north', prevSent, syncSeq));
      }
    },
    dispose() {
      disposed = true;
      window.clearInterval(hbTimer);
      conn?.close();
      peer.destroy();
    },
  };
}

/** Join a hosted 1v1 Versus room as Guest ('north') with auto-reconnect & full resync. */
export function joinVersusRoom(roomId: string, cb: GuestCallbacks): VersusNetSession {
  const peer = new Peer();
  const inviteUrl = buildInviteUrl(roomId);
  let conn: DataConnection | null = null;
  let lastSeenMs = 0;
  let disposed = false;
  let reconnectTimer = 0;

  cb.onStatus('connecting', `Joining ${roomId}...`);

  const connect = () => {
    if (disposed || !peer.open) return;
    const c = peer.connect(roomId, { reliable: true });
    conn = c;
    lastSeenMs = Date.now();

    c.on('open', () => {
      if (disposed) return;
      lastSeenMs = Date.now();
      cb.onStatus('connected', 'Connected to Host (You are NORTH)');
    });

    c.on('data', (raw) => {
      if (disposed) return;
      lastSeenMs = Date.now();
      const msg = raw as WireEnvelope;
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'ping') {
        c.send({ t: 'pong' } satisfies WireEnvelope);
      } else if (msg.t === 'sync' && msg.payload && typeof msg.payload === 'object') {
        cb.onSyncPacket(msg.payload as VersusSyncPacket);
      }
    });

    c.on('close', () => {
      if (disposed) return;
      cb.onStatus('reconnecting', 'Disconnected — rejoining host...');
      window.clearTimeout(reconnectTimer);
      reconnectTimer = window.setTimeout(connect, 2200);
    });
  };

  peer.on('open', connect);
  peer.on('error', (err) => {
    if (!disposed) cb.onStatus('reconnecting', `Retrying (${err.type})...`);
    window.clearTimeout(reconnectTimer);
    reconnectTimer = window.setTimeout(connect, 2500);
  });

  const hbTimer = window.setInterval(() => {
    if (disposed || !conn || !conn.open) return;
    if (Date.now() - lastSeenMs > HEARTBEAT_TIMEOUT_MS) {
      cb.onStatus('reconnecting', 'Host timeout — rejoining...');
      conn.close();
      return;
    }
    conn.send({ t: 'ping' } satisfies WireEnvelope);
  }, HEARTBEAT_INTERVAL_MS);

  return {
    role: 'guest',
    roomId,
    inviteUrl,
    sendCommand(cmd: VersusCommand) {
      if (conn && conn.open) {
        conn.send({ t: 'cmd', payload: serializeCommand(cmd) } satisfies WireEnvelope);
      }
    },
    sendSnapshotNow() {
      // Guest never sends snapshots
    },
    stepHostSync() {
      // Guest never runs authoritative sim sync
    },
    dispose() {
      disposed = true;
      window.clearInterval(hbTimer);
      window.clearTimeout(reconnectTimer);
      conn?.close();
      peer.destroy();
    },
  };
}
