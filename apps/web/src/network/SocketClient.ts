/**
 * @fileoverview Socket.IO client managing room join/leave signaling, peer
 * snapshots, private-room ACL events (F1.2), multi-channel tagged chat &
 * history pagination (F1.3), seat state sync (F1.1), and reconnect resync.
 * @module @collab/web/network/SocketClient
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 3.2 — AudioContext autoplay recovery, ICE restarts, and ghost cleanup
 * @see F1.1–F1.3 — Multi-room seats, private-room ACLs, global/tagged chat
 */

import type {
  ChatChannel,
  ChatHistoryPage,
  ChatMessage,
  PrivateRoomActionAck,
  PrivateRoomState,
  RoomJoinEvent,
  RoomLeaveEvent,
  RoomMoveEvent,
  RoomSnapshotEvent,
} from '@collab/shared';
import { io, type Socket } from 'socket.io-client';
import { spatialAudioEngine } from '../engine/audio/SpatialAudioEngine';
import { useRoomStore } from '../store/useRoomStore';

/** Default backend server URL used when `VITE_SERVER_URL` is not configured. */
export const DEFAULT_SERVER_URL = 'http://localhost:3001';

/** Minimum interval between Socket.IO position updates for server-side scoping (unit: ms). */
const POSITION_SYNC_INTERVAL_MS = 100;

/**
 * Resolves the configured server origin for REST and Socket.IO calls.
 */
export function getServerUrl(): string {
  const configured = import.meta.env.VITE_SERVER_URL as string | undefined;
  return configured && configured.trim().length > 0 ? configured.trim() : DEFAULT_SERVER_URL;
}

/** Optional callback invoked when the server clamps/ejects an avatar outside a locked vault. */
let ejectionHandler: ((x: number, y: number, reason: string) => void) | null = null;

export function registerEjectionHandler(
  handler: ((x: number, y: number, reason: string) => void) | null,
): void {
  ejectionHandler = handler;
}

/** Plays a gentle non-intrusive chime when mentioned in chat (if enabled). */
function playMentionChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 660;
    gain.gain.value = 0.04;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.14);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
      void ctx.close().catch(() => undefined);
    };
  } catch {
    // Ignore autoplay errors on subtle notification chime.
  }
}

/**
 * Wraps a single `socket.io-client` connection for room presence, ACLs, and chat.
 */
export class SocketClient {
  private socket: Socket | null = null;
  private activeRoomId: string | null = null;
  private activeUserId: string | null = null;
  private moveSeq = 0;
  private lastMoveSentAt = 0;

  private readonly handlePageExit = (): void => {
    // Best-effort instant cleanup on tab close/navigation; authoritative eviction
    // lives on the server heartbeat reaper (`pingTimeout`).
    if (this.socket && this.socket.connected && this.activeRoomId && this.activeUserId) {
      this.socket.emit('room:leave', {
        roomId: this.activeRoomId,
        userId: this.activeUserId,
      });
    }
  };

  connect(roomId: string, userId: string, displayName: string): void {
    this.disconnect();

    this.activeRoomId = roomId;
    this.activeUserId = userId;

    const socket = io(getServerUrl(), {
      transports: ['websocket', 'polling'],
      withCredentials: true,
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
    });

    socket.on('connect', () => {
      const { localPosition } = useRoomStore.getState();
      socket.emit('room:join', {
        roomId,
        userId,
        displayName,
        transform: { position: localPosition },
      });
      // Fetch recent channel history on connect/reconnect for late joiners.
      for (const channel of ['global', 'announcements', 'proximity'] as const) {
        this.fetchChatHistory(channel);
      }
    });

    socket.on('room:snapshot', (event: RoomSnapshotEvent) => {
      const store = useRoomStore.getState();
      const removedIds = store.replaceRemotePeers(
        event.members
          .filter((member) => member.userId !== userId)
          .map((member) => ({
            userId: member.userId,
            displayName: member.displayName,
            x: member.transform.position.x,
            y: member.transform.position.y,
            seatId: member.seatId ?? null,
          })),
      );
      for (const removedId of removedIds) {
        spatialAudioEngine.removePeer(removedId);
      }

      const freshStore = useRoomStore.getState();
      for (const member of event.members) {
        if (member.userId !== userId) {
          const hadPacket = (freshStore.remotePeers[member.userId]?.lastSeq ?? -1) >= 0;
          if (!hadPacket) {
            spatialAudioEngine.setPeerPosition(
              member.userId,
              member.transform.position.x,
              member.transform.position.y,
            );
            freshStore.setPeerZone(
              member.userId,
              spatialAudioEngine.getPeerZone(member.userId),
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
          seatId: event.member.seatId ?? null,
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

    socket.on('room:seat', (payload: { userId: string; seatId: string | null }) => {
      useRoomStore.getState().setPeerSeat(payload.userId, payload.seatId);
    });

    socket.on('room:leave', (event: RoomLeaveEvent) => {
      spatialAudioEngine.removePeer(event.userId);
      useRoomStore.getState().removeRemotePeer(event.userId);
    });

    // F1.2 Private room events
    socket.on('private:state', (state: PrivateRoomState) => {
      useRoomStore.getState().setPrivateRoomState(state);
    });

    socket.on(
      'private:ejected',
      (payload: { zoneId: string; position: { x: number; y: number }; reason: string }) => {
        useRoomStore.getState().setPrivateRoomNotice(payload.reason);
        ejectionHandler?.(payload.position.x, payload.position.y, payload.reason);
      },
    );

    socket.on('private:invited', (payload: { zoneId: string; invitedBy: string }) => {
      useRoomStore
        .getState()
        .setPrivateRoomNotice(`${payload.invitedBy} invited you to ${payload.zoneId}.`);
    });

    // F1.3 Multi-channel chat events
    socket.on('chat:message', (message: ChatMessage) => {
      const store = useRoomStore.getState();
      const lowerId = store.identity.toLowerCase();
      const lowerName = store.displayName.toLowerCase();
      const isMention =
        message.senderId !== store.identity &&
        (message.mentionAll === true ||
          message.mentions.some(
            (m) => m.toLowerCase() === lowerId || m.toLowerCase() === lowerName,
          ));
      store.appendChatMessage(message);
      if (isMention && store.mentionChimeEnabled) {
        playMentionChime();
      }
    });

    socket.on('chat:pinned', (payload: { messageId: string; pinned: boolean }) => {
      useRoomStore.getState().setMessagePinned(payload.messageId, payload.pinned);
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.handlePageExit);
      window.addEventListener('beforeunload', this.handlePageExit);
    }

    this.socket = socket;
  }

  requestResync(): void {
    const { localPosition } = useRoomStore.getState();
    this.sendPositionUpdate(localPosition.x, localPosition.y, true);
    if (this.socket && this.socket.connected) {
      this.socket.emit('room:sync');
      this.socket.emit('private:sync');
    }
  }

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

  sendSeatState(seatId: string | null): void {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit('room:seat', { seatId });
  }

  sendChatMessage(
    body: string,
    opts?: {
      channel?: ChatChannel;
      tags?: readonly string[];
      replyToId?: string;
      allowMentionAll?: boolean;
    },
  ): Promise<{ ok: boolean; error?: string }> {
    const socket = this.socket;
    if (!socket || !socket.connected) {
      return Promise.resolve({ ok: false, error: 'Connect to a room to send messages.' });
    }

    return new Promise((resolve) => {
      socket.emit(
        'chat:send',
        {
          body,
          ...(opts?.channel ? { channel: opts.channel } : {}),
          ...(opts?.tags ? { tags: [...opts.tags] } : {}),
          ...(opts?.replyToId ? { replyToId: opts.replyToId } : {}),
          ...(opts?.allowMentionAll !== undefined
            ? { allowMentionAll: opts.allowMentionAll }
            : {}),
        },
        (ack: { ok: boolean; error?: string } | undefined) => {
          resolve(ack ?? { ok: true });
        },
      );
    });
  }

  fetchChatHistory(channel: ChatChannel, before?: string, limit = 50): void {
    const socket = this.socket;
    if (!socket || !socket.connected) return;
    socket.emit('chat:history', { channel, ...(before ? { before } : {}), limit }, (page: ChatHistoryPage) => {
      if (page && Array.isArray(page.messages) && page.messages.length > 0) {
        useRoomStore.getState().mergeChatHistory(page.messages);
      }
    });
  }

  togglePinMessage(
    channel: ChatChannel,
    messageId: string,
    pinned: boolean,
  ): Promise<{ ok: boolean; error?: string }> {
    const socket = this.socket;
    if (!socket || !socket.connected) {
      return Promise.resolve({ ok: false, error: 'Not connected.' });
    }
    return new Promise((resolve) => {
      socket.emit('chat:pin', { channel, messageId, pinned }, (ack: { ok: boolean; error?: string } | undefined) => {
        resolve(ack ?? { ok: true });
      });
    });
  }

  private emitPrivateAction(event: string, payload: Record<string, unknown>): Promise<PrivateRoomActionAck> {
    const socket = this.socket;
    if (!socket || !socket.connected) {
      return Promise.resolve({ ok: false, error: 'Connect to a room first.' });
    }
    return new Promise((resolve) => {
      socket.emit(event, payload, (ack: PrivateRoomActionAck | undefined) => {
        resolve(ack ?? { ok: true });
      });
    });
  }

  claimPrivateRoom(zoneId: string): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:claim', { zoneId });
  }

  unlockPrivateRoom(zoneId: string): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:unlock', { zoneId });
  }

  inviteToPrivateRoom(zoneId: string, targetUserId: string): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:invite', { zoneId, targetUserId });
  }

  knockPrivateRoom(zoneId: string): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:knock', { zoneId });
  }

  respondToKnock(
    zoneId: string,
    requesterId: string,
    approve: boolean,
  ): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:knock_respond', { zoneId, requesterId, approve });
  }

  kickFromPrivateRoom(zoneId: string, targetUserId: string): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:kick', { zoneId, targetUserId });
  }

  transferPrivateRoomOwnership(zoneId: string, newOwnerId: string): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:transfer', { zoneId, newOwnerId });
  }

  disconnect(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.handlePageExit);
      window.removeEventListener('beforeunload', this.handlePageExit);
    }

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

export const socketClient = new SocketClient();
