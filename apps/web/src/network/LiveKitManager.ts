/**
 * @fileoverview LiveKit WebRTC manager handling token exchange, room connection,
 * microphone publishing with listen-only fallback, spatialized remote audio via
 * `SpatialAudioEngine`, and 20Hz unreliable DataChannel position broadcasting.
 * @module @collab/web/network/LiveKitManager
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.1 — 3D HRTF PannerNode spatial audio engine
 * @see Step 2.4 — Manifest-driven sprites, exponential damping, and VAD rings
 */

import {
  Room,
  RoomEvent,
  Track,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
} from 'livekit-client';
import { PHYSICS_CONFIG, TICK_INTERVAL_MS } from '../config/physics.config';
import { spatialAudioEngine } from '../engine/audio/SpatialAudioEngine';
import { useRoomStore } from '../store/useRoomStore';
import { getServerUrl, socketClient } from './SocketClient';

/** DataChannel payload schema for real-time avatar position updates. */
export interface PositionPacket {
  readonly x: number;
  readonly y: number;
  readonly seq: number;
  readonly ts: number;
}

/** Heartbeat interval sent while the local avatar is stationary (unit: milliseconds). */
const STATIONARY_HEARTBEAT_MS = 2000;

/** Minimum movement delta considered non-stationary (unit: pixels). */
const MOVEMENT_EPSILON_PX = 0.1;

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

/**
 * Validates and decodes an incoming UTF-8 JSON position packet.
 */
export function decodePositionPacket(payload: Uint8Array): PositionPacket | null {
  try {
    const parsed: unknown = JSON.parse(TEXT_DECODER.decode(payload));
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    const candidate = parsed as Record<string, unknown>;
    if (
      typeof candidate['x'] === 'number' &&
      Number.isFinite(candidate['x']) &&
      typeof candidate['y'] === 'number' &&
      Number.isFinite(candidate['y']) &&
      typeof candidate['seq'] === 'number' &&
      Number.isInteger(candidate['seq']) &&
      candidate['seq'] >= 0 &&
      typeof candidate['ts'] === 'number' &&
      Number.isFinite(candidate['ts'])
    ) {
      return {
        x: candidate['x'],
        y: candidate['y'],
        seq: candidate['seq'],
        ts: candidate['ts'],
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Checks whether an error corresponds to a denied microphone permission.
 */
function isNotAllowedError(error: unknown): boolean {
  if (error instanceof DOMException) {
    return error.name === 'NotAllowedError';
  }
  if (error instanceof Error) {
    return error.name === 'NotAllowedError' || error.message.includes('NotAllowedError');
  }
  return false;
}

interface TokenApiResponse {
  readonly token: string;
  readonly livekitUrl: string;
  readonly roomName: string;
  readonly identity: string;
}

/**
 * Manages the active LiveKit `Room` session, audio element bindings, and the
 * 20Hz lossy DataChannel movement broadcast timer.
 */
export class LiveKitManager {
  private room: Room | null = null;
  private broadcastTimer: number | null = null;
  private seq = 0;
  private lastSentX = Number.NaN;
  private lastSentY = Number.NaN;
  private lastSentTs = 0;

  /**
   * Fetches a 1h LiveKit JWT from `POST /api/token`, connects to LiveKit and
   * Socket.IO, attempts to publish the local microphone (falling back to
   * listen-only on `NotAllowedError`), and begins 20Hz position broadcasting.
   */
  async join(roomName: string, identity: string, displayName: string): Promise<void> {
    // Trigger AudioContext resume synchronously within the user gesture stack
    // before any `await` so Chromium permits spatialized Web Audio playback.
    void spatialAudioEngine.unlock().catch(() => {
      // Errors surface later when attaching tracks if Web Audio is unavailable.
    });

    await this.leave();

    const store = useRoomStore.getState();
    const sanitizedRoom = roomName.trim();
    if (!sanitizedRoom) {
      store.setConnectionStatus('error', 'Room name is required.');
      return;
    }

    store.setConnectionStatus('connecting', null);
    store.setListenOnly(false);

    try {
      const response = await fetch(`${getServerUrl()}/api/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomName: sanitizedRoom, identity, displayName }),
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Token request failed (${response.status}): ${text}`);
      }

      const data = (await response.json()) as TokenApiResponse;
      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
      });

      this.bindRoomEvents(room);

      await room.connect(data.livekitUrl, data.token);
      this.room = room;

      socketClient.connect(data.roomName, data.identity, displayName);

      // Attempt local microphone publish; fall back to listen-only if denied.
      try {
        await room.localParticipant.setMicrophoneEnabled(true);
        store.setMuted(false);
        store.setListenOnly(false);
        const micPub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
        if (micPub?.track?.mediaStreamTrack) {
          spatialAudioEngine.attachLocalTrack(micPub.track.mediaStreamTrack);
        }
      } catch (micError) {
        if (isNotAllowedError(micError)) {
          store.setMuted(true);
          store.setListenOnly(true);
        } else {
          throw micError;
        }
      }

      store.setRoomName(data.roomName);
      store.setConnectionStatus('connected', null);

      spatialAudioEngine.setListenerPosition(store.localPosition.x, store.localPosition.y);

      this.resetBroadcastState();
      this.startBroadcastLoop();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to connect to room.';
      await this.leave();
      useRoomStore.getState().setConnectionStatus('error', message);
    }
  }

  /**
   * Toggles local microphone mute state. Ignored when in listen-only mode.
   */
  async toggleMute(): Promise<void> {
    const store = useRoomStore.getState();
    if (!this.room || store.listenOnly) {
      return;
    }

    const nextMuted = !store.isMuted;
    await this.room.localParticipant.setMicrophoneEnabled(!nextMuted);
    store.setMuted(nextMuted);

    if (nextMuted) {
      spatialAudioEngine.detachLocalTrack();
    } else {
      const micPub = this.room.localParticipant.getTrackPublication(Track.Source.Microphone);
      if (micPub?.track?.mediaStreamTrack) {
        spatialAudioEngine.attachLocalTrack(micPub.track.mediaStreamTrack);
      }
    }
  }

  /**
   * Stops broadcasting, detaches remote audio elements, disconnects LiveKit
   * and Socket.IO, and resets store state.
   */
  async leave(): Promise<void> {
    this.stopBroadcastLoop();
    socketClient.disconnect();
    spatialAudioEngine.detachLocalTrack();
    spatialAudioEngine.clearPeers();

    if (this.room) {
      const activeRoom = this.room;
      this.room = null;
      activeRoom.removeAllListeners();
      await activeRoom.disconnect();
    }

    useRoomStore.getState().resetSession();
  }

  private bindRoomEvents(room: Room): void {
    room.on(RoomEvent.DataReceived, (payload: Uint8Array, participant?: RemoteParticipant) => {
      if (!participant) {
        return;
      }

      const packet = decodePositionPacket(payload);
      if (!packet) {
        return;
      }

      // WHY: Monotonic sequence filtering inside `applyRemotePosition` drops
      // stale or reordered packets inherent to lossy WebRTC DataChannels.
      const applied = useRoomStore
        .getState()
        .applyRemotePosition(participant.identity, packet.x, packet.y, packet.seq, packet.ts);
      if (applied) {
        spatialAudioEngine.setPeerPosition(participant.identity, packet.x, packet.y);
      }
    });

    room.on(RoomEvent.ParticipantConnected, (participant: RemoteParticipant) => {
      useRoomStore.getState().upsertRemotePeer({
        userId: participant.identity,
        displayName: participant.name || participant.identity,
        x: 0,
        y: 0,
      });
    });

    room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
      spatialAudioEngine.removePeer(participant.identity);
      useRoomStore.getState().removeRemotePeer(participant.identity);
    });

    room.on(
      RoomEvent.TrackSubscribed,
      (
        track: RemoteTrack,
        _publication: RemoteTrackPublication,
        participant: RemoteParticipant,
      ) => {
        if (track.kind !== Track.Kind.Audio) {
          return;
        }
        spatialAudioEngine.attachPeerTrack(participant.identity, track.mediaStreamTrack);
      },
    );

    room.on(
      RoomEvent.TrackUnsubscribed,
      (
        track: RemoteTrack,
        _publication: RemoteTrackPublication,
        participant: RemoteParticipant,
      ) => {
        if (track.kind !== Track.Kind.Audio) {
          return;
        }
        spatialAudioEngine.detachPeerTrack(participant.identity, track.mediaStreamTrack.id);
      },
    );

    room.on(RoomEvent.Disconnected, () => {
      this.stopBroadcastLoop();
      spatialAudioEngine.detachLocalTrack();
      spatialAudioEngine.clearPeers();
      useRoomStore.getState().resetSession();
    });
  }

  private resetBroadcastState(): void {
    this.seq = 0;
    this.lastSentX = Number.NaN;
    this.lastSentY = Number.NaN;
    this.lastSentTs = 0;
  }

  private startBroadcastLoop(): void {
    this.stopBroadcastLoop();

    this.broadcastTimer = window.setInterval(() => {
      void this.sendPositionTick();
    }, TICK_INTERVAL_MS);
  }

  private stopBroadcastLoop(): void {
    if (this.broadcastTimer !== null) {
      window.clearInterval(this.broadcastTimer);
      this.broadcastTimer = null;
    }
  }

  private async sendPositionTick(): Promise<void> {
    if (!this.room) {
      return;
    }

    const { x, y } = useRoomStore.getState().localPosition;
    const now = Date.now();
    const moved =
      Number.isNaN(this.lastSentX) ||
      Math.abs(x - this.lastSentX) >= MOVEMENT_EPSILON_PX ||
      Math.abs(y - this.lastSentY) >= MOVEMENT_EPSILON_PX;

    // Throttle stationary avatars to a low-frequency heartbeat to save bandwidth.
    if (!moved && now - this.lastSentTs < STATIONARY_HEARTBEAT_MS) {
      return;
    }

    this.seq += 1;
    this.lastSentX = x;
    this.lastSentY = y;
    this.lastSentTs = now;

    const packet: PositionPacket = {
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      seq: this.seq,
      ts: now,
    };

    const bytes = TEXT_ENCODER.encode(JSON.stringify(packet));

    // WHY: High-frequency 20Hz avatar positions are ephemeral snapshots—if a
    // packet is dropped, the next tick 50ms later supersedes it. Using a
    // lossy/unreliable DataChannel (`reliable: false`) avoids TCP-like
    // head-of-line blocking and keeps movement latency minimal.
    await this.room.localParticipant.publishData(bytes, { reliable: false });
  }
}

/** Shared singleton LiveKit manager instance used by the HUD and viewport. */
export const liveKitManager = new LiveKitManager();

/** Broadcast frequency exposed for diagnostics and HUD display (unit: Hz). */
export const BROADCAST_RATE_HZ = PHYSICS_CONFIG.tickRateHz;
