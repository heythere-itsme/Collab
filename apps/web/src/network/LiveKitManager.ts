/**
 * @fileoverview LiveKit WebRTC manager handling token exchange, room connection,
 * microphone publishing with listen-only fallback, spatialized remote audio,
 * 20Hz unreliable DataChannel position broadcasting, screen sharing, and
 * Discord-style simulcast video-call rooms with clean spatial-audio handoff.
 * @module @collab/web/network/LiveKitManager
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.1 — 3D HRTF PannerNode spatial audio engine
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see Step 3.2 — AudioContext autoplay recovery, ICE restarts, and ghost cleanup
 * @see F1.5 — Discord-style video call rooms & simulcast quality management
 */

import {
  ConnectionQuality,
  Room,
  RoomEvent,
  Track,
  VideoQuality,
  type LocalTrackPublication,
  type Participant,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type RemoteVideoTrack,
} from 'livekit-client';
import { PHYSICS_CONFIG, TICK_INTERVAL_MS } from '../config/physics.config';
import { spatialAudioEngine } from '../engine/audio/SpatialAudioEngine';
import { buildAuthHeaders } from '../lib/supabaseClient';
import { useRoomStore, type CameraTrackState } from '../store/useRoomStore';
import { getServerUrl, socketClient } from './SocketClient';

export interface PositionPacket {
  readonly x: number;
  readonly y: number;
  readonly seq: number;
  readonly ts: number;
}

const STATIONARY_HEARTBEAT_MS = 2000;
const MOVEMENT_EPSILON_PX = 0.1;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export function decodePositionPacket(payload: Uint8Array): PositionPacket | null {
  try {
    const parsed: unknown = JSON.parse(TEXT_DECODER.decode(payload));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const c = parsed as Record<string, unknown>;
    if (
      typeof c['x'] === 'number' &&
      Number.isFinite(c['x']) &&
      typeof c['y'] === 'number' &&
      Number.isFinite(c['y']) &&
      typeof c['seq'] === 'number' &&
      Number.isInteger(c['seq']) &&
      c['seq'] >= 0 &&
      typeof c['ts'] === 'number' &&
      Number.isFinite(c['ts'])
    ) {
      return { x: c['x'], y: c['y'], seq: c['seq'], ts: c['ts'] };
    }
    return null;
  } catch {
    return null;
  }
}

function isNotAllowedError(error: unknown): boolean {
  if (error instanceof DOMException) return error.name === 'NotAllowedError';
  if (error instanceof Error) {
    return error.name === 'NotAllowedError' || error.message.includes('NotAllowedError');
  }
  return false;
}

function isScreenShareCanceledError(error: unknown): boolean {
  if (isNotAllowedError(error)) return true;
  if (error instanceof DOMException) return error.name === 'AbortError';
  if (error instanceof Error) {
    return error.name === 'AbortError' || error.message.toLowerCase().includes('cancel');
  }
  return false;
}

function mapConnectionQuality(
  quality: ConnectionQuality | undefined,
): CameraTrackState['quality'] {
  if (quality === ConnectionQuality.Excellent) return 'excellent';
  if (quality === ConnectionQuality.Good) return 'good';
  if (quality === ConnectionQuality.Poor) return 'poor';
  return 'unknown';
}

interface TokenApiResponse {
  readonly token: string;
  readonly livekitUrl: string;
  readonly roomName: string;
  readonly identity: string;
}

export class LiveKitManager {
  private room: Room | null = null;
  private broadcastTimer: number | null = null;
  private audioStateUnsubscribe: (() => void) | null = null;
  private screenShareTrack: MediaStreamTrack | null = null;
  private readonly handleScreenTrackEnded = (): void => {
    void this.stopScreenShare();
  };
  private seq = 0;
  private lastSentX = Number.NaN;
  private lastSentY = Number.NaN;
  private lastSentTs = 0;

  async join(roomName: string, identity: string, displayName: string): Promise<void> {
    void spatialAudioEngine.unlock().catch(() => undefined);
    await this.leave();

    this.audioStateUnsubscribe = spatialAudioEngine.onStateChange((state) => {
      useRoomStore.getState().setAudioBlocked(state === 'suspended' || state === 'interrupted');
    });

    const store = useRoomStore.getState();
    const sanitizedRoom = roomName.trim();
    if (!sanitizedRoom) {
      store.setConnectionStatus('error', 'Room name is required.');
      return;
    }

    store.setConnectionStatus('connecting', null);
    store.setListenOnly(false);

    try {
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const response = await fetch(`${getServerUrl()}/api/token`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ roomName: sanitizedRoom, identity, displayName }),
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Token request failed (${response.status}): ${text}`);
      }

      const data = (await response.json()) as TokenApiResponse;
      // F1.5: Configure LiveKit with adaptiveStream, dynacast, and simulcast
      // so grid tiles stay light (180p-360p) while spotlight upgrades to 720p.
      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
        publishDefaults: {
          simulcast: true,
        },
      });

      this.bindRoomEvents(room);
      await room.connect(data.livekitUrl, data.token);
      this.room = room;

      socketClient.connect(data.roomName, data.identity, displayName);

      try {
        if (store.selectedMicId) {
          await room.switchActiveDevice('audioinput', store.selectedMicId);
        }
        if (store.selectedSpeakerId) {
          await spatialAudioEngine.setSinkId(store.selectedSpeakerId).catch(() => false);
        }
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

  async getPeerConnectionStats(): Promise<RTCStatsReport | null> {
    if (!this.room) return null;
    const engine = (
      this.room as unknown as {
        engine?: {
          pcManager?: {
            subscriber?: { getStats?: () => Promise<RTCStatsReport> | undefined };
            publisher?: { getStats?: () => Promise<RTCStatsReport> | undefined };
          };
        };
      }
    ).engine;
    return (
      engine?.pcManager?.subscriber?.getStats?.() ??
      engine?.pcManager?.publisher?.getStats?.() ??
      null
    );
  }

  async startAudio(): Promise<void> {
    if (!this.room) return;
    await this.room.startAudio();
    useRoomStore
      .getState()
      .setAudioBlocked(spatialAudioEngine.isAudioBlocked() || !this.room.canPlaybackAudio);
  }

  async toggleMute(): Promise<void> {
    const store = useRoomStore.getState();
    if (!this.room || store.listenOnly) return;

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

  toggleDeafen(): void {
    const store = useRoomStore.getState();
    const next = !store.isDeafened;
    store.setDeafened(next);
    spatialAudioEngine.setDeafened(next);
  }

  setPeerVolume(peerId: string, volume: number): void {
    const store = useRoomStore.getState();
    // WHY (R1.5 defense-in-depth): Never let a local volume slider unmute a
    // mutually blocked peer; user must explicitly unblock first.
    if (store.mutuallyBlocked.includes(peerId)) {
      spatialAudioEngine.setPeerVolume(peerId, 0);
      return;
    }
    store.setPeerVolume(peerId, volume);
    spatialAudioEngine.setPeerVolume(peerId, volume);
  }

  /**
   * F1.5: Enters a Discord-style video call room with explicit user consent.
   * Bypasses 2D spatial panning & wall occlusion for peers inside the call zone
   * so voices stay crisp and centered at 20kHz.
   */
  joinVideoCall(zoneId: string): void {
    const store = useRoomStore.getState();
    store.setActiveVideoZoneId(zoneId);
    this.syncVideoCallAudioBypass();
  }

  /**
   * F1.5: Leaves the video call, stops/unpublishes the local camera track so
   * the hardware camera LED turns off immediately, and restores 2D spatial audio.
   */
  async leaveVideoCall(): Promise<void> {
    const store = useRoomStore.getState();
    store.setActiveVideoZoneId(null);
    await this.stopLocalCamera();
    spatialAudioEngine.setVideoCallPeers([]);
  }

  syncVideoCallAudioBypass(): void {
    const store = useRoomStore.getState();
    if (!store.activeVideoZoneId) {
      spatialAudioEngine.setVideoCallPeers([]);
      return;
    }
    const callPeers = Object.keys(store.remotePeers).filter(
      (peerId) => (store.peerZones[peerId] ?? null) === store.activeVideoZoneId,
    );
    spatialAudioEngine.setVideoCallPeers(callPeers);
  }

  async toggleCamera(): Promise<void> {
    if (!this.room) return;
    const store = useRoomStore.getState();
    if (store.isCameraEnabled) {
      await this.stopLocalCamera();
      return;
    }
    try {
      if (store.selectedCameraId) {
        await this.room.switchActiveDevice('videoinput', store.selectedCameraId);
      }
      await this.room.localParticipant.setCameraEnabled(true);
      store.setCameraState(true, false);
      const camPub = this.room.localParticipant.getTrackPublication(Track.Source.Camera);
      if (camPub?.videoTrack) {
        store.upsertCameraTrack({
          peerId: store.identity,
          displayName: store.displayName,
          trackSid: camPub.trackSid,
          isLocal: true,
          track: camPub.videoTrack,
          quality: mapConnectionQuality(this.room.localParticipant.connectionQuality),
        });
      }
    } catch (error) {
      if (isNotAllowedError(error)) {
        // Voice-only graceful fallback when camera permission is denied.
        store.setCameraState(false, true);
      } else {
        store.setCameraState(false, false);
      }
    }
  }

  async switchCamera(deviceId: string): Promise<void> {
    useRoomStore.getState().setSelectedCameraId(deviceId);
    if (!this.room || !deviceId) return;
    await this.room.switchActiveDevice('videoinput', deviceId);
  }

  private async stopLocalCamera(): Promise<void> {
    const store = useRoomStore.getState();
    store.setCameraState(false, store.cameraDenied);
    store.removeCameraTrack(store.identity);
    if (!this.room) return;
    const camPub = this.room.localParticipant.getTrackPublication(Track.Source.Camera);
    try {
      // Explicitly stop the underlying MediaStreamTrack so the hardware camera LED turns off immediately.
      camPub?.track?.mediaStreamTrack.stop();
      await this.room.localParticipant.setCameraEnabled(false);
    } catch {
      // Ignore if already unpublished.
    }
  }

  /**
   * Adjusts subscriber simulcast quality (`LOW` for small grid tiles, `HIGH`
   * for spotlight stage tile) to protect client CPU/GPU and bandwidth.
   */
  setTileVideoQuality(peerId: string, tier: 'low' | 'high'): void {
    if (!this.room) return;
    const participant = this.room.remoteParticipants.get(peerId);
    if (!participant) return;
    const camPub = participant.getTrackPublication(Track.Source.Camera) as
      | RemoteTrackPublication
      | undefined;
    camPub?.setVideoQuality(tier === 'high' ? VideoQuality.HIGH : VideoQuality.LOW);
  }

  async toggleScreenShare(): Promise<void> {
    if (useRoomStore.getState().isScreenSharing) {
      await this.stopScreenShare();
      return;
    }
    await this.startScreenShare();
  }

  async startScreenShare(): Promise<void> {
    const store = useRoomStore.getState();
    if (!this.room) return;

    try {
      await this.room.localParticipant.setScreenShareEnabled(true);
      const publication = this.room.localParticipant.getTrackPublication(Track.Source.ScreenShare);
      const mediaTrack = publication?.track?.mediaStreamTrack ?? null;
      this.bindScreenTrackEnded(mediaTrack);
      store.setScreenSharing(mediaTrack !== null, null);
    } catch (error) {
      this.detachScreenTrackEnded();
      if (isScreenShareCanceledError(error)) {
        store.setScreenSharing(false, 'Screen share canceled.');
        return;
      }
      const message = error instanceof Error ? error.message : 'Unable to start screen share.';
      store.setScreenSharing(false, message);
    }
  }

  async stopScreenShare(): Promise<void> {
    this.detachScreenTrackEnded();
    useRoomStore.getState().setScreenSharing(false, null);
    if (!this.room) return;
    try {
      await this.room.localParticipant.setScreenShareEnabled(false);
    } catch {
      // Track may already be unpublished after native browser "Stop sharing".
    }
  }

  async leave(): Promise<void> {
    this.stopBroadcastLoop();
    this.detachScreenTrackEnded();
    await this.stopLocalCamera();
    spatialAudioEngine.setVideoCallPeers([]);
    spatialAudioEngine.setDeafened(false);
    if (this.audioStateUnsubscribe) {
      this.audioStateUnsubscribe();
      this.audioStateUnsubscribe = null;
    }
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
      if (!participant) return;
      const packet = decodePositionPacket(payload);
      if (!packet) return;

      // WHY (P1.3 anti-peek): Defensively drop any DataChannel coordinate packet
      // placing a peer inside a locked private pod the local user cannot access.
      const store = useRoomStore.getState();
      const targetZone = store.floorplan?.privateZones.find((z) => {
        if (z.kind !== 'private_invite') return false;
        const b = z.bounds;
        return (
          packet.x >= b.x &&
          packet.x <= b.x + b.width &&
          packet.y >= b.y &&
          packet.y <= b.y + b.height
        );
      });
      if (targetZone) {
        const acl = store.privateRooms[targetZone.zoneId];
        const canSee =
          !acl?.isLocked ||
          acl.canEnter === true ||
          store.localZoneName === targetZone.zoneId ||
          acl.ownerId === store.identity;
        if (!canSee) {
          spatialAudioEngine.removePeer(participant.identity);
          store.removeRemotePeer(participant.identity);
          return;
        }
      }

      const applied = store.applyRemotePosition(
        participant.identity,
        packet.x,
        packet.y,
        packet.seq,
        packet.ts,
      );
      if (applied) {
        spatialAudioEngine.setPeerPosition(participant.identity, packet.x, packet.y);
        store.setPeerZone(participant.identity, spatialAudioEngine.getPeerZone(participant.identity));
        if (store.activeVideoZoneId) {
          this.syncVideoCallAudioBypass();
        }
      }
    });

    room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
      // WHY (P1.3 anti-peek): Hide speaking/VAD activity for peers inside locked pods.
      const store = useRoomStore.getState();
      const filtered = speakers
        .map((s) => s.identity)
        .filter((id) => id === store.identity || id in store.remotePeers);
      store.setActiveSpeakers(filtered);
    });

    room.on(RoomEvent.ParticipantConnected, (participant: RemoteParticipant) => {
      useRoomStore.getState().upsertRemotePeer({
        userId: participant.identity,
        displayName: participant.name || participant.identity,
        x: 1280,
        y: 896,
      });
    });

    room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
      spatialAudioEngine.removePeer(participant.identity);
      useRoomStore.getState().removeRemotePeer(participant.identity);
      if (useRoomStore.getState().activeVideoZoneId) {
        this.syncVideoCallAudioBypass();
      }
    });

    room.on(
      RoomEvent.TrackSubscribed,
      (
        track: RemoteTrack,
        publication: RemoteTrackPublication,
        participant: RemoteParticipant,
      ) => {
        if (track.kind === Track.Kind.Audio) {
          spatialAudioEngine.attachPeerTrack(participant.identity, track.mediaStreamTrack);
          return;
        }
        if (track.kind === Track.Kind.Video && publication.source === Track.Source.ScreenShare) {
          useRoomStore.getState().upsertRemoteScreenShare({
            peerId: participant.identity,
            displayName: participant.name || participant.identity,
            trackSid: publication.trackSid,
            track: track as RemoteVideoTrack,
          });
          return;
        }
        if (track.kind === Track.Kind.Video && publication.source === Track.Source.Camera) {
          publication.setVideoQuality(VideoQuality.LOW);
          useRoomStore.getState().upsertCameraTrack({
            peerId: participant.identity,
            displayName: participant.name || participant.identity,
            trackSid: publication.trackSid,
            isLocal: false,
            track: track as RemoteVideoTrack,
            quality: mapConnectionQuality(participant.connectionQuality),
          });
        }
      },
    );

    room.on(
      RoomEvent.TrackUnsubscribed,
      (
        track: RemoteTrack,
        publication: RemoteTrackPublication,
        participant: RemoteParticipant,
      ) => {
        if (track.kind === Track.Kind.Audio) {
          spatialAudioEngine.detachPeerTrack(participant.identity, track.mediaStreamTrack.id);
          return;
        }
        if (track.kind === Track.Kind.Video && publication.source === Track.Source.ScreenShare) {
          useRoomStore
            .getState()
            .removeRemoteScreenShare(participant.identity, publication.trackSid);
          return;
        }
        if (track.kind === Track.Kind.Video && publication.source === Track.Source.Camera) {
          useRoomStore.getState().removeCameraTrack(participant.identity, publication.trackSid);
        }
      },
    );

    room.on(RoomEvent.LocalTrackUnpublished, (publication: LocalTrackPublication) => {
      if (publication.source === Track.Source.ScreenShare) {
        this.detachScreenTrackEnded();
        useRoomStore.getState().setScreenSharing(false, null);
      } else if (publication.source === Track.Source.Camera) {
        useRoomStore.getState().removeCameraTrack(useRoomStore.getState().identity, publication.trackSid);
        useRoomStore.getState().setCameraState(false, useRoomStore.getState().cameraDenied);
      }
    });

    room.on(RoomEvent.Reconnecting, () => {
      useRoomStore.getState().setConnectionStatus('reconnecting', null);
    });

    room.on(RoomEvent.Reconnected, () => {
      const store = useRoomStore.getState();
      store.setConnectionStatus('connected', null);

      const livePeers = Array.from(room.remoteParticipants.values()).map((participant) => ({
        userId: participant.identity,
        displayName: participant.name || participant.identity,
        x: store.remotePeers[participant.identity]?.x ?? 1280,
        y: store.remotePeers[participant.identity]?.y ?? 896,
      }));
      const removedIds = store.replaceRemotePeers(livePeers);
      for (const removedId of removedIds) {
        spatialAudioEngine.removePeer(removedId);
      }

      this.lastSentX = Number.NaN;
      this.lastSentY = Number.NaN;
      void this.sendPositionTick();
      socketClient.requestResync();
      store.setAudioBlocked(spatialAudioEngine.isAudioBlocked() || !room.canPlaybackAudio);
    });

    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      useRoomStore
        .getState()
        .setAudioBlocked(spatialAudioEngine.isAudioBlocked() || !room.canPlaybackAudio);
    });

    room.on(RoomEvent.Disconnected, () => {
      this.stopBroadcastLoop();
      this.detachScreenTrackEnded();
      spatialAudioEngine.setVideoCallPeers([]);
      if (this.audioStateUnsubscribe) {
        this.audioStateUnsubscribe();
        this.audioStateUnsubscribe = null;
      }
      spatialAudioEngine.detachLocalTrack();
      spatialAudioEngine.clearPeers();
      useRoomStore.getState().resetSession();
    });
  }

  private bindScreenTrackEnded(track: MediaStreamTrack | null): void {
    this.detachScreenTrackEnded();
    if (!track) return;
    this.screenShareTrack = track;
    track.addEventListener('ended', this.handleScreenTrackEnded, { once: true });
  }

  private detachScreenTrackEnded(): void {
    if (!this.screenShareTrack) return;
    this.screenShareTrack.removeEventListener('ended', this.handleScreenTrackEnded);
    this.screenShareTrack = null;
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
    if (!this.room) return;

    const { x, y } = useRoomStore.getState().localPosition;
    const now = Date.now();
    const moved =
      Number.isNaN(this.lastSentX) ||
      Math.abs(x - this.lastSentX) >= MOVEMENT_EPSILON_PX ||
      Math.abs(y - this.lastSentY) >= MOVEMENT_EPSILON_PX;

    if (!moved && now - this.lastSentTs < STATIONARY_HEARTBEAT_MS) {
      return;
    }

    this.seq += 1;
    this.lastSentX = x;
    this.lastSentY = y;
    this.lastSentTs = now;

    const bytes = TEXT_ENCODER.encode(
      JSON.stringify({ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, seq: this.seq, ts: now }),
    );
    // WHY (P1.3 anti-peek): When inside a locked private pod, scope 20Hz
    // DataChannel coordinate broadcasts strictly to authorized co-occupants so
    // outsiders never receive interior (x, y) coordinates over WebRTC.
    const store = useRoomStore.getState();
    const zoneAcl = store.localZoneName ? store.privateRooms[store.localZoneName] : undefined;
    if (zoneAcl?.isLocked) {
      const authorizedDestinations = zoneAcl.occupants.filter((id) => id !== store.identity);
      if (authorizedDestinations.length === 0) {
        return;
      }
      await this.room.localParticipant.publishData(bytes, {
        reliable: false,
        destinationIdentities: authorizedDestinations,
      });
      return;
    }
    await this.room.localParticipant.publishData(bytes, { reliable: false });
  }
}

export const liveKitManager = new LiveKitManager();
export const BROADCAST_RATE_HZ = PHYSICS_CONFIG.tickRateHz;
