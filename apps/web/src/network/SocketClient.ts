/**
 * @fileoverview Socket.IO client managing room join/leave signaling and peer
 * roster snapshots synchronized into `useRoomStore`.
 * @module @collab/web/network/SocketClient
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.1 — 3D HRTF PannerNode spatial audio engine
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 */

import type {
  ChatMessage,
  RoomJoinEvent,
  RoomLeaveEvent,
  RoomMoveEvent,
  RoomSnapshotEvent,
} from '@collab/shared';
import { io, type Socket } from 'socket.io-client';
import { spatialAudioEngine } from '../engine/audio/SpatialAudioEngine';
import { useRoomStore } from '../store/useRoomStore';

/** Minimum interval between Socket.IO position updates for server-side chat scoping (unit: milliseconds). */
const POSITION_SYNC_INTERVAL_MS = 100;

/** Default backend server URL used when `VITE_SERVER_URL` is not configured. */
export const DEFAULT_SERVER_URL = 'http://localhost:3001';

/**
 * Resolves the configured server origin for REST and Socket.IO calls.
 */
export function getServerUrl(): string {
  const configured = import.meta.env.VITE_SERVER_URL as string | undefined;
  return configured && configured.trim().length > 0 ? configured.trim() : DEFAULT_SERVER_URL;
}

/**
 * Wraps a single `socket.io-client` connection for room presence signaling.
 */
export class SocketClient {
  private socket: Socket | null = null;
  private activeRoomId: string | null = null;
  private activeUserId: string | null = null;
  private moveSeq = 0;
  private lastMoveSentAt = 0;

  /**
   * Connects to the Socket.IO server and joins `roomId` with initial metadata.
   */
  connect(roomId: string, userId: string, displayName: string): void {
    this.disconnect();

    this.activeRoomId = roomId;
    this.activeUserId = userId;

    const socket = io(getServerUrl(), {
      transports: ['websocket', 'polling'],
      withCredentials: true,
      autoConnect: true,
    });

    socket.on('connect', () => {
      const { localPosition } = useRoomStore.getState();
      socket.emit('room:join', {
        roomId,
        userId,
        displayName,
        transform: { position: localPosition },
      });
    });

    socket.on('room:snapshot', (event: RoomSnapshotEvent) => {
      const store = useRoomStore.getState();
      for (const member of event.members) {
        if (member.userId !== userId) {
          const hadPacket = (store.remotePeers[member.userId]?.lastSeq ?? -1) >= 0;
          store.upsertRemotePeer({
            userId: member.userId,
            displayName: member.displayName,
            x: member.transform.position.x,
            y: member.transform.position.y,
          });
          if (!hadPacket) {
            spatialAudioEngine.setPeerPosition(
              member.userId,
              member.transform.position.x,
              member.transform.position.y,
            );
          }
        }
      }
    });

    socket.on('room:join', (event: RoomJoinEvent) => {
      if (event.member.userId !== userId) {
        const store = useRoomStore.getState();
        const hadPacket = (store.remotePeers[event.member.userId]?.lastSeq ?? -1) >= 0;
        store.upsertRemotePeer({
          userId: event.member.userId,
          displayName: event.member.displayName,
          x: event.member.transform.position.x,
          y: event.member.transform.position.y,
        });
        if (!hadPacket) {
          spatialAudioEngine.setPeerPosition(
            event.member.userId,
            event.member.transform.position.x,
            event.member.transform.position.y,
          );
        }
      }
    });

    socket.on('room:leave', (event: RoomLeaveEvent) => {
      useRoomStore.getState().removeRemotePeer(event.userId);
    });

    socket.on('chat:message', (message: ChatMessage) => {
      useRoomStore.getState().appendChatMessage(message);
    });

    this.socket = socket;
  }

  /**
   * Sends a throttled position update to the server so server-enforced
   * proximity and private-zone chat checks track accurate coordinates.
   */
  sendPositionUpdate(x: number, y: number, force = false): void {
    if (!this.socket || !this.socket.connected || !this.activeRoomId || !this.activeUserId) {
      return;
    }

    const now = Date.now();
    if (!force && now - this.lastMoveSentAt < POSITION_SYNC_INTERVAL_MS) {
      return;
    }
    this.lastMoveSentAt = now;
    this.moveSeq += 1;

    const event: RoomMoveEvent = {
      type: 'room:move',
      roomId: this.activeRoomId,
      userId: this.activeUserId,
      transform: { position: { x, y } },
      sequence: this.moveSeq,
      timestamp: now,
    };
    this.socket.emit('room:event', event);
  }

  /**
   * Sends a proximity chat message to the server where sanitization, rate
   * limiting, zone matching, and radius filtering are strictly enforced.
   */
  sendChatMessage(body: string): Promise<{ ok: boolean; error?: string }> {
    const socket = this.socket;
    if (!socket || !socket.connected) {
      return Promise.resolve({ ok: false, error: 'Connect to a room to send messages.' });
    }

    return new Promise((resolve) => {
      socket.emit('chat:send', { body }, (ack: { ok: boolean; error?: string } | undefined) => {
        resolve(ack ?? { ok: true });
      });
    });
  }

  /**
   * Emits `room:leave` (if joined) and tears down the Socket.IO connection.
   */
  disconnect(): void {
    if (!this.socket) {
      return;
    }

    if (this.activeRoomId && this.activeUserId && this.socket.connected) {
      this.socket.emit('room:leave', {
        roomId: this.activeRoomId,
        userId: this.activeUserId,
      });
    }

    this.socket.removeAllListeners();
    this.socket.disconnect();
    this.socket = null;
    this.activeRoomId = null;
    this.activeUserId = null;
    this.moveSeq = 0;
    this.lastMoveSentAt = 0;
  }
}

/** Shared singleton Socket.IO client instance for the active room session. */
export const socketClient = new SocketClient();
