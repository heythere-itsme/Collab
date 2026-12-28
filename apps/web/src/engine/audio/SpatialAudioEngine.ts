/**
 * @fileoverview Coordinates the shared Web Audio `AudioContext`, listener XZ
 * orientation/position, and active `PeerAudioGraph` instances for all remote
 * LiveKit audio tracks.
 * @module @collab/web/engine/audio/SpatialAudioEngine
 * @see Step 2.1 — 3D HRTF PannerNode spatial audio engine
 * @see Step 2.2 — Tiled JSON parser, AABB wall-sliding collisions, and private zones
 * @see Step 2.3 — 2D raycast wall occlusion with BiquadFilterNode
 * @see Step 2.4 — Manifest-driven sprites, exponential damping, and VAD rings
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 * @see Step 3.2 — AudioContext autoplay recovery, ICE restarts, and ghost cleanup
 * @see Step 4.2 — Safari/Firefox PannerNode quirks and WAI-ARIA keyboard navigation
 * @see F1.5 — Video-call spatial bypass, deafen, and per-peer volume sliders
 */

/** Extended AudioContext state including iOS Safari's non-standard `'interrupted'`. */
export type ExtendedAudioContextState = AudioContextState | 'interrupted';

/** Listener invoked whenever the underlying `AudioContext` state changes. */
export type AudioStateListener = (state: ExtendedAudioContextState) => void;

import { PHYSICS_CONFIG } from '../../config/physics.config';
import { isLineOfSightOccluded } from '../physics/RaycastOcclusion';
import type { WorldRect } from '../physics/TiledMapParser';
import type { ZoneManager } from '../physics/ZoneManager';
import {
  OCCLUDED_GAIN_MULTIPLIER,
  PeerAudioGraph,
  POSITION_SMOOTHING_TIME_CONSTANT_S,
  type PeerAudioGraphFactories,
  type WorldPoint2D,
} from './PeerAudioGraph';
import { VadMeter, type VadSample } from './VadMeter';

const SILENT_VAD: VadSample = { rms: 0, fftEnergy: 0, level: 0, isSpeaking: false };

const LISTENER_ENTITY_ID = '__listener__';

/** Optional runtime factories for testing `SpatialAudioEngine` outside browsers. */
export interface SpatialAudioEngineOptions extends PeerAudioGraphFactories {
  readonly createAudioContext?: (() => AudioContext) | undefined;
}

/**
 * Creates a Web Audio `AudioContext`, guarding Safari/WebKit's legacy
 * `webkitAudioContext` constructor.
 */
export function createCrossBrowserAudioContext(
  win: { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext } =
    typeof window !== 'undefined'
      ? (window as unknown as {
          AudioContext?: typeof AudioContext;
          webkitAudioContext?: typeof AudioContext;
        })
      : {},
): AudioContext {
  // Step 4.2 [Safari/WebKit compat]: Older Safari/iOS WebKit builds expose only
  // `webkitAudioContext` rather than the standard unprefixed `AudioContext`.
  const Ctor = win.AudioContext ?? win.webkitAudioContext;
  if (!Ctor) {
    throw new Error('Web Audio API is not supported in this environment.');
  }
  return new Ctor();
}

/**
 * Applies 3D listener position on the XZ plane `(x, 0, y)` using `AudioParam`
 * smoothing where supported, or legacy `setPosition()` on older Safari/Firefox.
 */
export function applyListenerPosition(
  listener: AudioListener,
  x: number,
  y: number,
  currentTime: number,
  timeConstant: number,
  immediate: boolean,
): void {
  const compat = listener as AudioListener & {
    positionX?: AudioParam;
    positionY?: AudioParam;
    positionZ?: AudioParam;
    setPosition?: (px: number, py: number, pz: number) => void;
  };

  // Step 4.2 [Safari/Firefox compat]: Older Safari (<14.1) and Firefox builds
  // omit `AudioListener.positionX/Y/Z` AudioParams and expose `setPosition()`.
  if (compat.positionX && compat.positionY && compat.positionZ) {
    if (immediate) {
      compat.positionX.value = x;
      compat.positionY.value = 0;
      compat.positionZ.value = y;
    } else {
      compat.positionX.setTargetAtTime(x, currentTime, timeConstant);
      compat.positionY.setTargetAtTime(0, currentTime, timeConstant);
      compat.positionZ.setTargetAtTime(y, currentTime, timeConstant);
    }
    return;
  }

  if (typeof compat.setPosition === 'function') {
    compat.setPosition(x, 0, y);
  }
}

/**
 * Applies listener forward/up orientation vectors using modern `AudioParam`
 * properties where available, or legacy `setOrientation()` on older browsers.
 */
export function applyListenerOrientation(
  listener: AudioListener,
  forwardX: number,
  forwardY: number,
  forwardZ: number,
  upX: number,
  upY: number,
  upZ: number,
): void {
  const compat = listener as AudioListener & {
    forwardX?: AudioParam;
    forwardY?: AudioParam;
    forwardZ?: AudioParam;
    upX?: AudioParam;
    upY?: AudioParam;
    upZ?: AudioParam;
    setOrientation?: (
      fx: number,
      fy: number,
      fz: number,
      ux: number,
      uy: number,
      uz: number,
    ) => void;
  };

  // Step 4.2 [Safari/Firefox compat]: Feature-detect HRTF listener orientation
  // AudioParams before falling back to the deprecated `setOrientation()` method.
  if (
    compat.forwardX &&
    compat.forwardY &&
    compat.forwardZ &&
    compat.upX &&
    compat.upY &&
    compat.upZ
  ) {
    compat.forwardX.value = forwardX;
    compat.forwardY.value = forwardY;
    compat.forwardZ.value = forwardZ;
    compat.upX.value = upX;
    compat.upY.value = upY;
    compat.upZ.value = upZ;
    return;
  }

  if (typeof compat.setOrientation === 'function') {
    compat.setOrientation(forwardX, forwardY, forwardZ, upX, upY, upZ);
  }
}

function defaultCreateAudioContext(): AudioContext {
  return createCrossBrowserAudioContext();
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
  private contextStateListener: (() => void) | null = null;
  private readonly audioStateListeners = new Set<AudioStateListener>();
  private zoneManager: ZoneManager | null = null;
  private occlusionWalls: readonly WorldRect[] = [];
  private readonly peers = new Map<string, PeerAudioGraph>();
  private readonly peerPositions = new Map<string, WorldPoint2D>();
  private localSourceNode: MediaStreamAudioSourceNode | null = null;
  private localVadMeter: VadMeter | null = null;
  private localTrackId: string | null = null;
  private listenerPosition: WorldPoint2D = { x: 0, y: 0 };
  private listenerZone: string | null = null;
  private masterGain = 1;
  private deafened = false;
  private readonly peerVolumes = new Map<string, number>();
  private readonly videoCallPeerIds = new Set<string>();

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
   * Returns the current `AudioContext` state (including iOS Safari `'interrupted'`),
   * or `null` if no context has been created yet.
   */
  getContextState(): ExtendedAudioContextState | null {
    if (!this.context) {
      return null;
    }
    return this.context.state as ExtendedAudioContextState;
  }

  /**
   * Returns `true` when the active `AudioContext` is blocked by autoplay policy
   * (`'suspended'`) or interrupted by the OS (iOS Safari `'interrupted'`).
   */
  isAudioBlocked(): boolean {
    const state = this.getContextState();
    return state === 'suspended' || state === 'interrupted';
  }

  /**
   * Subscribes to `AudioContext` state transitions so UI banners can prompt
   * for a user gesture immediately when audio becomes suspended or interrupted.
   */
  onStateChange(listener: AudioStateListener): () => void {
    this.audioStateListeners.add(listener);
    if (this.context) {
      listener(this.context.state as ExtendedAudioContextState);
    }
    return () => {
      this.audioStateListeners.delete(listener);
    };
  }

  /**
   * Lazily creates the `AudioContext` and attempts to resume it if suspended
   * or interrupted (iOS Safari). Call during a user gesture to satisfy autoplay.
   */
  async unlock(): Promise<void> {
    const context = this.ensureContext();
    const state = context.state as ExtendedAudioContextState;
    if (state === 'suspended' || state === 'interrupted') {
      await context.resume();
    }
    this.emitAudioState(context.state as ExtendedAudioContextState);
  }

  private emitAudioState(state: ExtendedAudioContextState): void {
    for (const listener of this.audioStateListeners) {
      listener(state);
    }
  }

  /**
   * Configures the wall AABBs used for 2D line-of-sight occlusion raycasts.
   */
  setOcclusionWalls(walls: readonly WorldRect[] | null): void {
    this.occlusionWalls = walls ?? [];
    // Keep bypassed video-call peer panners locked at listener origin so moving
    // around the minimap during a call never pans their voices off-center.
    for (const peerId of this.videoCallPeerIds) {
      const graph = this.peers.get(peerId);
      if (graph) {
        graph.setSpatialBypass(true, this.listenerPosition);
      }
    }

    this.applyAllPeerAudioStates();
  }

  /**
   * Attaches a `ZoneManager` so private-zone isolation smoothly ramps outside
   * peers' `GainNode`s to `0` (and back to `1` when matching the listener zone).
   */
  attachZoneManager(zoneManager: ZoneManager | null): void {
    this.zoneManager = zoneManager;
    if (this.zoneManager) {
      this.listenerZone = this.zoneManager.updateEntityPosition(
        LISTENER_ENTITY_ID,
        this.listenerPosition,
      );
      for (const [peerId, pos] of this.peerPositions) {
        this.zoneManager.updateEntityPosition(peerId, pos);
      }
    } else {
      this.listenerZone = null;
    }
    // Keep bypassed video-call peer panners locked at listener origin so moving
    // around the minimap during a call never pans their voices off-center.
    for (const peerId of this.videoCallPeerIds) {
      const graph = this.peers.get(peerId);
      if (graph) {
        graph.setSpatialBypass(true, this.listenerPosition);
      }
    }

    this.applyAllPeerAudioStates();
  }

  /**
   * Returns the listener's current stabilized private zone name (or `null` for open floor).
   */
  getListenerZone(): string | null {
    return this.listenerZone;
  }

  /**
   * Returns a remote peer's current stabilized private zone name (or `null` for open floor).
   */
  getPeerZone(peerId: string): string | null {
    return this.zoneManager?.getActiveZone(peerId) ?? null;
  }

  /**
   * Re-evaluates debounced zone transitions even while avatars stand stationary,
   * smoothly ramping affected `GainNode`s when a zone change commits.
   */
  refreshZoneIsolation(): string | null {
    if (!this.zoneManager) {
      return null;
    }

    const nextListenerZone = this.zoneManager.updateEntityPosition(
      LISTENER_ENTITY_ID,
      this.listenerPosition,
    );
    let changed = nextListenerZone !== this.listenerZone;
    this.listenerZone = nextListenerZone;

    for (const [peerId, pos] of this.peerPositions) {
      const prev = this.zoneManager.getActiveZone(peerId);
      const next = this.zoneManager.updateEntityPosition(peerId, pos);
      if (prev !== next) {
        changed = true;
      }
    }

    if (changed) {
      this.applyAllPeerAudioStates();
    }

    return this.listenerZone;
  }

  /**
   * Enables or disables global deafening (mutes all incoming room audio smoothly).
   */
  setDeafened(deafened: boolean): void {
    this.deafened = deafened;
    this.applyAllPeerAudioStates();
  }

  /**
   * Sets an individual peer's output volume multiplier (`0..2`) for the video-call
   * per-peer volume slider.
   */
  setPeerVolume(peerId: string, volume: number): void {
    const clamped = Math.min(2, Math.max(0, volume));
    this.peerVolumes.set(peerId, clamped);
    const graph = this.peers.get(peerId);
    if (!graph) return;
    const pos = this.peerPositions.get(peerId) ?? { x: 0, y: 0 };
    graph.setGain(this.computePeerAudioState(peerId, pos).targetGain);
  }

  /**
   * Bypasses 2D HRTF spatialization and wall occlusion for the given video-call
   * peer IDs (centering them crisp at 20kHz), restoring full spatialization
   * immediately when cleared on leaving the call.
   */
  setVideoCallPeers(peerIds: readonly string[]): void {
    this.videoCallPeerIds.clear();
    for (const id of peerIds) {
      this.videoCallPeerIds.add(id);
    }

    for (const [peerId, graph] of this.peers) {
      const bypassed = this.videoCallPeerIds.has(peerId);
      graph.setSpatialBypass(bypassed, this.listenerPosition);
      if (!bypassed) {
        const pos = this.peerPositions.get(peerId) ?? { x: 0, y: 0 };
        const state = this.computePeerAudioState(peerId, pos);
        graph.updateTransform(pos, state.targetGain, state.occluded);
      }
    }
    this.applyAllPeerAudioStates();
  }

  /**
   * Updates the local listener's 2D canvas coordinate, mapped to Web Audio
   * `(x, 0, y)`, and refreshes distance + private-zone gains for all peers.
   */
  setListenerPosition(x: number, y: number): void {
    this.listenerPosition = { x, y };
    if (this.zoneManager) {
      this.listenerZone = this.zoneManager.updateEntityPosition(
        LISTENER_ENTITY_ID,
        this.listenerPosition,
      );
    }

    if (!this.context) {
      return;
    }

    const listener = this.context.listener;
    // 2D -> 3D XZ plane mapping: canvas (x, y) -> Web Audio listener (x, 0, y).
    // Uses `setTargetAtTime()` when AudioParams exist, or `setPosition()` fallback.
    applyListenerPosition(
      listener,
      x,
      y,
      this.context.currentTime,
      POSITION_SMOOTHING_TIME_CONSTANT_S,
      false,
    );

    // Keep bypassed video-call peer panners locked at listener origin so moving
    // around the minimap during a call never pans their voices off-center.
    for (const peerId of this.videoCallPeerIds) {
      const graph = this.peers.get(peerId);
      if (graph) {
        graph.setSpatialBypass(true, this.listenerPosition);
      }
    }

    this.applyAllPeerAudioStates();
  }

  /**
   * Updates a remote peer's 2D world position `(x, y)` and smoothly steers its
   * `PannerNode` on the XZ plane `(x, 0, y)`, occlusion filter, and gain.
   */
  setPeerPosition(peerId: string, x: number, y: number): void {
    const nextPos: WorldPoint2D = { x, y };
    this.peerPositions.set(peerId, nextPos);
    if (this.zoneManager) {
      this.zoneManager.updateEntityPosition(peerId, nextPos);
    }

    const graph = this.peers.get(peerId);
    if (!graph) {
      return;
    }

    const state = this.computePeerAudioState(peerId, nextPos);
    graph.updateTransform(nextPos, state.targetGain, state.occluded);
  }

  /**
   * Smoothly sets the global output gain multiplier (e.g. deafen or volume slider).
   */
  setMasterGain(gain: number): void {
    this.masterGain = Math.max(0, gain);
    // Keep bypassed video-call peer panners locked at listener origin so moving
    // around the minimap during a call never pans their voices off-center.
    for (const peerId of this.videoCallPeerIds) {
      const graph = this.peers.get(peerId);
      if (graph) {
        graph.setSpatialBypass(true, this.listenerPosition);
      }
    }

    this.applyAllPeerAudioStates();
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
    if (this.zoneManager) {
      this.zoneManager.updateEntityPosition(peerId, initialPos);
    }
    const initialState = this.computePeerAudioState(peerId, initialPos);
    const bypassed = this.videoCallPeerIds.has(peerId);

    const graph = new PeerAudioGraph({
      peerId,
      track,
      context,
      destination: context.destination,
      initialPosition: bypassed ? this.listenerPosition : initialPos,
      initialDistanceGain: initialState.targetGain,
      initialOccluded: bypassed ? false : initialState.occluded,
      factories: this.factories,
    });
    if (bypassed) {
      graph.setSpatialBypass(true, this.listenerPosition);
    }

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
   * Disposes a peer's audio graph and forgets its cached position and zone state.
   */
  removePeer(peerId: string): void {
    this.detachPeerTrack(peerId);
    this.peerPositions.delete(peerId);
    this.zoneManager?.removeEntity(peerId);
  }

  /**
   * Routes output to a specific speaker device when supported by the browser's
   * `AudioContext.setSinkId` implementation. Safely no-ops otherwise.
   */
  async setSinkId(deviceId: string): Promise<boolean> {
    if (!deviceId) {
      return false;
    }
    const ctx = this.ensureContext() as AudioContext & {
      setSinkId?: (sinkId: string) => Promise<void>;
    };
    if (typeof ctx.setSinkId !== 'function') {
      return false;
    }
    await ctx.setSinkId(deviceId);
    return true;
  }

  /**
   * Disposes all peer graphs and clears cached peer positions while keeping the
   * unlocked `AudioContext` reusable for subsequent room joins.
   */
  clearPeers(): void {
    for (const peerId of this.peerPositions.keys()) {
      this.zoneManager?.removeEntity(peerId);
    }
    for (const graph of this.peers.values()) {
      graph.dispose();
    }
    this.peers.clear();
    this.peerPositions.clear();
  }

  private computePeerAudioState(
    peerId: string,
    peerPos: WorldPoint2D,
  ): { readonly targetGain: number; readonly occluded: boolean | undefined } {
    if (this.deafened || this.masterGain === 0) {
      return { targetGain: 0, occluded: undefined };
    }

    const peerVolume = this.peerVolumes.get(peerId) ?? 1;

    // WHY: Peers inside the active Discord-style video call bypass 2D distance,
    // wall occlusion, and panning so voices remain crisp and centered at 20kHz.
    if (this.videoCallPeerIds.has(peerId)) {
      return {
        targetGain: this.masterGain * peerVolume,
        occluded: false,
      };
    }

    const distanceGain = computeCutoffGain(this.listenerPosition, peerPos);
    const zoneGain = this.zoneManager
      ? this.zoneManager.getIsolationGain(
          this.listenerZone,
          this.zoneManager.getActiveZone(peerId),
        )
      : 1;

    if (distanceGain === 0 || zoneGain === 0) {
      return { targetGain: 0, occluded: undefined };
    }

    if (this.occlusionWalls.length === 0) {
      return {
        targetGain: distanceGain * zoneGain * this.masterGain * peerVolume,
        occluded: false,
      };
    }

    const occluded = isLineOfSightOccluded(this.listenerPosition, peerPos, this.occlusionWalls);
    const occlusionGain = occluded ? OCCLUDED_GAIN_MULTIPLIER : 1;

    return {
      targetGain: distanceGain * zoneGain * this.masterGain * peerVolume * occlusionGain,
      occluded,
    };
  }

  private applyAllPeerAudioStates(): void {
    for (const [peerId, graph] of this.peers) {
      const peerPos = this.peerPositions.get(peerId) ?? { x: 0, y: 0 };
      const state = this.computePeerAudioState(peerId, peerPos);
      if (state.occluded !== undefined) {
        graph.setOccluded(state.occluded);
      }
      graph.setGain(state.targetGain);
    }
  }

  /**
   * Attaches the local microphone track to a silent `AnalyserNode` side-tap
   * (never routed to `destination` to prevent local echo/feedback).
   */
  attachLocalTrack(track: MediaStreamTrack): void {
    if (this.localTrackId === track.id && this.localVadMeter) {
      return;
    }
    this.detachLocalTrack();

    const context = this.ensureContext();
    const createStream =
      this.factories.createMediaStream ?? ((t: MediaStreamTrack) => new MediaStream([t]));
    const stream = createStream(track);
    const source = context.createMediaStreamSource(stream);
    const meter = new VadMeter(context);
    source.connect(meter.node);

    this.localSourceNode = source;
    this.localVadMeter = meter;
    this.localTrackId = track.id;
  }

  /**
   * Disconnects the local microphone VAD side-tap.
   */
  detachLocalTrack(): void {
    if (this.localSourceNode) {
      this.localSourceNode.disconnect();
      this.localSourceNode = null;
    }
    if (this.localVadMeter) {
      this.localVadMeter.dispose();
      this.localVadMeter = null;
    }
    this.localTrackId = null;
  }

  /**
   * Returns the latest VAD reading for the local avatar microphone.
   */
  sampleLocalVad(): VadSample {
    return this.localVadMeter ? this.localVadMeter.sample() : SILENT_VAD;
  }

  /**
   * Returns the latest VAD reading for a remote peer's audio track.
   */
  samplePeerVad(peerId: string): VadSample {
    const graph = this.peers.get(peerId);
    return graph ? graph.sampleVad() : SILENT_VAD;
  }

  /**
   * Fully tears down all peer audio graphs and closes the underlying `AudioContext`.
   */
  async dispose(): Promise<void> {
    this.detachLocalTrack();
    this.clearPeers();

    if (this.context) {
      const ctx = this.context;
      if (this.contextStateListener && typeof ctx.removeEventListener === 'function') {
        ctx.removeEventListener('statechange', this.contextStateListener);
      }
      this.contextStateListener = null;
      this.context = null;
      await ctx.close();
      this.emitAudioState('closed');
    }
  }

  private ensureContext(): AudioContext {
    if (this.context) {
      return this.context;
    }

    const context = this.createAudioContext();
    this.context = context;

    // Track browser autoplay suspension and iOS Safari `'interrupted'` events
    // (e.g. phone calls, Siri, background tab switches).
    this.contextStateListener = () => {
      this.emitAudioState(context.state as ExtendedAudioContextState);
    };
    if (typeof context.addEventListener === 'function') {
      context.addEventListener('statechange', this.contextStateListener);
    }
    this.emitAudioState(context.state as ExtendedAudioContextState);

    const listener = context.listener;
    // Align listener orientation with the 2D canvas looking toward -Z (canvas up)
    // and +Y vertical above the XZ plane, so forward x up = (+1, 0, 0) puts
    // canvas +X on the listener's right ear and -X on the left ear.
    applyListenerOrientation(listener, 0, 0, -1, 0, 1, 0);

    // Seed initial listener XZ coordinates immediately without sweeping from origin.
    applyListenerPosition(
      listener,
      this.listenerPosition.x,
      this.listenerPosition.y,
      context.currentTime,
      POSITION_SMOOTHING_TIME_CONSTANT_S,
      true,
    );

    return context;
  }
}

/** Shared singleton spatial audio engine wired into LiveKit and the canvas viewport. */
export const spatialAudioEngine = new SpatialAudioEngine();
