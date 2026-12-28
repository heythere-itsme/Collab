/**
 * @fileoverview Zustand 5 store managing collaborative room connection state,
 * microphone status, listen-only fallback, and remote peer avatar coordinates
 * with monotonic sequence-number filtering.
 * @module @collab/web/store/useRoomStore
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 */

import type { ChatMessage } from '@collab/shared';
import type { RemoteVideoTrack } from 'livekit-client';
import { create } from 'zustand';

/** Maximum retained proximity chat messages in client memory. */
const MAX_CHAT_HISTORY = 100;

/** Active remote screen-share video track metadata. */
export interface RemoteScreenShareState {
  readonly peerId: string;
  readonly displayName: string;
  readonly trackSid: string;
  readonly track: RemoteVideoTrack;
}

/** Connection lifecycle states for the collaborative room session. */
export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'error';

/** Synchronized state for a remote participant rendered on the canvas stage. */
export interface RemotePeerState {
  readonly userId: string;
  readonly displayName: string;
  readonly x: number;
  readonly y: number;
  readonly lastSeq: number;
  readonly lastTs: number;
}

/** Public state and actions exposed by `useRoomStore`. */
export interface RoomStoreState {
  roomName: string;
  identity: string;
  displayName: string;
  connectionStatus: ConnectionStatus;
  isMuted: boolean;
  listenOnly: boolean;
  error: string | null;
  localPosition: { readonly x: number; readonly y: number };
  localZoneName: string | null;
  localZoneLabel: string | null;
  peerZones: Record<string, string | null>;
  isScreenSharing: boolean;
  screenShareNotice: string | null;
  remoteScreenShares: Record<string, RemoteScreenShareState>;
  chatMessages: readonly ChatMessage[];
  chatError: string | null;
  remotePeers: Record<string, RemotePeerState>;

  setRoomName: (roomName: string) => void;
  setDisplayName: (displayName: string) => void;
  setConnectionStatus: (status: ConnectionStatus, error?: string | null) => void;
  setMuted: (muted: boolean) => void;
  setListenOnly: (listenOnly: boolean) => void;
  setLocalPosition: (x: number, y: number) => void;
  setLocalZone: (zoneName: string | null, zoneLabel: string | null) => void;
  setPeerZone: (peerId: string, zoneName: string | null) => void;
  setScreenSharing: (active: boolean, notice?: string | null) => void;
  upsertRemoteScreenShare: (share: RemoteScreenShareState) => void;
  removeRemoteScreenShare: (peerId: string, trackSid?: string) => void;
  appendChatMessage: (message: ChatMessage) => void;
  setChatError: (error: string | null) => void;
  upsertRemotePeer: (peer: Omit<RemotePeerState, 'lastSeq' | 'lastTs'> & { lastSeq?: number; lastTs?: number }) => void;
  applyRemotePosition: (userId: string, x: number, y: number, seq: number, ts: number) => boolean;
  removeRemotePeer: (userId: string) => void;
  resetSession: () => void;
}

function generateDefaultIdentity(): string {
  const suffix = Math.random().toString(36).slice(2, 8);
  return `peer-${suffix}`;
}

/**
 * Global room store consumed by both React HUD components and non-React
 * canvas/network managers via `useRoomStore.getState()`.
 */
export const useRoomStore = create<RoomStoreState>((set, get) => ({
  roomName: 'lobby-1',
  identity: generateDefaultIdentity(),
  displayName: 'Guest',
  connectionStatus: 'idle',
  isMuted: false,
  listenOnly: false,
  error: null,
  localPosition: { x: 0, y: 0 },
  localZoneName: null,
  localZoneLabel: null,
  peerZones: {},
  isScreenSharing: false,
  screenShareNotice: null,
  remoteScreenShares: {},
  chatMessages: [],
  chatError: null,
  remotePeers: {},

  setRoomName: (roomName) => set({ roomName }),
  setDisplayName: (displayName) => set({ displayName }),
  setConnectionStatus: (connectionStatus, error = null) => set({ connectionStatus, error }),
  setMuted: (isMuted) => set({ isMuted }),
  setListenOnly: (listenOnly) => set({ listenOnly }),
  setLocalPosition: (x, y) => set({ localPosition: { x, y } }),
  setLocalZone: (localZoneName, localZoneLabel) => set({ localZoneName, localZoneLabel }),
  setPeerZone: (peerId, zoneName) =>
    set((state) => {
      if (state.peerZones[peerId] === zoneName) {
        return state;
      }
      return { peerZones: { ...state.peerZones, [peerId]: zoneName } };
    }),
  setScreenSharing: (isScreenSharing, screenShareNotice = null) =>
    set({ isScreenSharing, screenShareNotice }),
  upsertRemoteScreenShare: (share) =>
    set((state) => {
      if (share.peerId === state.identity) {
        return state;
      }
      return {
        remoteScreenShares: {
          ...state.remoteScreenShares,
          [share.peerId]: share,
        },
      };
    }),
  removeRemoteScreenShare: (peerId, trackSid) =>
    set((state) => {
      const existing = state.remoteScreenShares[peerId];
      if (!existing) {
        return state;
      }
      if (trackSid !== undefined && existing.trackSid !== trackSid) {
        return state;
      }
      const next = { ...state.remoteScreenShares };
      delete next[peerId];
      return { remoteScreenShares: next };
    }),
  appendChatMessage: (message) =>
    set((state) => {
      if (state.chatMessages.some((entry) => entry.id === message.id)) {
        return state;
      }
      const next = [...state.chatMessages, message];
      return {
        chatMessages: next.length > MAX_CHAT_HISTORY ? next.slice(-MAX_CHAT_HISTORY) : next,
        chatError: null,
      };
    }),
  setChatError: (chatError) => set({ chatError }),

  upsertRemotePeer: (peer) =>
    set((state) => {
      if (peer.userId === state.identity) {
        return state;
      }
      const existing = state.remotePeers[peer.userId];
      return {
        remotePeers: {
          ...state.remotePeers,
          [peer.userId]: {
            userId: peer.userId,
            displayName: peer.displayName,
            x: existing ? existing.x : peer.x,
            y: existing ? existing.y : peer.y,
            lastSeq: existing ? existing.lastSeq : (peer.lastSeq ?? -1),
            lastTs: existing ? existing.lastTs : (peer.lastTs ?? Date.now()),
          },
        },
      };
    }),

  applyRemotePosition: (userId, x, y, seq, ts) => {
    const state = get();
    if (userId === state.identity) {
      return false;
    }

    const existing = state.remotePeers[userId];
    // WHY: Over lossy/unreliable WebRTC DataChannels, packets can arrive out of
    // order. Dropping any update whose `seq` is not strictly newer than the
    // last applied sequence number guarantees monotonic state progression and
    // prevents avatars from snapping backwards to stale positions.
    if (existing && seq <= existing.lastSeq) {
      return false;
    }

    set({
      remotePeers: {
        ...state.remotePeers,
        [userId]: {
          userId,
          displayName: existing?.displayName ?? userId,
          x,
          y,
          lastSeq: seq,
          lastTs: ts,
        },
      },
    });
    return true;
  },

  removeRemotePeer: (userId) =>
    set((state) => {
      const hasPeer = userId in state.remotePeers;
      const hasZone = userId in state.peerZones;
      const hasShare = userId in state.remoteScreenShares;
      if (!hasPeer && !hasZone && !hasShare) {
        return state;
      }
      const nextPeers = { ...state.remotePeers };
      delete nextPeers[userId];
      const nextZones = { ...state.peerZones };
      delete nextZones[userId];
      const nextShares = { ...state.remoteScreenShares };
      delete nextShares[userId];
      return {
        remotePeers: nextPeers,
        peerZones: nextZones,
        remoteScreenShares: nextShares,
      };
    }),

  resetSession: () =>
    set({
      connectionStatus: 'idle',
      isMuted: false,
      listenOnly: false,
      error: null,
      isScreenSharing: false,
      screenShareNotice: null,
      remoteScreenShares: {},
      peerZones: {},
      chatMessages: [],
      chatError: null,
      remotePeers: {},
    }),
}));
