/**
 * @fileoverview Encapsulates the per-peer Web Audio spatialization graph:
 * `MediaStreamAudioSourceNode -> PannerNode (HRTF, inverse) -> GainNode -> destination`.
 * Includes the Chromium muted-`<audio>` workaround, XZ coordinate mapping,
 * `setTargetAtTime` smoothing to prevent zipper clicks, and full node disposal.
 * @module @collab/web/engine/audio/PeerAudioGraph
 * @see Step 2.1 — 3D HRTF PannerNode spatial audio engine
 */

import { PHYSICS_CONFIG } from '../../config/physics.config';

/** Exponential smoothing time constant for panner position updates (unit: seconds). */
export const POSITION_SMOOTHING_TIME_CONSTANT_S = 0.03;

/** Exponential smoothing time constant for gain changes and cutoffs (unit: seconds). */
export const GAIN_SMOOTHING_TIME_CONSTANT_S = 0.04;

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
  private readonly pannerNode: PannerNode;
  private readonly gainNode: GainNode;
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

    this.pannerNode = this.context.createPanner();
    this.pannerNode.panningModel = 'HRTF';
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
    this.pannerNode.positionX.value = options.initialPosition.x;
    this.pannerNode.positionY.value = 0;
    this.pannerNode.positionZ.value = options.initialPosition.y;

    // Graph topology: MediaStreamAudioSourceNode -> PannerNode -> GainNode -> destination
    this.sourceNode.connect(this.pannerNode);
    this.pannerNode.connect(this.gainNode);
    this.gainNode.connect(options.destination);
  }

  /**
   * Smoothly updates the peer's 3D panner position on the XZ plane `(x, 0, y)`
   * and target attenuation gain.
   */
  updateTransform(position: WorldPoint2D, targetGain: number): void {
    if (this.disposed) {
      return;
    }

    const now = this.context.currentTime;

    // XZ plane mapping: canvas (x, y) -> Web Audio (x, 0, y).
    // Smoothing with `setTargetAtTime()` avoids abrupt step changes that cause
    // audible zipper noise / clicking when 20Hz position packets arrive.
    this.pannerNode.positionX.setTargetAtTime(
      position.x,
      now,
      POSITION_SMOOTHING_TIME_CONSTANT_S,
    );
    this.pannerNode.positionY.setTargetAtTime(0, now, POSITION_SMOOTHING_TIME_CONSTANT_S);
    this.pannerNode.positionZ.setTargetAtTime(
      position.y,
      now,
      POSITION_SMOOTHING_TIME_CONSTANT_S,
    );

    this.setGain(targetGain);
  }

  /**
   * Smoothly transitions the peer's output `GainNode` value to prevent clicks.
   */
  setGain(targetGain: number): void {
    if (this.disposed) {
      return;
    }

    const clamped = Math.max(0, targetGain);
    // `setTargetAtTime()` ramps gain exponentially instead of stepping instantaneously,
    // preventing zipper clicks during distance cutoffs or volume changes.
    this.gainNode.gain.setTargetAtTime(
      clamped,
      this.context.currentTime,
      GAIN_SMOOTHING_TIME_CONSTANT_S,
    );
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
    this.pannerNode.disconnect();
    this.gainNode.disconnect();

    if (this.audioElement) {
      this.audioElement.pause();
      this.audioElement.srcObject = null;
      this.audioElement.remove();
    }
  }
}
