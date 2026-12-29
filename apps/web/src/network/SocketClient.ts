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
  ActivityStatus,
  AuditLogEntry,
  ChatChannel,
  ChatHistoryPage,
  ChatMessage,
  DynamicPrivateRoom,
  Permission,
  PosterCategory,
  PosterItem,
  PrivateRoomActionAck,
  PrivateRoomState,
  ReportCategory,
  ReportEntry,
  ReportStatus,
  ReportTargetType,
  RoleDefinition,
  RoomAccessSnapshot,
  RoomJoinEvent,
  RoomLeaveEvent,
  RoomMoveEvent,
  RoomSnapshotEvent,
  StageModState,
} from '@collab/shared';
import { io, type Socket } from 'socket.io-client';
import { spatialAudioEngine } from '../engine/audio/SpatialAudioEngine';
import { getSupabaseAccessToken } from '../lib/supabaseClient';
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
      auth: (cb) => {
        // WHY (DB1.5): Dynamically attach the freshest Supabase JWT on initial
        // connect and every silent Socket.IO reconnection.
        void getSupabaseAccessToken()
          .then((token) => cb(token ? { accessToken: token } : {}))
          .catch(() => cb({}));
      },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
    });

    socket.on('connect', () => {
      const { localPosition, localActivityStatus } = useRoomStore.getState();
      useRoomStore.getState().setLocalJoinedAt(Date.now());
      const storedCreatorToken =
        typeof sessionStorage !== 'undefined'
          ? sessionStorage.getItem(`collab:creator:${roomId}`) ?? undefined
          : undefined;
      socket.emit(
        'room:join',
        {
          roomId,
          userId,
          displayName,
          ...(storedCreatorToken ? { creatorToken: storedCreatorToken } : {}),
          transform: { position: localPosition },
        },
        (ack?: { ok: boolean; error?: string; creatorToken?: string }) => {
          if (ack && !ack.ok) {
            useRoomStore.getState().setConnectionStatus('idle', ack.error ?? 'Unable to join room.');
            this.disconnect();
            return;
          }
          if (ack?.creatorToken) {
            useRoomStore.getState().setCreatorToken(ack.creatorToken);
            if (typeof sessionStorage !== 'undefined') {
              sessionStorage.setItem(`collab:creator:${roomId}`, ack.creatorToken);
            }
          }
          if (localActivityStatus !== 'working') {
            socket.emit('room:activity', { status: localActivityStatus });
          }
        },
      );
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
            joinedAt: member.joinedAt,
            ...(member.activityStatus ? { activityStatus: member.activityStatus } : {}),
            ...(member.lastActiveAt !== undefined ? { lastActiveAt: member.lastActiveAt } : {}),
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
          joinedAt: event.member.joinedAt,
          ...(event.member.activityStatus ? { activityStatus: event.member.activityStatus } : {}),
          ...(event.member.lastActiveAt !== undefined ? { lastActiveAt: event.member.lastActiveAt } : {}),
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

    socket.on(
      'room:activity',
      (payload: { userId: string; activityStatus: ActivityStatus; lastActiveAt: number }) => {
        useRoomStore
          .getState()
          .setPeerActivity(payload.userId, payload.activityStatus, payload.lastActiveAt);
      },
    );

    socket.on('room:leave', (event: RoomLeaveEvent) => {
      spatialAudioEngine.removePeer(event.userId);
      useRoomStore.getState().removeRemotePeer(event.userId);
    });

    // F1.2 / P1.2 / P1.3 Private pod events & anti-peek ghost purge
    socket.on('private:state', (state: PrivateRoomState) => {
      const store = useRoomStore.getState();
      store.setPrivateRoomState(state);
      const isAuthorized = state.canEnter ?? (!state.isLocked || state.ownerId === store.identity);
      if (state.isLocked && !isAuthorized && store.localZoneName !== state.zoneId) {
        // Purge any cached peer sprites/coordinates previously seen inside this pod.
        for (const [peerId, peerZone] of Object.entries(store.peerZones)) {
          if (peerZone === state.zoneId) {
            spatialAudioEngine.removePeer(peerId);
          }
        }
        store.purgePeersInZone(state.zoneId);
      }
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

    socket.on('chat:deleted', (payload: { messageId: string }) => {
      useRoomStore.getState().markChatMessageDeleted(payload.messageId);
    });

    // R1.1 RBAC & audit events
    socket.on('access:snapshot', (snapshot: RoomAccessSnapshot) => {
      useRoomStore.getState().setAccessSnapshot(snapshot);
    });

    socket.on('access:creator_token', (payload: { token: string }) => {
      useRoomStore.getState().setCreatorToken(payload.token);
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(`collab:creator:${roomId}`, payload.token);
      }
    });

    // R1.2 Dynamic private rooms
    socket.on('private:dynamic_state', (rooms: DynamicPrivateRoom[]) => {
      useRoomStore.getState().setDynamicPrivateRooms(rooms);
    });

    socket.on('private:chat_message', (msg: ChatMessage) => {
      if (msg.privateRoomId) {
        useRoomStore.getState().appendDynamicChatMessage(msg.privateRoomId, msg);
      }
    });

    // R1.3 Posters
    socket.on('posters:snapshot', (payload: { posters: PosterItem[] }) => {
      useRoomStore.getState().setPosters(payload.posters);
    });

    // R1.4 Moderation & stage events
    socket.on('mod:removed', (payload: { type: 'kick' | 'ban'; reason: string }) => {
      useRoomStore.getState().setConnectionStatus('idle', payload.reason);
      this.disconnect();
    });

    socket.on('mod:server_muted', (payload: { muted: boolean; reason: string }) => {
      useRoomStore.getState().setServerMutedBanner(payload.muted ? payload.reason : null);
    });

    socket.on('mod:megaphone', (payload: { activeUserId: string | null; displayName: string }) => {
      useRoomStore
        .getState()
        .setMegaphoneBanner(
          payload.activeUserId ? { userId: payload.activeUserId, displayName: payload.displayName } : null,
        );
    });

    socket.on('stage:state', (state: StageModState) => {
      useRoomStore.getState().setStageModState(state);
    });

    // R1.5 Bidirectional mutual mute/block defense-in-depth audio hard mute
    socket.on('block:state', (payload: { blockedByMe: string[]; mutuallyBlocked: string[] }) => {
      useRoomStore.getState().setBlockState(payload.blockedByMe, payload.mutuallyBlocked);
      const blockedSet = new Set(payload.mutuallyBlocked);
      const { remotePeers, peerVolumes } = useRoomStore.getState();
      for (const peerId of Object.keys(remotePeers)) {
        if (blockedSet.has(peerId)) {
          spatialAudioEngine.setPeerVolume(peerId, 0);
        } else {
          spatialAudioEngine.setPeerVolume(peerId, peerVolumes[peerId] ?? 1);
        }
      }
    });

    // R1.6 Moderation reports queue
    socket.on('reports:snapshot', (payload: { reports: ReportEntry[] }) => {
      useRoomStore.getState().setReports(payload.reports);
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

  sendActivityStatus(status: ActivityStatus): void {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit('room:activity', { status });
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

  setPodPasscode(
    zoneId: string,
    passcode: string,
    keepOccupants = true,
  ): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:set_passcode', { zoneId, passcode, keepOccupants });
  }

  removePodPasscode(zoneId: string, ejectOthers = false): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:remove_passcode', { zoneId, ejectOthers });
  }

  verifyPodPasscode(zoneId: string, passcode: string): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:verify_passcode', { zoneId, passcode });
  }

  updatePodSettings(payload: {
    zoneId: string;
    showNamesToOutsiders?: boolean;
    allowBypassForOwnerOrInvite?: boolean;
    allowKnocks?: boolean;
    allowWalkIns?: boolean;
  }): Promise<PrivateRoomActionAck> {
    return this.emitPrivateAction('private:update_settings', payload);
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

  /* ---- R1.1 RBAC & audit ---- */
  private emitAck<T = { ok: boolean; error?: string }>(
    event: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const socket = this.socket;
    if (!socket || !socket.connected) {
      return Promise.resolve({ ok: false, error: 'Connect to a room first.' } as T);
    }
    return new Promise((resolve) => {
      if (payload !== undefined) {
        socket.emit(event, payload, (ack: T) => resolve(ack));
      } else {
        socket.emit(event, (ack: T) => resolve(ack));
      }
    });
  }

  upsertRole(role: RoleDefinition): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('roles:upsert', role as unknown as Record<string, unknown>);
  }

  deleteRole(roleId: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('roles:delete', { roleId });
  }

  assignMemberRoles(targetUserId: string, roleIds: readonly string[]): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('roles:assign', { targetUserId, roleIds: [...roleIds] });
  }

  setMemberPermissionOverride(
    targetUserId: string,
    permission: Permission,
    mode: 'allow' | 'deny' | 'inherit',
  ): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('roles:override', { targetUserId, permission, mode });
  }

  setMemberTags(
    targetUserId: string,
    tags: readonly string[],
  ): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('roles:set_tags', { targetUserId, tags: [...tags] });
  }

  setOwnStatusTag(tag: string | null): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('profile:set_status_tag', { tag });
  }

  transferRoomCreator(newCreatorId: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('roles:transfer', { newCreatorId });
  }

  async fetchAuditLog(): Promise<AuditLogEntry[]> {
    const res = await this.emitAck<{ ok: boolean; entries?: AuditLogEntry[] }>('audit:list');
    const entries = res?.entries ?? [];
    if (res?.ok) useRoomStore.getState().setAuditLog(entries);
    return entries;
  }

  /* ---- R1.2 Dynamic private rooms ---- */
  createDynamicPrivateRoom(payload: {
    title: string;
    mode: 'audio_chat' | 'chat_only';
    inviteOnly: boolean;
    passcode?: string;
    capacity: number;
  }): Promise<{ ok: boolean; privateRoomId?: string; error?: string }> {
    return this.emitAck('private:create_dynamic', payload);
  }

  joinDynamicPrivateRoom(privateRoomId: string, passcode?: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('private:join_dynamic', { privateRoomId, ...(passcode ? { passcode } : {}) });
  }

  leaveDynamicPrivateRoom(privateRoomId: string): void {
    this.socket?.emit('private:leave_dynamic', { privateRoomId });
  }

  inviteToDynamicPrivateRoom(privateRoomId: string, targetUserId: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('private:invite_dynamic', { privateRoomId, targetUserId });
  }

  dissolveDynamicPrivateRoom(privateRoomId: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('private:dissolve_dynamic', { privateRoomId });
  }

  sendDynamicPrivateChat(privateRoomId: string, body: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('private:chat_send', { privateRoomId, body });
  }

  async fetchDynamicPrivateChatHistory(privateRoomId: string): Promise<ChatMessage[]> {
    const res = await this.emitAck<{ ok: boolean; messages?: ChatMessage[] }>('private:chat_history', {
      privateRoomId,
    });
    const list = res?.messages ?? [];
    for (const msg of list) {
      useRoomStore.getState().appendDynamicChatMessage(privateRoomId, msg);
    }
    return list;
  }

  /* ---- R1.3 Posters ---- */
  createPoster(payload: {
    slotId: string;
    title: string;
    body: string;
    category: PosterCategory;
    accentColorToken: string;
    imageUrl?: string;
    isPinned?: boolean;
    expiresInMinutes?: number;
  }): Promise<{ ok: boolean; poster?: PosterItem; error?: string }> {
    return this.emitAck('posters:create', payload);
  }

  updatePoster(payload: {
    posterId: string;
    title?: string;
    body?: string;
    category?: PosterCategory;
    accentColorToken?: string;
    imageUrl?: string;
    isPinned?: boolean;
  }): Promise<{ ok: boolean; poster?: PosterItem; error?: string }> {
    return this.emitAck('posters:update', payload);
  }

  deletePoster(posterId: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('posters:delete', { posterId });
  }

  /* ---- R1.4 Moderation & stage ---- */
  kickMember(targetUserId: string, reason?: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('mod:kick', { targetUserId, ...(reason ? { reason } : {}) });
  }

  banMember(targetUserId: string, reason?: string, durationMinutes?: number): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('mod:ban', {
      targetUserId,
      ...(reason ? { reason } : {}),
      ...(durationMinutes ? { durationMinutes } : {}),
    });
  }

  unbanMember(targetUserId: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('mod:unban', { targetUserId });
  }

  serverMuteMember(
    targetUserId: string,
    muted: boolean,
    durationMinutes?: number,
    reason?: string,
  ): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('mod:server_mute', {
      targetUserId,
      muted,
      ...(durationMinutes ? { durationMinutes } : {}),
      ...(reason ? { reason } : {}),
    });
  }

  deleteChatMessage(channel: ChatChannel, messageId: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('mod:delete_message', { channel, messageId });
  }

  setChatSlowMode(seconds: number): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('mod:slow_mode', { seconds });
  }

  setMegaphoneActive(active: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('mod:megaphone', { active });
  }

  updateStageMod(payload: {
    zoneId: string;
    spotlightPeerId?: string | null;
    isEntryLocked?: boolean;
    audienceMicLocked?: boolean;
  }): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('stage:update', payload);
  }

  raiseStageHand(zoneId: string, raise: boolean): void {
    this.socket?.emit('stage:raise_hand', { zoneId, raise });
  }

  approveStageSpeaker(zoneId: string, targetUserId: string, approve: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('stage:approve_speaker', { zoneId, targetUserId, approve });
  }

  /* ---- R1.5 Mutual block ---- */
  blockUser(targetUserId: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('block:add', { targetUserId });
  }

  unblockUser(targetUserId: string): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('block:remove', { targetUserId });
  }

  /* ---- R1.6 Universal reports ---- */
  submitReport(payload: {
    targetType: ReportTargetType;
    targetId: string;
    category: ReportCategory;
    description?: string;
    zoneId?: string | null;
    alsoBlockUser?: boolean;
  }): Promise<{ ok: boolean; reportId?: string; error?: string }> {
    return this.emitAck('report:submit', payload);
  }

  async fetchReports(): Promise<ReportEntry[]> {
    const res = await this.emitAck<{ ok: boolean; reports?: ReportEntry[] }>('report:list');
    const reports = res?.reports ?? [];
    if (res?.ok) useRoomStore.getState().setReports(reports);
    return reports;
  }

  resolveReport(
    reportId: string,
    status: ReportStatus,
    modNote?: string,
  ): Promise<{ ok: boolean; error?: string }> {
    return this.emitAck('report:resolve', { reportId, status, ...(modNote ? { modNote } : {}) });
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
