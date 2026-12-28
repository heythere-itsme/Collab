/**
 * @fileoverview Vitest unit tests verifying Step 4.2 cross-browser Web Audio
 * compatibility branches and WAI-ARIA keyboard focus-isolation invariants:
 * - `webkitAudioContext` constructor fallback.
 * - Legacy `AudioListener.setPosition()` / `setOrientation()` fallback.
 * - Legacy `PannerNode.setPosition()` and `'equalpower'` fallback.
 * - `FocusTrapModal` cyclic Tab / Shift+Tab index wrap-around.
 * - `InputController` key isolation across inputs, modals, and HUD toolbars.
 * @module @collab/web/tests/unit/a11y
 * @see Step 4.2 — Safari/Firefox PannerNode quirks and WAI-ARIA keyboard navigation
 */

import { describe, expect, it } from 'vitest';
import {
  applyListenerOrientation,
  applyListenerPosition,
  createCrossBrowserAudioContext,
} from '../../src/engine/audio/SpatialAudioEngine';
import { PeerAudioGraph } from '../../src/engine/audio/PeerAudioGraph';
import { shouldIgnoreCanvasKey } from '../../src/engine/canvas/InputController';
import { getNextTrappedIndex } from '../../src/ui/FocusTrapModal';

describe('Safari/Firefox Web Audio compatibility branches', () => {
  it('falls back to webkitAudioContext when unprefixed AudioContext is absent', () => {
    class MockWebkitAudioContext {}
    const ctx = createCrossBrowserAudioContext({
      webkitAudioContext: MockWebkitAudioContext as unknown as typeof AudioContext,
    });
    expect(ctx).toBeInstanceOf(MockWebkitAudioContext);
  });

  it('uses legacy listener setPosition and setOrientation when AudioParams are absent', () => {
    const calls: Array<{ method: string; args: number[] }> = [];
    const legacyListener = {
      setPosition(x: number, y: number, z: number) {
        calls.push({ method: 'setPosition', args: [x, y, z] });
      },
      setOrientation(fx: number, fy: number, fz: number, ux: number, uy: number, uz: number) {
        calls.push({ method: 'setOrientation', args: [fx, fy, fz, ux, uy, uz] });
      },
    } as unknown as AudioListener;

    applyListenerOrientation(legacyListener, 0, 0, -1, 0, 1, 0);
    applyListenerPosition(legacyListener, 120, 340, 1.0, 0.03, false);

    expect(calls).toEqual([
      { method: 'setOrientation', args: [0, 0, -1, 0, 1, 0] },
      { method: 'setPosition', args: [120, 0, 340] },
    ]);
  });

  it('falls back to legacy PannerNode.setPosition and equalpower if HRTF throws', () => {
    const pannerPositions: number[][] = [];
    let assignedModel = '';
    const legacyPanner = {
      get panningModel() {
        return assignedModel;
      },
      set panningModel(value: string) {
        if (value === 'HRTF') {
          throw new Error('HRTF unsupported in stripped WebKit');
        }
        assignedModel = value;
      },
      distanceModel: 'inverse',
      refDistance: 1,
      maxDistance: 10000,
      rolloffFactor: 1,
      setPosition(x: number, y: number, z: number) {
        pannerPositions.push([x, y, z]);
      },
      connect() {},
      disconnect() {},
    };

    const fakeCtx = {
      currentTime: 0,
      createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
      createAnalyser: () => ({
        fftSize: 256,
        frequencyBinCount: 128,
        smoothingTimeConstant: 0,
        getByteTimeDomainData() {},
        getByteFrequencyData() {},
        disconnect() {},
      }),
      createBiquadFilter: () => ({
        type: 'lowpass',
        Q: { value: 1 },
        frequency: { value: 20000, setTargetAtTime() {} },
        connect() {},
        disconnect() {},
      }),
      createPanner: () => legacyPanner,
      createGain: () => ({
        gain: { value: 1, setTargetAtTime() {} },
        connect() {},
        disconnect() {},
      }),
    };

    const graph = new PeerAudioGraph({
      peerId: 'legacy-peer',
      track: { id: 't1' } as MediaStreamTrack,
      context: fakeCtx as unknown as AudioContext,
      destination: {} as AudioNode,
      initialPosition: { x: 50, y: 75 },
      initialDistanceGain: 1,
      factories: {
        createMediaStream: () => ({}) as MediaStream,
        createAudioElement: () =>
          ({
            muted: false,
            autoplay: false,
            srcObject: null,
            parentNode: null,
            style: {},
            setAttribute() {},
            play: () => Promise.resolve(),
            pause() {},
            remove() {},
          }) as unknown as HTMLAudioElement,
      },
    });

    graph.updateTransform({ x: 90, y: 110 }, 1);
    expect(assignedModel).toBe('equalpower');
    expect(pannerPositions).toEqual([
      [50, 0, 75],
      [90, 0, 110],
    ]);

    graph.dispose();
  });
});

describe('WAI-ARIA focus trap & keyboard isolation', () => {
  it('wraps Tab and Shift+Tab cyclically inside FocusTrapModal', () => {
    expect(getNextTrappedIndex(-1, 0, false)).toBe(-1);
    expect(getNextTrappedIndex(2, 3, false)).toBe(0);
    expect(getNextTrappedIndex(0, 3, true)).toBe(2);
    expect(getNextTrappedIndex(1, 3, false)).toBe(2);
    expect(getNextTrappedIndex(1, 3, true)).toBe(0);
  });

  it('isolates inputs, modals, and HUD nav keys from canvas movement', () => {
    const bodyEl = { tagName: 'BODY', closest: () => null };
    const inputEl = { tagName: 'INPUT', closest: () => null };
    const hudButton = {
      tagName: 'BUTTON',
      closest: (sel: string) => (sel.includes('data-ui-overlay') ? {} : null),
    };
    const modalEl = {
      tagName: 'DIV',
      closest: (sel: string) => (sel.includes('aria-modal="true"') ? {} : null),
    };

    // Canvas allows normal movement
    expect(shouldIgnoreCanvasKey('KeyW', bodyEl, bodyEl)).toBe(false);
    expect(shouldIgnoreCanvasKey('ArrowUp', bodyEl, bodyEl)).toBe(false);

    // Editable controls block all keys
    expect(shouldIgnoreCanvasKey('KeyW', inputEl, inputEl)).toBe(true);
    expect(shouldIgnoreCanvasKey('ArrowLeft', inputEl, inputEl)).toBe(true);

    // Modal dialogs block all keys
    expect(shouldIgnoreCanvasKey('KeyD', modalEl, modalEl)).toBe(true);
    expect(shouldIgnoreCanvasKey('Space', modalEl, modalEl)).toBe(true);

    // HUD buttons/toolbars isolate Tab, Space, Enter, and Arrow keys
    expect(shouldIgnoreCanvasKey('Tab', hudButton, hudButton)).toBe(true);
    expect(shouldIgnoreCanvasKey('Space', hudButton, hudButton)).toBe(true);
    expect(shouldIgnoreCanvasKey('ArrowRight', hudButton, hudButton)).toBe(true);
    expect(shouldIgnoreCanvasKey('Enter', hudButton, hudButton)).toBe(true);
  });
});
