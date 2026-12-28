/**
 * @fileoverview Voice Activity Detection (VAD) meter built on Web Audio
 * `AnalyserNode` using RMS and FFT thresholds with pre-allocated `Uint8Array`
 * buffers to avoid per-frame garbage collection inside 60fps render loops.
 * @module @collab/web/engine/audio/VadMeter
 * @see Step 2.4 — Manifest-driven sprites, exponential damping, and VAD rings
 */

/** FFT window size for the `AnalyserNode` (unit: samples; must be power of 2). */
export const VAD_FFT_SIZE = 256;

/** Temporal smoothing factor for analyser bins (unit: dimensionless 0..1). */
export const VAD_SMOOTHING_TIME_CONSTANT = 0.6;

/** RMS threshold to transition into the speaking state (unit: normalized amplitude 0..1). */
export const VAD_SPEAK_RMS_THRESHOLD = 0.045;

/** Lower RMS threshold to exit speaking state for flicker-free hysteresis (unit: normalized 0..1). */
export const VAD_SILENCE_RMS_THRESHOLD = 0.028;

/** Mean FFT bin energy threshold supporting speech detection (unit: normalized 0..1). */
export const VAD_SPEAK_FFT_THRESHOLD = 0.08;

/** Snapshot produced by sampling a `VadMeter` on a render tick. */
export interface VadSample {
  readonly rms: number;
  readonly fftEnergy: number;
  readonly level: number;
  readonly isSpeaking: boolean;
}

/**
 * Computes normalized RMS amplitude from unsigned 8-bit PCM time-domain samples
 * (`128` represents silence / zero crossing) and normalized mean energy from
 * unsigned 8-bit FFT magnitude bins (`0..255`).
 */
export function computeRmsAndFftEnergy(
  timeDomainSamples: Uint8Array<ArrayBuffer>,
  frequencyBins: Uint8Array<ArrayBuffer>,
): { readonly rms: number; readonly fftEnergy: number } {
  let sumSq = 0;
  const timeLen = timeDomainSamples.length;
  for (let i = 0; i < timeLen; i += 1) {
    const sample = timeDomainSamples[i] ?? 128;
    const centered = (sample - 128) / 128;
    sumSq += centered * centered;
  }
  const rms = timeLen > 0 ? Math.sqrt(sumSq / timeLen) : 0;

  let freqSum = 0;
  const freqLen = frequencyBins.length;
  for (let i = 0; i < freqLen; i += 1) {
    freqSum += (frequencyBins[i] ?? 0) / 255;
  }
  const fftEnergy = freqLen > 0 ? freqSum / freqLen : 0;

  return { rms, fftEnergy };
}

/**
 * Wraps a Web Audio `AnalyserNode` side-tap and exposes GC-free per-frame VAD
 * readings for avatar speaking rings.
 */
export class VadMeter {
  readonly node: AnalyserNode;

  // Pre-allocated typed-array buffers:
  // `sample()` runs inside Pixi's 60fps+ ticker loop for every active avatar.
  // Reusing fixed `Uint8Array` instances allocated once here eliminates
  // per-frame heap churn and prevents garbage-collection micro-stutters.
  private readonly timeDomainBuffer: Uint8Array<ArrayBuffer>;
  private readonly frequencyBuffer: Uint8Array<ArrayBuffer>;

  private speaking = false;
  private disposed = false;

  constructor(context: AudioContext) {
    this.node = context.createAnalyser();
    this.node.fftSize = VAD_FFT_SIZE;
    this.node.smoothingTimeConstant = VAD_SMOOTHING_TIME_CONSTANT;

    this.timeDomainBuffer = new Uint8Array(new ArrayBuffer(this.node.fftSize));
    this.frequencyBuffer = new Uint8Array(new ArrayBuffer(this.node.frequencyBinCount));
  }

  /**
   * Samples the current RMS and FFT levels using the pre-allocated buffers.
   */
  sample(): VadSample {
    if (this.disposed) {
      return { rms: 0, fftEnergy: 0, level: 0, isSpeaking: false };
    }

    this.node.getByteTimeDomainData(this.timeDomainBuffer);
    this.node.getByteFrequencyData(this.frequencyBuffer);

    const { rms, fftEnergy } = computeRmsAndFftEnergy(this.timeDomainBuffer, this.frequencyBuffer);

    if (this.speaking) {
      if (rms < VAD_SILENCE_RMS_THRESHOLD && fftEnergy < VAD_SPEAK_FFT_THRESHOLD * 0.75) {
        this.speaking = false;
      }
    } else if (rms >= VAD_SPEAK_RMS_THRESHOLD || fftEnergy >= VAD_SPEAK_FFT_THRESHOLD) {
      this.speaking = true;
    }

    const level = Math.min(1, Math.max(rms / 0.25, fftEnergy / 0.5));
    return {
      rms,
      fftEnergy,
      level,
      isSpeaking: this.speaking,
    };
  }

  /**
   * Disconnects the analyser side-tap so Web Audio can reclaim its resources.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.speaking = false;
    this.node.disconnect();
  }
}
