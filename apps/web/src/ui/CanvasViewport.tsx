/**
 * @fileoverview React 19 viewport component hosting the PixiJS v8 stage with
 * StrictMode-safe async init, deep-link spawn validation, dynamic locked door
 * colliders (F1.2), sittable seat sync (F1.1), and MiniMap teleport bridge.
 * @module @collab/web/ui/CanvasViewport
 * @see Step 1.2–3.1 — Stage viewport, spatial audio, and theme bridge
 * @see F1.1–F1.4 — 80x56 campus, seats, private door locks, deep-link spawns
 */

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { COLORS } from '../config/colors.config';
import { PHYSICS_CONFIG } from '../config/physics.config';
import { spatialAudioEngine } from '../engine/audio/SpatialAudioEngine';
import { StageManager } from '../engine/canvas/StageManager';
import { soloDemoController } from '../engine/demo/SoloDemoController';
import { liveKitManager } from '../network/LiveKitManager';
import { socketClient } from '../network/SocketClient';
import { AVATAR_PRESETS, useRoomStore } from '../store/useRoomStore';

interface AvatarReadout {
  readonly x: number;
  readonly y: number;
}

let activeTeleportHandler: ((x: number, y: number) => void) | null = null;

export function teleportLocalAvatar(x: number, y: number): void {
  activeTeleportHandler?.(x, y);
}

export function CanvasViewport(): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<StageManager | null>(null);
  const [position, setPosition] = useState<AvatarReadout>({ x: 1280, y: 896 });
  const [zoneLabel, setZoneLabel] = useState<string | null>(null);

  const remotePeers = useRoomStore((s) => s.remotePeers);
  const showAudioRadius = useRoomStore((s) => s.showAudioRadius);
  const selectedAvatarPresetId = useRoomStore((s) => s.selectedAvatarPresetId);
  const privateRooms = useRoomStore((s) => s.privateRooms);
  const floorplan = useRoomStore((s) => s.floorplan);
  const identity = useRoomStore((s) => s.identity);

  const avatarPresetsHex =
    AVATAR_PRESETS.find((preset) => preset.id === selectedAvatarPresetId)?.colorHex ??
    COLORS.avatarLocal.hex;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let aborted = false;
    const stage = new StageManager();
    stageRef.current = stage;
    activeTeleportHandler = (x, y) => {
      stage.forcePosition(x, y);
    };

    const initialSpawn = useRoomStore.getState().deepLinkSpawn;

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
          if (useRoomStore.getState().activeVideoZoneId) {
            liveKitManager.syncVideoCallAudioBypass();
          }
          setZoneLabel(label);
        }
      },
      (loadedFloorplan) => {
        if (!aborted) {
          useRoomStore.getState().setFloorplan(loadedFloorplan);
        }
      },
      (seatId) => {
        if (!aborted) {
          useRoomStore.getState().setSeatedSeatId(seatId);
          socketClient.sendSeatState(seatId);
        }
      },
      initialSpawn,
    );

    return () => {
      aborted = true;
      activeTeleportHandler = null;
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

  // F1.2: Synchronize dynamic locked private-room `doorCollider`s with CollisionSystem.
  useEffect(() => {
    if (!floorplan || !stageRef.current) return;
    const locked = new Set<string>();
    for (const zone of floorplan.privateZones) {
      if (zone.kind !== 'private_invite' || !zone.doorCollider) continue;
      const acl = privateRooms[zone.zoneId];
      if (!acl?.isLocked) continue;
      const allowed = acl.ownerId === identity || acl.invitedUserIds.includes(identity);
      if (!allowed) {
        locked.add(zone.doorCollider.name);
      }
    }
    stageRef.current.setLockedDoorNames(locked);
  }, [floorplan, identity, privateRooms]);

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
        style={{ width: '100%', height: '100%' }}
      />
      <aside
        aria-live="polite"
        style={{
          position: 'absolute',
          top: '0.75rem',
          left: '0.75rem',
          padding: '0.45rem 0.7rem',
          borderRadius: '0.6rem',
          backgroundColor: 'rgba(15, 23, 42, 0.85)',
          border: `1px solid ${COLORS.wallFill.hex}`,
          color: COLORS.avatarLocal.hex,
          fontSize: '0.75rem',
          pointerEvents: 'none',
          userSelect: 'none',
        }}
      >
        Pos: ({position.x}, {position.y}) &middot;{' '}
        <span style={{ color: zoneLabel ? COLORS.zoneHighlight.hex : COLORS.avatarLocal.hex }}>
          {zoneLabel ?? 'Open Campus'}
        </span>{' '}
        &middot; WASD &middot; E Sit &middot; {PHYSICS_CONFIG.movementSpeed} px/s
      </aside>
    </div>
  );
}
