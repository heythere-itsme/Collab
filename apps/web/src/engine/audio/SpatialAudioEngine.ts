/**
 * @fileoverview Coordinates the shared Web Audio `AudioContext`, listener XZ
 * orientation/position, and active `PeerAudioGraph` instances for all remote
 * LiveKit audio tracks.
 * @module @collab/web/engine/audio/SpatialAudioEngine
 * @see Step 2.1 — 3D HRTF PannerNode spatial audio engine
 */

import { PHYSICS_CONFIG } from '../../config/physics.config';
import {
  PeerAudioGraph,
  POSITION_SMOOTHING_TIME_CONSTANT_S,
  type PeerAudioGraphFactories,
  type WorldPoint2D,
} from './PeerAudioGraph';

/** Optional runtime factories for testing `SpatialAudioEngine` outside browsers. */
export interface SpatialAudioEngineOptions extends PeerAudioGraphFactories {
  readonly createAudioContext?: (() => AudioContext) | undefined;
}

function defaultCreateAudioContext(): AudioContext {
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) {
    throw new Error('Web Audio API is not supported in this environment.');
  }
  return new Ctor();
}

/**
 * Computes the Euclidean distance between two 2D canvas positions (unit: pixels).
 */
function computeDistancePx(a: WorldPoint2D, b: WorldPoint2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Returns `1` inside `PHYSICS_CONFIG.maxDistance` so the `PannerNode` inverse
 * distance model controls rolloff natively, and `0` beyond `maxDistance` so
 * out-of-range peers smoothly fade to full silence via the `GainNode`.
 */
function computeCutoffGain(listenerPos: WorldPoint2D, peerPos: WorldPoint2D): number {
  return computeDistancePx(listenerPos, peerPos) <= PHYSICS_CONFIG.maxDistance ? 1 : 0;
}

/**
 * Manages spatialized HRTF playback for all remote participants in a room.
 */
export class SpatialAudioEngine {
  private readonly createAudioContext: () => AudioContext;
  private readonly factories: PeerAudioGraphFactories;

  private context: AudioContext | null = null;
  private readonly peers = new Map<string, PeerAudioGraph>();
  private readonly peerPositions = new Map<string, WorldPoint2D>();
  private listenerPosition: WorldPoint2D = { x: 0, y: 0 };
  private masterGain = 1;

  constructor(options: SpatialAudioEngineOptions = {}) {
    this.createAudioContext = options.createAudioContext ?? defaultCreateAudioContext;
    this.factories = {
      createMediaStream: options.createMediaStream,
      createAudioElement: options.createAudioElement,
    };
  }

  /**
   * Number of remote peers with active Web Audio spatial graphs.
   */
  getActivePeerCount(): number {
    return this.peers.size;
  }

  /**
   * Lazily creates the `AudioContext` and attempts to resume it if suspended.
   * Call during a user gesture (e.g. clicking Join) to satisfy autoplay policies.
   */
  async unlock(): Promise<void> {
    const context = this.ensureContext();
    if (context.state === 'suspended') {
      await context.resume();
    }
  }

  /**
   * Updates the local listener's 2D canvas coordinate, mapped to Web Audio
   * `(x, 0, y)`, and refreshes cutoff gains for all active peers.
   */
  setListenerPosition(x: number, y: number): void {
    this.listenerPosition = { x, y };

    if (!this.context) {
      return;
    }

    const listener = this.context.listener;
    const now = this.context.currentTime;

    // 2D -> 3D XZ plane mapping: canvas (x, y) -> Web Audio listener (x, 0, y).
    // Smooth via `setTargetAtTime()` so moving the local avatar never produces
    // zipper noise/clicks across active remote peer streams.
    if (listener.positionX && listener.positionY && listener.positionZ) {
      listener.positionX.setTargetAtTime(x, now, POSITION_SMOOTHING_TIME_CONSTANT_S);
      listener.positionY.setTargetAtTime(0, now, POSITION_SMOOTHING_TIME_CONSTANT_S);
      listener.positionZ.setTargetAtTime(y, now, POSITION_SMOOTHING_TIME_CONSTANT_S);
    } else {
      listener.setPosition(x, 0, y);
    }

    for (const [peerId, graph] of this.peers) {
      const peerPos = this.peerPositions.get(peerId) ?? { x: 0, y: 0 };
      graph.setGain(computeCutoffGain(this.listenerPosition, peerPos) * this.masterGain);
    }
  }

  /**
   * Updates a remote peer's 2D world position `(x, y)` and smoothly steers its
   * `PannerNode` on the XZ plane `(x, 0, y)`.
   */
  setPeerPosition(peerId: string, x: number, y: number): void {
    const nextPos: WorldPoint2D = { x, y };
    this.peerPositions.set(peerId, nextPos);

    const graph = this.peers.get(peerId);
    if (!graph) {
      return;
    }

    const targetGain = computeCutoffGain(this.listenerPosition, nextPos) * this.masterGain;
    graph.updateTransform(nextPos, targetGain);
  }

  /**
   * Smoothly sets the global output gain multiplier (e.g. deafen or volume slider).
   */
  setMasterGain(gain: number): void {
    this.masterGain = Math.max(0, gain);
    for (const [peerId, graph] of this.peers) {
      const peerPos = this.peerPositions.get(peerId) ?? { x: 0, y: 0 };
      graph.setGain(computeCutoffGain(this.listenerPosition, peerPos) * this.masterGain);
    }
  }

  /**
   * Routes a remote LiveKit `MediaStreamTrack` through a dedicated
   * `PeerAudioGraph`. Replaces any prior graph for the same `peerId` cleanly
   * if the track ID changed.
   */
  attachPeerTrack(peerId: string, track: MediaStreamTrack): void {
    const existing = this.peers.get(peerId);
    if (existing) {
      if (existing.trackId === track.id) {
        return;
      }
      existing.dispose();
      this.peers.delete(peerId);
    }

    const context = this.ensureContext();
    if (context.state === 'suspended' && typeof context.resume === 'function') {
      void context.resume().catch(() => {
        // Autoplay restriction may keep context suspended until next user gesture.
      });
    }

    const initialPos = this.peerPositions.get(peerId) ?? { x: 0, y: 0 };
    const initialGain = computeCutoffGain(this.listenerPosition, initialPos) * this.masterGain;

    const graph = new PeerAudioGraph({
      peerId,
      track,
      context,
      destination: context.destination,
      initialPosition: initialPos,
      initialDistanceGain: initialGain,
      factories: this.factories,
    });

    this.peers.set(peerId, graph);
  }

  /**
   * Detaches a peer's audio graph when a track is unsubscribed. When `trackId`
   * is provided, ignores stale unsubscribe callbacks for already-replaced tracks.
   */
  detachPeerTrack(peerId: string, trackId?: string): void {
    const existing = this.peers.get(peerId);
    if (!existing) {
      return;
    }
    if (trackId !== undefined && existing.trackId !== trackId) {
      return;
    }

    existing.dispose();
    this.peers.delete(peerId);
  }

  /**
   * Disposes a peer's audio graph and forgets its cached position on leave.
   */
  removePeer(peerId: string): void {
    this.detachPeerTrack(peerId);
    this.peerPositions.delete(peerId);
  }

  /**
   * Disposes all peer graphs and clears cached peer positions while keeping the
   * unlocked `AudioContext` reusable for subsequent room joins.
   */
  clearPeers(): void {
    for (const graph of this.peers.values()) {
      graph.dispose();
    }
    this.peers.clear();
    this.peerPositions.clear();
  }

  /**
   * Fully tears down all peer audio graphs and closes the underlying `AudioContext`.
   */
  async dispose(): Promise<void> {
    this.clearPeers();

    if (this.context) {
      const ctx = this.context;
      this.context = null;
      await ctx.close();
    }
  }

  private ensureContext(): AudioContext {
    if (this.context) {
      return this.context;
    }

    const context = this.createAudioContext();
    this.context = context;

    const listener = context.listener;
    // Align listener orientation with the 2D canvas looking toward -Z (canvas up)
    // and +Y vertical above the XZ plane, so forward x up = (+1, 0, 0) puts
    // canvas +X on the listener's right ear and -X on the left ear.
    if (listener.forwardX && listener.forwardY && listener.forwardZ && listener.upX && listener.upY && listener.upZ) {
      listener.forwardX.value = 0;
      listener.forwardY.value = 0;
      listener.forwardZ.value = -1;
      listener.upX.value = 0;
      listener.upY.value = 1;
      listener.upZ.value = 0;
    } else {
      listener.setOrientation(0, 0, -1, 0, 1, 0);
    }

    // Seed initial listener XZ coordinates immediately without sweeping from origin.
    if (listener.positionX && listener.positionY && listener.positionZ) {
      listener.positionX.value = this.listenerPosition.x;
      listener.positionY.value = 0;
      listener.positionZ.value = this.listenerPosition.y;
    } else {
      listener.setPosition(this.listenerPosition.x, 0, this.listenerPosition.y);
    }

    return context;
  }
}

/** Shared singleton spatial audio engine wired into LiveKit and the canvas viewport. */
export const spatialAudioEngine = new SpatialAudioEngine();
