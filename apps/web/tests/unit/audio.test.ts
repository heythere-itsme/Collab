/**
 * @fileoverview Vitest unit test suite covering spatial audio invariants:
 * - Full graph topology: `source -> filter (lowpass) -> panner (HRTF, inverse) -> gain -> destination`
 *   plus silent `analyser` side-tap never routed to `destination`.
 * - `physics.config.ts` distance attenuation constants (`refDistance`, `maxDistance`, `rolloffFactor`).
 * - XZ plane mapping `(x, y) -> (x, 0, y)` and `setTargetAtTime()` smoothing.
 * - Wall occlusion ramping (`20000 Hz` clear ↔ `600 Hz` muffled + `0.65` gain dip)
 *   and skipping raycasts outside `maxDistance` or across different private zones.
 * - Chromium muted-`<audio>` workaround, `VadMeter` pre-allocated buffers,
 *   iOS Safari `'interrupted'` recovery, and zero leaked Web Audio nodes.
 * @module @collab/web/tests/unit/audio
 * @see Step 3.4 — Vitest unit tests, Playwright E2E, Docker, and GitHub Actions CI
 */

import { describe, expect, it } from 'vitest';
import { PHYSICS_CONFIG } from '../../src/config/physics.config';
import {
  CLEAR_CUTOFF_FREQ_HZ,
  OCCLUDED_CUTOFF_FREQ_HZ,
  OCCLUDED_GAIN_MULTIPLIER,
} from '../../src/engine/audio/PeerAudioGraph';
import { SpatialAudioEngine } from '../../src/engine/audio/SpatialAudioEngine';
import { VadMeter } from '../../src/engine/audio/VadMeter';
import { ZoneManager } from '../../src/engine/physics/ZoneManager';

interface RecordedCall {
  readonly target: number;
  readonly startTime: number;
  readonly timeConstant: number;
}

function createFakeAudioHarness() {
  let nodesCreated = 0;
  let nodesDisconnected = 0;
  let audioElsCreated = 0;
  let audioElsRemoved = 0;
  let contextClosed = false;
  let stateChangeCb: (() => void) | null = null;
  let currentLabel = '';
  const connections: Array<[string, string]> = [];
  const panners = new Map<string, ReturnType<typeof makePanner>>();
  const filters = new Map<string, ReturnType<typeof makeFilter>>();
  const gains = new Map<string, ReturnType<typeof makeGain>>();
  const audioElements: Array<Record<string, unknown>> = [];

  const makeParam = (initial = 0) => {
    const calls: RecordedCall[] = [];
    return {
      value: initial,
      calls,
      setTargetAtTime(target: number, startTime: number, timeConstant: number) {
        if (!Number.isFinite(target)) {
          throw new Error(`Invalid non-finite AudioParam target: ${String(target)}`);
        }
        this.value = target;
        calls.push({ target, startTime, timeConstant });
      },
      exponentialRampToValueAtTime() {
        throw new Error('exponentialRampToValueAtTime must not be used');
      },
    };
  };

  const makeFilter = () => ({
    kind: 'filter',
    type: 'lowpass' as BiquadFilterType,
    Q: makeParam(1),
    frequency: makeParam(350),
    connect(target: { kind: string }) {
      connections.push(['filter', target.kind]);
      return target;
    },
    disconnect() {
      nodesDisconnected += 1;
    },
  });

  const makePanner = () => ({
    kind: 'panner',
    panningModel: 'equalpower' as PanningModelType,
    distanceModel: 'inverse' as DistanceModelType,
    refDistance: 1,
    maxDistance: 10000,
    rolloffFactor: 1,
    positionX: makeParam(0),
    positionY: makeParam(0),
    positionZ: makeParam(0),
    connect(target: { kind: string }) {
      connections.push(['panner', target.kind]);
      return target;
    },
    disconnect() {
      nodesDisconnected += 1;
    },
  });

  const makeGain = () => ({
    kind: 'gain',
    gain: makeParam(1),
    connect(target: { kind: string }) {
      connections.push(['gain', target.kind]);
      return target;
    },
    disconnect() {
      nodesDisconnected += 1;
    },
  });

  const listener = {
    positionX: makeParam(0),
    positionY: makeParam(0),
    positionZ: makeParam(0),
    forwardX: makeParam(0),
    forwardY: makeParam(0),
    forwardZ: makeParam(-1),
    upX: makeParam(0),
    upY: makeParam(1),
    upZ: makeParam(0),
    setOrientation() {},
    setPosition() {},
  };

  const context = {
    state: 'suspended' as AudioContextState | 'interrupted',
    currentTime: 2.0,
    destination: { kind: 'destination' },
    listener,
    addEventListener(type: string, cb: () => void) {
      if (type === 'statechange') stateChangeCb = cb;
    },
    removeEventListener() {
      stateChangeCb = null;
    },
    async resume() {
      this.state = 'running';
      stateChangeCb?.();
    },
    async close() {
      contextClosed = true;
      this.state = 'closed';
    },
    createMediaStreamSource(stream: { id: string }) {
      nodesCreated += 1;
      currentLabel = stream.id;
      return {
        kind: 'source',
        connect(target: { kind: string }) {
          connections.push(['source', target.kind]);
          return target;
        },
        disconnect() {
          nodesDisconnected += 1;
        },
      };
    },
    createAnalyser() {
      nodesCreated += 1;
      return {
        kind: 'analyser',
        fftSize: 256,
        frequencyBinCount: 128,
        smoothingTimeConstant: 0,
        getByteTimeDomainData(buf: Uint8Array) {
          buf.fill(144);
        },
        getByteFrequencyData(buf: Uint8Array) {
          buf.fill(40);
        },
        disconnect() {
          nodesDisconnected += 1;
        },
      };
    },
    createBiquadFilter() {
      nodesCreated += 1;
      const node = makeFilter();
      filters.set(currentLabel, node);
      return node;
    },
    createPanner() {
      nodesCreated += 1;
      const node = makePanner();
      panners.set(currentLabel, node);
      return node;
    },
    createGain() {
      nodesCreated += 1;
      const node = makeGain();
      gains.set(currentLabel, node);
      return node;
    },
  };

  const engine = new SpatialAudioEngine({
    createAudioContext: () => context as unknown as AudioContext,
    createMediaStream: (track) => ({ id: track.id }) as unknown as MediaStream,
    createAudioElement: () => {
      audioElsCreated += 1;
      const attrs = new Map<string, string>();
      const el = {
        muted: false,
        autoplay: false,
        srcObject: null as unknown,
        parentNode: null as unknown,
        style: {},
        paused: false,
        removed: false,
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k);
        },
        play() {
          return Promise.resolve();
        },
        pause() {
          this.paused = true;
        },
        remove() {
          this.removed = true;
          audioElsRemoved += 1;
        },
      };
      audioElements.push(el);
      return el as unknown as HTMLAudioElement;
    },
  });

  return {
    engine,
    context,
    listener,
    connections,
    panners,
    filters,
    gains,
    audioElements,
    triggerStateChange: () => stateChangeCb?.(),
    counts: () => ({
      nodesCreated,
      nodesDisconnected,
      audioElsCreated,
      audioElsRemoved,
      contextClosed,
    }),
  };
}

describe('SpatialAudioEngine & PeerAudioGraph', () => {
  it('wires HRTF inverse-distance graph with XZ mapping, Chromium workaround, and zero leaks', async () => {
    const h = createFakeAudioHarness();
    await h.engine.unlock();
    h.engine.setListenerPosition(100, 200);
    h.engine.setPeerPosition('bob', 250, 200);
    h.engine.attachPeerTrack('bob', { id: 'bob' } as MediaStreamTrack);

    expect(h.connections).toEqual([
      ['source', 'analyser'],
      ['source', 'filter'],
      ['filter', 'panner'],
      ['panner', 'gain'],
      ['gain', 'destination'],
    ]);

    const panner = h.panners.get('bob')!;
    expect(panner.panningModel).toBe('HRTF');
    expect(panner.distanceModel).toBe('inverse');
    expect(panner.refDistance).toBe(PHYSICS_CONFIG.refDistance);
    expect(panner.maxDistance).toBe(PHYSICS_CONFIG.maxDistance);
    expect(panner.rolloffFactor).toBe(PHYSICS_CONFIG.rolloffFactor);
    expect(panner.positionX.value).toBe(250);
    expect(panner.positionY.value).toBe(0);
    expect(panner.positionZ.value).toBe(200);

    // Chromium muted <audio> workaround
    const el = h.audioElements[0]!;
    expect(el['muted']).toBe(true);
    expect(el['autoplay']).toBe(true);
    expect(el['srcObject']).toBeTruthy();

    // Inverse distance attenuation math matches configured constants
    const inverseAtten = (d: number) =>
      panner.refDistance /
      (panner.refDistance +
        panner.rolloffFactor * (Math.max(d, panner.refDistance) - panner.refDistance));
    expect(inverseAtten(96)).toBe(1);
    expect(inverseAtten(200)).toBeCloseTo(0.381, 3);
    expect(inverseAtten(640)).toBeCloseTo(0.1053, 4);

    // Beyond maxDistance cuts gain smoothly to 0
    h.engine.setPeerPosition('bob', 1000, 200);
    expect(h.gains.get('bob')!.gain.value).toBe(0);
    expect(h.gains.get('bob')!.gain.calls.at(-1)!.timeConstant).toBeGreaterThan(0);

    await h.engine.dispose();
    const counts = h.counts();
    expect(counts.nodesCreated).toBe(5);
    expect(counts.nodesDisconnected).toBe(5);
    expect(counts.audioElsCreated).toBe(1);
    expect(counts.audioElsRemoved).toBe(1);
    expect(counts.contextClosed).toBe(true);
  });

  it('ramps occlusion filter between 20kHz and 600Hz and skips raycasts when isolated or far', async () => {
    const h = createFakeAudioHarness();
    let wallReads = 0;
    const spiedWall = new Proxy(
      { id: 1, name: 'mid', x: 500, y: 100, width: 20, height: 200 },
      {
        get(target, prop) {
          if (prop === 'x') wallReads += 1;
          return target[prop as keyof typeof target];
        },
      },
    );
    const zm = new ZoneManager([
      {
        id: 1,
        name: 'booth',
        label: 'Booth',
        polygon: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 100 },
          { x: 0, y: 100 },
        ],
        bounds: { id: 1, name: 'booth', x: 0, y: 0, width: 100, height: 100 },
      },
    ]);

    await h.engine.unlock();
    h.engine.setListenerPosition(400, 200);
    h.engine.attachZoneManager(zm);
    h.engine.setOcclusionWalls([spiedWall]);

    h.engine.setPeerPosition('p1', 450, 200);
    h.engine.attachPeerTrack('p1', { id: 'p1' } as MediaStreamTrack);
    expect(h.filters.get('p1')!.frequency.value).toBe(CLEAR_CUTOFF_FREQ_HZ);
    expect(h.gains.get('p1')!.gain.value).toBe(1);

    h.engine.setPeerPosition('p1', 600, 200);
    expect(h.filters.get('p1')!.frequency.value).toBe(OCCLUDED_CUTOFF_FREQ_HZ);
    expect(h.gains.get('p1')!.gain.value).toBe(OCCLUDED_GAIN_MULTIPLIER);

    // Zero-length ray (co-located) stays clear with zero NaN
    h.engine.setPeerPosition('p1', 400, 200);
    expect(h.filters.get('p1')!.frequency.value).toBe(CLEAR_CUTOFF_FREQ_HZ);
    expect(h.gains.get('p1')!.gain.value).toBe(1);

    // Skip raycasts for peers beyond maxDistance and peers in different private zones
    wallReads = 0;
    h.engine.setPeerPosition('far', 1500, 200);
    h.engine.attachPeerTrack('far', { id: 'far' } as MediaStreamTrack);
    h.engine.setPeerPosition('boothPeer', 50, 50);
    h.engine.attachPeerTrack('boothPeer', { id: 'boothPeer' } as MediaStreamTrack);
    expect(wallReads).toBe(0);

    await h.engine.dispose();
  });

  it('recovers from suspended and iOS Safari interrupted AudioContext states', async () => {
    const h = createFakeAudioHarness();
    const seen: string[] = [];
    h.engine.onStateChange((state) => seen.push(state));

    await h.engine.unlock();
    expect(h.engine.isAudioBlocked()).toBe(false);

    h.context.state = 'interrupted';
    h.triggerStateChange();
    expect(h.engine.isAudioBlocked()).toBe(true);

    await h.engine.unlock();
    expect(h.engine.isAudioBlocked()).toBe(false);
    expect(seen).toContain('interrupted');
    expect(seen.at(-1)).toBe('running');

    await h.engine.dispose();
  });

  it('bypasses HRTF panning and occlusion for video-call peers and restores on leave (F1.5)', async () => {
    const h = createFakeAudioHarness();
    await h.engine.unlock();
    h.engine.setListenerPosition(100, 100);
    h.engine.setOcclusionWalls([{ id: 1, name: 'wall', x: 300, y: 0, width: 20, height: 400 }]);
    h.engine.setPeerPosition('caller', 1200, 100); // far + behind wall
    h.engine.attachPeerTrack('caller', { id: 'caller' } as MediaStreamTrack);

    expect(h.gains.get('caller')!.gain.value).toBe(0);

    // Enter video call: bypasses distance, occlusion, and centers panner at listener
    h.engine.setVideoCallPeers(['caller']);
    expect(h.gains.get('caller')!.gain.value).toBe(1);
    expect(h.filters.get('caller')!.frequency.value).toBe(CLEAR_CUTOFF_FREQ_HZ);
    expect(h.panners.get('caller')!.positionX.value).toBe(100);

    // Per-peer volume slider and deafen
    h.engine.setPeerVolume('caller', 0.5);
    expect(h.gains.get('caller')!.gain.value).toBe(0.5);
    h.engine.setDeafened(true);
    expect(h.gains.get('caller')!.gain.value).toBe(0);
    h.engine.setDeafened(false);
    expect(h.gains.get('caller')!.gain.value).toBe(0.5);

    // Leave video call: immediately restores spatial cutoff & wall occlusion
    h.engine.setVideoCallPeers([]);
    expect(h.gains.get('caller')!.gain.value).toBe(0);

    await h.engine.dispose();
  });
});

describe('VadMeter', () => {
  it('reuses pre-allocated Uint8Array buffers and applies RMS hysteresis', () => {
    const seenTime = new Set<ArrayBufferLike>();
    const seenFreq = new Set<ArrayBufferLike>();
    let pcmValue = 128;
    let freqValue = 0;
    let disconnected = 0;

    const fakeCtx = {
      createAnalyser() {
        return {
          fftSize: 256,
          frequencyBinCount: 128,
          smoothingTimeConstant: 0,
          getByteTimeDomainData(buf: Uint8Array) {
            seenTime.add(buf.buffer);
            buf.fill(pcmValue);
          },
          getByteFrequencyData(buf: Uint8Array) {
            seenFreq.add(buf.buffer);
            buf.fill(freqValue);
          },
          disconnect() {
            disconnected += 1;
          },
        };
      },
    };

    const meter = new VadMeter(fakeCtx as unknown as AudioContext);
    for (let i = 0; i < 30; i += 1) meter.sample();
    expect(seenTime.size).toBe(1);
    expect(seenFreq.size).toBe(1);
    expect(meter.sample().isSpeaking).toBe(false);

    pcmValue = 144;
    freqValue = 40;
    expect(meter.sample().isSpeaking).toBe(true);

    // Hysteresis band holds speaking active
    pcmValue = 133;
    freqValue = 10;
    expect(meter.sample().isSpeaking).toBe(true);

    pcmValue = 128;
    freqValue = 0;
    expect(meter.sample().isSpeaking).toBe(false);

    meter.dispose();
    expect(disconnected).toBe(1);
  });
});
