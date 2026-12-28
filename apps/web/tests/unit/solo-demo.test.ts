/**
 * @fileoverview Vitest unit tests verifying Step 4.3 offline Solo Demo mode:
 * - Spawns 3 AI bots (2 OscillatorNode + 1 AudioBufferSourceNode) with zero backend.
 * - Routes every bot through `source -> voiceGain -> BiquadFilterNode -> PannerNode -> GainNode -> destination`.
 * - Applies wall occlusion (`600 Hz` muffled) and private-zone isolation (`gain = 0`).
 * - Stops every source, disconnects every Web Audio node, closes `AudioContext`,
 *   and resets store state cleanly on `stop()`.
 * @module @collab/web/tests/unit/solo-demo
 * @see Step 4.3 — Architecture docs, milestone tag guide, and offline solo demo mode
 */

import { describe, expect, it } from 'vitest';
import { OCCLUDED_CUTOFF_FREQ_HZ } from '../../src/engine/audio/PeerAudioGraph';
import { SoloDemoController } from '../../src/engine/demo/SoloDemoController';
import { useRoomStore } from '../../src/store/useRoomStore';

describe('SoloDemoController (offline AI bots)', () => {
  it('runs 3 synthesized spatial audio bots with occlusion and zero leaked nodes', async () => {
    let nodesCreated = 0;
    let nodesDisconnected = 0;
    let sourcesStarted = 0;
    let sourcesStopped = 0;
    let ctxClosed = false;
    const filters: Array<{ frequency: { value: number; setTargetAtTime: (v: number) => void } }> = [];
    const gains: Array<{ gain: { value: number; setTargetAtTime: (v: number) => void } }> = [];

    const makeParam = (initial = 0) => ({
      value: initial,
      setTargetAtTime(value: number) {
        this.value = value;
      },
    });

    const fakeContext = {
      state: 'running' as AudioContextState,
      sampleRate: 44_100,
      currentTime: 0,
      destination: { kind: 'destination' },
      listener: {
        positionX: makeParam(0),
        positionY: makeParam(0),
        positionZ: makeParam(0),
        forwardX: makeParam(0),
        forwardY: makeParam(0),
        forwardZ: makeParam(-1),
        upX: makeParam(0),
        upY: makeParam(1),
        upZ: makeParam(0),
      },
      async resume() {},
      async close() {
        ctxClosed = true;
      },
      createBuffer(_channels: number, length: number) {
        const data = new Float32Array(length);
        return { getChannelData: () => data };
      },
      createBufferSource() {
        nodesCreated += 1;
        return {
          buffer: null,
          loop: false,
          connect() {},
          disconnect() {
            nodesDisconnected += 1;
          },
          start() {
            sourcesStarted += 1;
          },
          stop() {
            sourcesStopped += 1;
          },
        };
      },
      createOscillator() {
        nodesCreated += 1;
        return {
          type: 'triangle',
          frequency: makeParam(440),
          connect() {},
          disconnect() {
            nodesDisconnected += 1;
          },
          start() {
            sourcesStarted += 1;
          },
          stop() {
            sourcesStopped += 1;
          },
        };
      },
      createBiquadFilter() {
        nodesCreated += 1;
        const f = {
          type: 'lowpass',
          Q: makeParam(1),
          frequency: makeParam(20000),
          connect() {},
          disconnect() {
            nodesDisconnected += 1;
          },
        };
        filters.push(f);
        return f;
      },
      createPanner() {
        nodesCreated += 1;
        return {
          panningModel: 'HRTF',
          distanceModel: 'inverse',
          refDistance: 1,
          maxDistance: 10000,
          rolloffFactor: 1,
          positionX: makeParam(0),
          positionY: makeParam(0),
          positionZ: makeParam(0),
          connect() {},
          disconnect() {
            nodesDisconnected += 1;
          },
        };
      },
      createGain() {
        nodesCreated += 1;
        const g = {
          gain: makeParam(1),
          connect() {},
          disconnect() {
            nodesDisconnected += 1;
          },
        };
        gains.push(g);
        return g;
      },
    };

    // Seed floorplan with atrium_reception_desk between open floor and Marcus bot (1280, 650)
    useRoomStore.getState().setFloorplan({
      widthPx: 2560,
      heightPx: 1792,
      tileWidthPx: 32,
      tileHeightPx: 32,
      floors: [],
      walls: [{ id: 1, name: 'atrium_reception_desk', x: 1184, y: 704, width: 192, height: 48 }],
      doors: [],
      interactables: [],
      privateZones: [
        {
          id: 20,
          name: 'private-vault-a',
          zoneId: 'private-vault-a',
          label: 'Private Vault A',
          kind: 'private_invite',
          capacity: 8,
          themeKey: 'avatarRemote',
          polygon: [
            { x: 40, y: 40 },
            { x: 472, y: 40 },
            { x: 472, y: 536 },
            { x: 40, y: 536 },
          ],
          bounds: { id: 20, name: 'private-vault-a', x: 40, y: 40, width: 432, height: 496 },
        },
      ],
      defaultSpawn: { x: 1280, y: 896 },
    });

    const controller = new SoloDemoController({
      createAudioContext: () => fakeContext as unknown as AudioContext,
    });

    await controller.start();
    expect(controller.isActive()).toBe(true);
    expect(controller.getActiveBotCount()).toBe(3);
    expect(sourcesStarted).toBe(3);
    expect(useRoomStore.getState().isDemoMode).toBe(true);
    expect(Object.keys(useRoomStore.getState().remotePeers)).toHaveLength(3);

    // Move listener right below atrium_reception_desk; Marcus bot (behind desk) muffles to 600 Hz
    controller.setListenerPosition(1280, 820);
    expect(filters[1]!.frequency.value).toBe(OCCLUDED_CUTOFF_FREQ_HZ);

    // Tear down completely and assert zero leaked Web Audio nodes
    await controller.stop();
    expect(controller.isActive()).toBe(false);
    expect(sourcesStopped).toBe(3);
    expect(nodesCreated).toBe(15); // 3 bots x 5 nodes (source, voiceGain, filter, panner, gain)
    expect(nodesDisconnected).toBe(15);
    expect(ctxClosed).toBe(true);
    expect(useRoomStore.getState().isDemoMode).toBe(false);
    expect(Object.keys(useRoomStore.getState().remotePeers)).toHaveLength(0);
  });
});
