/**
 * @fileoverview Encapsulates the per-peer Web Audio spatialization graph:
 * `MediaStreamAudioSourceNode -> BiquadFilterNode (lowpass) -> PannerNode (HRTF, inverse) -> GainNode -> destination`.
 * Includes the Chromium muted-`<audio>` workaround, XZ coordinate mapping,
 * wall-occlusion frequency ramping, `setTargetAtTime` smoothing, and full node disposal.
 * @module @collab/web/engine/audio/PeerAudioGraph
 * @see Step 2.1 — 3D HRTF PannerNode spatial audio engine
 * @see Step 2.3 — 2D raycast wall occlusion with BiquadFilterNode
 * @see Step 2.4 — Manifest-driven sprites, exponential damping, and VAD rings
 * @see Step 4.2 — Safari/Firefox PannerNode quirks and WAI-ARIA keyboard navigation
 * @see F1.5 — Discord-style video call spatial-audio bypass handoff
 */

import { PHYSICS_CONFIG } from '../../config/physics.config';
import { VadMeter, type VadSample } from './VadMeter';

/** Exponential smoothing time constant for panner position updates (unit: seconds). */
export const POSITION_SMOOTHING_TIME_CONSTANT_S = 0.03;

/** Exponential smoothing time constant for gain changes and cutoffs (unit: seconds). */
export const GAIN_SMOOTHING_TIME_CONSTANT_S = 0.04;

/** Exponential smoothing time constant for lowpass occlusion filter sweeps (unit: seconds). */
export const OCCLUSION_FREQ_TIME_CONSTANT_S = 0.06;

/** Lowpass cutoff frequency when line-of-sight is clear (unit: Hz). */
export const CLEAR_CUTOFF_FREQ_HZ = 20000;

/** Lowpass cutoff frequency when occluded by a wall (unit: Hz). */
export const OCCLUDED_CUTOFF_FREQ_HZ = 600;

/** Minimum safe cutoff frequency clamping away from 0 Hz / invalid values (unit: Hz). */
const MIN_SAFE_FREQ_HZ = 20;

/** Gain multiplier applied alongside lowpass filtering when occluded by a wall (unit: dimensionless ratio). */
export const OCCLUDED_GAIN_MULTIPLIER = 0.65;

/** 2D world-space coordinate point from the canvas stage (unit: pixels). */
export interface WorldPoint2D {
  readonly x: number;
  readonly y: number;
}

/** Injectable factory helpers enabling deterministic unit tests without a browser DOM. */
export interface PeerAudioGraphFactories {
  readonly createMediaStream?: ((track: MediaStreamTrack) => MediaStream) | undefined;
  readonly createAudioElement?: (() => HTMLAudioElement) | undefined;
}

/** Initial construction options for a single remote peer audio graph. */
export interface PeerAudioGraphOptions {
  readonly peerId: string;
  readonly track: MediaStreamTrack;
  readonly context: AudioContext;
  readonly destination: AudioNode;
  readonly initialPosition: WorldPoint2D;
  readonly initialDistanceGain: number;
  readonly initialOccluded?: boolean | undefined;
  readonly factories?: PeerAudioGraphFactories | undefined;
}

function defaultCreateMediaStream(track: MediaStreamTrack): MediaStream {
  return new MediaStream([track]);
}

function defaultCreateAudioElement(): HTMLAudioElement {
  return document.createElement('audio');
}

/**
 * Owns the Web Audio nodes and hidden muted `<audio>` element for one remote
 * participant's LiveKit audio track.
 */
export class PeerAudioGraph {
  readonly peerId: string;
  readonly trackId: string;

  private readonly context: AudioContext;
  private readonly stream: MediaStream;
  private readonly audioElement: HTMLAudioElement | null;
  private readonly sourceNode: MediaStreamAudioSourceNode;
  private readonly vadMeter: VadMeter;
  private readonly filterNode: BiquadFilterNode;
  private readonly pannerNode: PannerNode;
  private readonly gainNode: GainNode;
  private occluded: boolean;
  private spatialBypassed = false;
  private disposed = false;

  constructor(options: PeerAudioGraphOptions) {
    this.peerId = options.peerId;
    this.trackId = options.track.id;
    this.context = options.context;

    const createMediaStream = options.factories?.createMediaStream ?? defaultCreateMediaStream;
    const createAudioElement = options.factories?.createAudioElement ?? defaultCreateAudioElement;

    this.stream = createMediaStream(options.track);

    // Chromium WebRTC workaround:
    // In Chromium/Blink, a remote WebRTC `MediaStreamTrack` passed straight to
    // `AudioContext.createMediaStreamSource()` produces silence unless the
    // `MediaStream` is also attached to a playing `HTMLAudioElement`. Keeping
    // the element muted (`muted = true`) ensures Chromium pulls and decodes RTP
    // audio frames into Web Audio without outputting duplicate unspatialized sound.
    this.audioElement = createAudioElement();
    this.audioElement.muted = true;
    this.audioElement.autoplay = true;
    this.audioElement.setAttribute('playsinline', '');
    this.audioElement.srcObject = this.stream;
    this.audioElement.setAttribute('data-spatial-peer', this.peerId);
    this.audioElement.style.display = 'none';
    if (typeof document !== 'undefined' && document.body && this.audioElement.parentNode === null) {
      document.body.appendChild(this.audioElement);
    }
    const playPromise = this.audioElement.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      void playPromise.catch(() => {
        // Ignore autoplay rejection; `SpatialAudioEngine.unlock()` resumes on gesture.
      });
    }

    this.sourceNode = this.context.createMediaStreamSource(this.stream);

    // Side-tap the raw peer source into a dedicated AnalyserNode for VAD rings.
    // Never connect the analyser to `destination` (avoids bypassing spatialization).
    this.vadMeter = new VadMeter(this.context);
    this.sourceNode.connect(this.vadMeter.node);

    this.occluded = options.initialOccluded ?? false;
    this.filterNode = this.context.createBiquadFilter();
    this.filterNode.type = 'lowpass';
    // Flat Butterworth resonance avoids artificial peaking when sweeping cutoff.
    this.filterNode.Q.value = Math.SQRT1_2;
    this.filterNode.frequency.value = this.occluded
      ? OCCLUDED_CUTOFF_FREQ_HZ
      : CLEAR_CUTOFF_FREQ_HZ;

    this.pannerNode = this.context.createPanner();
    // Step 4.2 [Safari/WebKit compat]: Some restricted WebKit builds throw when
    // assigning `'HRTF'`; fall back to `'equalpower'` instead of crashing audio.
    try {
      this.pannerNode.panningModel = 'HRTF';
    } catch {
      this.pannerNode.panningModel = 'equalpower';
    }
    this.pannerNode.distanceModel = 'inverse';
    // Strictly sourced from `physics.config.ts` so audio falloff matches world units (pixels).
    this.pannerNode.refDistance = PHYSICS_CONFIG.refDistance;
    this.pannerNode.maxDistance = PHYSICS_CONFIG.maxDistance;
    this.pannerNode.rolloffFactor = PHYSICS_CONFIG.rolloffFactor;

    this.gainNode = this.context.createGain();
    this.gainNode.gain.value = options.initialDistanceGain;

    // 2D -> 3D XZ plane mapping:
    // Canvas (x, y) maps to Web Audio (x, 0, y) so horizontal screen movement
    // stays on the listener's left/right X axis, vertical screen movement maps
    // to front/back Z depth, and vertical elevation Y remains locked at 0.
    // Step 4.2 [Safari/Firefox compat]: Feature-detect modern `AudioParam`
    // axes (`positionX/Y/Z`) and fall back to legacy `setPosition(x, 0, y)`.
    this.applyPannerPosition(options.initialPosition.x, options.initialPosition.y, true);

    // Graph topology:
    // MediaStreamAudioSourceNode -> BiquadFilterNode (lowpass) -> PannerNode -> GainNode -> destination
    this.sourceNode.connect(this.filterNode);
    this.filterNode.connect(this.pannerNode);
    this.pannerNode.connect(this.gainNode);
    this.gainNode.connect(options.destination);
  }

  /**
   * Switches between full 3D HRTF spatialization and crisp centered video-call
   * audio (opens `BiquadFilterNode` to 20kHz and removes panning offset).
   */
  setSpatialBypass(bypassed: boolean, listenerPosition: WorldPoint2D): void {
    if (this.disposed || this.spatialBypassed === bypassed) {
      return;
    }
    this.spatialBypassed = bypassed;
    if (bypassed) {
      this.applyPannerPosition(listenerPosition.x, listenerPosition.y, false);
      this.setOccluded(false);
    }
  }

  /**
   * Returns `true` when this peer's spatial panning is currently bypassed for a video call.
   */
  isSpatialBypassed(): boolean {
    return this.spatialBypassed;
  }

  /**
   * Smoothly updates the peer's 3D panner position on the XZ plane `(x, 0, y)`,
   * target attenuation gain, and optional wall-occlusion filter cutoff.
   */
  updateTransform(position: WorldPoint2D, targetGain: number, occluded?: boolean): void {
    if (this.disposed) {
      return;
    }

    // XZ plane mapping: canvas (x, y) -> Web Audio (x, 0, y).
    // Smoothing with `setTargetAtTime()` avoids abrupt step changes that cause
    // audible zipper noise / clicking when 20Hz position packets arrive.
    // WHY: Video-call peers bypass 2D HRTF offset so their voices stay centered.
    if (!this.spatialBypassed) {
      this.applyPannerPosition(position.x, position.y, false);
      if (occluded !== undefined) {
        this.setOccluded(occluded);
      }
    } else {
      this.setOccluded(false);
    }

    this.setGain(targetGain);
  }

  private applyPannerPosition(x: number, y: number, immediate: boolean): void {
    const panner = this.pannerNode as PannerNode & {
      positionX?: AudioParam;
      positionY?: AudioParam;
      positionZ?: AudioParam;
      setPosition?: (px: number, py: number, pz: number) => void;
    };

    // Step 4.2 [Safari/Firefox compat]: Prefer AudioParam axes with exponential
    // smoothing when available; otherwise fall back to legacy `setPosition()`.
    if (panner.positionX && panner.positionY && panner.positionZ) {
      if (immediate) {
        panner.positionX.value = x;
        panner.positionY.value = 0;
        panner.positionZ.value = y;
      } else {
        const now = this.context.currentTime;
        panner.positionX.setTargetAtTime(x, now, POSITION_SMOOTHING_TIME_CONSTANT_S);
        panner.positionY.setTargetAtTime(0, now, POSITION_SMOOTHING_TIME_CONSTANT_S);
        panner.positionZ.setTargetAtTime(y, now, POSITION_SMOOTHING_TIME_CONSTANT_S);
      }
      return;
    }

    if (typeof panner.setPosition === 'function') {
      panner.setPosition(x, 0, y);
    }
  }

  /**
   * Smoothly ramps the lowpass filter cutoff between muffled (600 Hz) and clear
   * (20000 Hz) using `setTargetAtTime()`.
   */
  setOccluded(occluded: boolean): void {
    if (this.disposed || this.occluded === occluded) {
      return;
    }

    this.occluded = occluded;
    const rawTargetHz = occluded ? OCCLUDED_CUTOFF_FREQ_HZ : CLEAR_CUTOFF_FREQ_HZ;
    const safeTargetHz = Math.min(Math.max(rawTargetHz, MIN_SAFE_FREQ_HZ), CLEAR_CUTOFF_FREQ_HZ);

    // Frequency ramping:
    // Use `setTargetAtTime()` instead of `exponentialRampToValueAtTime()` (which
    // throws or produces NaN when ramping to 0 Hz and conflicts with mid-flight
    // reversals). Exponential approach yields smooth, click-free crisp <-> muffled sweeps.
    this.filterNode.frequency.setTargetAtTime(
      safeTargetHz,
      this.context.currentTime,
      OCCLUSION_FREQ_TIME_CONSTANT_S,
    );
  }

  /**
   * Smoothly transitions the peer's output `GainNode` value to prevent clicks.
   */
  setGain(targetGain: number): void {
    if (this.disposed) {
      return;
    }

    const clamped = Number.isFinite(targetGain) ? Math.max(0, targetGain) : 0;
    // `setTargetAtTime()` ramps gain exponentially instead of stepping instantaneously,
    // preventing zipper clicks during distance cutoffs or volume changes.
    this.gainNode.gain.setTargetAtTime(
      clamped,
      this.context.currentTime,
      GAIN_SMOOTHING_TIME_CONSTANT_S,
    );
  }

  /**
   * Samples this peer's pre-allocated VAD analyser buffer for speaking-ring rendering.
   */
  sampleVad(): VadSample {
    return this.vadMeter.sample();
  }

  /**
   * Disconnects every Web Audio node and tears down the hidden muted `<audio>`
   * element so the browser can garbage-collect all media and DSP resources.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.sourceNode.disconnect();
    this.vadMeter.dispose();
    this.filterNode.disconnect();
    this.pannerNode.disconnect();
    this.gainNode.disconnect();

    if (this.audioElement) {
      this.audioElement.pause();
      this.audioElement.srcObject = null;
      this.audioElement.remove();
    }
  }
}
