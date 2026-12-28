/**
 * @fileoverview React 19 viewport component that hosts the PixiJS v8 stage with
 * StrictMode-safe async initialization, remote avatar syncing, and HUD readout.
 * @module @collab/web/ui/CanvasViewport
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.1 — 3D HRTF PannerNode spatial audio engine
 * @see Step 2.2 — Tiled JSON parser, AABB wall-sliding collisions, and private zones
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 */

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { COLORS } from '../config/colors.config';
import { PHYSICS_CONFIG } from '../config/physics.config';
import { spatialAudioEngine } from '../engine/audio/SpatialAudioEngine';
import { StageManager } from '../engine/canvas/StageManager';
import { soloDemoController } from '../engine/demo/SoloDemoController';
import { socketClient } from '../network/SocketClient';
import { AVATAR_PRESETS, useRoomStore } from '../store/useRoomStore';

interface AvatarReadout {
  readonly x: number;
  readonly y: number;
}

/**
 * Full-viewport PixiJS v8 canvas host synced with `useRoomStore`.
 */
export function CanvasViewport(): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<StageManager | null>(null);
  const [position, setPosition] = useState<AvatarReadout>({ x: 0, y: 0 });
  const [zoneLabel, setZoneLabel] = useState<string | null>(null);
  const remotePeers = useRoomStore((s) => s.remotePeers);
  const showAudioRadius = useRoomStore((s) => s.showAudioRadius);
  const selectedAvatarPresetId = useRoomStore((s) => s.selectedAvatarPresetId);
  const avatarPresetsHex =
    AVATAR_PRESETS.find((preset) => preset.id === selectedAvatarPresetId)?.colorHex ??
    COLORS.avatarLocal.hex;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    // WHY: Guard async `app.init()` with a local abort flag so React 19
    // StrictMode's simulated unmount/remount never mounts a duplicate canvas
    // or leaks an active WebGL context.
    let aborted = false;
    const stage = new StageManager();
    stageRef.current = stage;

    void stage.init(
      container,
      () => aborted,
      (x, y) => {
        if (!aborted) {
          useRoomStore.getState().setLocalPosition(x, y);
          spatialAudioEngine.setListenerPosition(x, y);
          if (soloDemoController.isActive()) {
            soloDemoController.setListenerPosition(x, y);
          }
          socketClient.sendPositionUpdate(x, y);
          setPosition({ x: Math.round(x), y: Math.round(y) });
        }
      },
      (zoneName, label) => {
        if (!aborted) {
          useRoomStore.getState().setLocalZone(zoneName, label);
          const pos = useRoomStore.getState().localPosition;
          socketClient.sendPositionUpdate(pos.x, pos.y, true);
          setZoneLabel(label);
        }
      },
      (floorplan) => {
        if (!aborted) {
          useRoomStore.getState().setFloorplan(floorplan);
        }
      },
    );

    return () => {
      aborted = true;
      stageRef.current = null;
      stage.destroy();
    };
  }, []);

  useEffect(() => {
    stageRef.current?.syncRemotePeers(remotePeers);
  }, [remotePeers]);

  useEffect(() => {
    stageRef.current?.setShowAudioRadius(showAudioRadius);
  }, [showAudioRadius]);

  useEffect(() => {
    stageRef.current?.setLocalAvatarTint(avatarPresetsHex);
  }, [avatarPresetsHex]);

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        backgroundColor: COLORS.canvasBg.cssRef,
      }}
    >
      <div
        ref={containerRef}
        data-testid="canvas-viewport"
        style={{
          width: '100%',
          height: '100%',
        }}
      />
      <aside
        style={{
          position: 'absolute',
          top: '0.75rem',
          left: '0.75rem',
          padding: '0.5rem 0.75rem',
          borderRadius: '0.5rem',
          backgroundColor: 'rgba(15, 23, 42, 0.8)',
          border: `1px solid ${COLORS.wallFill.hex}`,
          color: COLORS.avatarLocal.hex,
          fontSize: '0.8rem',
          pointerEvents: 'none',
          userSelect: 'none',
        }}
      >
        Pos: ({position.x}, {position.y}) &middot;{' '}
        <span style={{ color: zoneLabel ? COLORS.zoneHighlight.hex : COLORS.avatarLocal.hex }}>
          {zoneLabel ?? 'Open Floor'}
        </span>{' '}
        &middot; WASD / Arrows &middot; {PHYSICS_CONFIG.movementSpeed} px/s
      </aside>
    </div>
  );
}
