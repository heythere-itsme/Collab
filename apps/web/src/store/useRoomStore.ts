/**
 * @fileoverview Zustand 5 store managing collaborative room connection state,
 * microphone status, listen-only fallback, and remote peer avatar coordinates
 * with monotonic sequence-number filtering.
 * @module @collab/web/store/useRoomStore
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 */

import { create } from 'zustand';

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
  remotePeers: Record<string, RemotePeerState>;

  setRoomName: (roomName: string) => void;
  setDisplayName: (displayName: string) => void;
  setConnectionStatus: (status: ConnectionStatus, error?: string | null) => void;
  setMuted: (muted: boolean) => void;
  setListenOnly: (listenOnly: boolean) => void;
  setLocalPosition: (x: number, y: number) => void;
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
  remotePeers: {},

  setRoomName: (roomName) => set({ roomName }),
  setDisplayName: (displayName) => set({ displayName }),
  setConnectionStatus: (connectionStatus, error = null) => set({ connectionStatus, error }),
  setMuted: (isMuted) => set({ isMuted }),
  setListenOnly: (listenOnly) => set({ listenOnly }),
  setLocalPosition: (x, y) => set({ localPosition: { x, y } }),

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
      if (!(userId in state.remotePeers)) {
        return state;
      }
      const next = { ...state.remotePeers };
      delete next[userId];
      return { remotePeers: next };
    }),

  resetSession: () =>
    set({
      connectionStatus: 'idle',
      isMuted: false,
      listenOnly: false,
      error: null,
      remotePeers: {},
    }),
}));
