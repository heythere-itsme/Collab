/**
 * @fileoverview React 19 viewport hosting the semi-3D pixel-office PixiJS v8
 * stage with `image-rendering: pixelated`, snapped zoom sync, live blocky
 * avatar appearance sync, vault frosted-veil/LED updates, seat sync, and
 * StrictMode-safe async init.
 * @module @collab/web/ui/CanvasViewport
 * @see Step 1.2–3.1 — Stage viewport, spatial audio, and theme bridge
 * @see F1.1–F1.4 — 80x56 campus, seats, private door locks, deep-link spawns
 * @see D2.1–D2.3 — Crisp pixel canvas, 2.5D Y-sorting, blocky avatar sync
 */

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { COLORS, type ColorTokenKey } from '../config/colors.config';
import { PHYSICS_CONFIG } from '../config/physics.config';
import { spatialAudioEngine } from '../engine/audio/SpatialAudioEngine';
import type { VaultVisualState } from '../engine/canvas/PixelOfficeRenderer';
import type { PodFogState } from '../engine/canvas/PrivateFogRenderer';
import { StageManager } from '../engine/canvas/StageManager';
import { soloDemoController } from '../engine/demo/SoloDemoController';
import { liveKitManager } from '../network/LiveKitManager';
import { socketClient } from '../network/SocketClient';
import { getMemberHighestBadge } from '../store/usePermissions';
import { useRoomStore } from '../store/useRoomStore';

interface AvatarReadout {
  readonly x: number;
  readonly y: number;
}

let activeTeleportHandler: ((x: number, y: number) => void) | null = null;
let activeGateDismissHandler: ((zoneId: string) => void) | null = null;
let activeGateClearHandler: ((zoneId: string) => void) | null = null;

export function teleportLocalAvatar(x: number, y: number): void {
  activeTeleportHandler?.(x, y);
}

export function dismissGatePrompt(zoneId: string): void {
  activeGateDismissHandler?.(zoneId);
}

export function clearGatePrompt(zoneId: string): void {
  activeGateClearHandler?.(zoneId);
}

export function CanvasViewport(): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<StageManager | null>(null);
  const [position, setPosition] = useState<AvatarReadout>({ x: 1280, y: 896 });
  const [zoneLabel, setZoneLabel] = useState<string | null>(null);

  const remotePeers = useRoomStore((s) => s.remotePeers);
  const showAudioRadius = useRoomStore((s) => s.showAudioRadius);
  const avatarAppearance = useRoomStore((s) => s.avatarAppearance);
  const cameraZoom = useRoomStore((s) => s.cameraZoom);
  const waveNonce = useRoomStore((s) => s.waveNonce);
  const privateRooms = useRoomStore((s) => s.privateRooms);
  const floorplan = useRoomStore((s) => s.floorplan);
  const identity = useRoomStore((s) => s.identity);
  const displayName = useRoomStore((s) => s.displayName);
  const isMuted = useRoomStore((s) => s.isMuted);
  const activeVideoZoneId = useRoomStore((s) => s.activeVideoZoneId);
  const localZoneName = useRoomStore((s) => s.localZoneName);
  const posters = useRoomStore((s) => s.posters);
  const placePosterMode = useRoomStore((s) => s.placePosterMode);
  const accessSnapshot = useRoomStore((s) => s.accessSnapshot);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let aborted = false;
    const stage = new StageManager();
    stageRef.current = stage;
    activeTeleportHandler = (x, y) => {
      stage.forcePosition(x, y);
    };
    activeGateDismissHandler = (zoneId) => {
      stage.dismissGateTrigger(zoneId);
    };
    activeGateClearHandler = (zoneId) => {
      stage.clearGateTriggerZone(zoneId);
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
      (slot) => {
        if (!aborted) {
          useRoomStore.getState().setActiveBillboardSlot(slot);
        }
      },
      (userId, name, clientX, clientY) => {
        if (!aborted) {
          const s = useRoomStore.getState();
          const resolvedId = userId === '__self__' ? s.identity : userId;
          const resolvedName = userId === '__self__' ? (s.displayName || 'You') : name;
          s.setContextMenuTarget({
            userId: resolvedId,
            displayName: resolvedName,
            x: clientX,
            y: clientY,
          });
        }
      },
      (zoneId) => {
        if (!aborted) {
          useRoomStore.getState().setActivePasscodeZoneId(zoneId);
        }
      },
      () => {
        const s = useRoomStore.getState();
        const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
        const typing =
          Boolean(active) &&
          (active!.tagName === 'INPUT' ||
            active!.tagName === 'TEXTAREA' ||
            active!.tagName === 'SELECT' ||
            active!.isContentEditable);
        return (
          typing ||
          s.activeVideoZoneId !== null ||
          s.activePasscodeZoneId !== null ||
          s.rolesModalOpen ||
          s.modQueueOpen ||
          s.activeBillboardSlot !== null ||
          s.reportModalTarget !== null
        );
      },
    );

    return () => {
      aborted = true;
      activeTeleportHandler = null;
      activeGateDismissHandler = null;
      activeGateClearHandler = null;
      stageRef.current = null;
      stage.destroy();
    };
  }, []);

  // P1.5: Auto-detect local activity (`working` -> `idle` after 2m -> `afk` after 5m or hidden tab).
  // Manual `DnD`/`AFK` choices are respected and never overwritten by mouse/keyboard input.
  useEffect(() => {
    const IDLE_AFTER_MS = 120_000;
    const AFK_AFTER_MS = 300_000;
    let lastInputMs = Date.now();

    const pushStatus = (next: 'working' | 'idle' | 'afk'): void => {
      const s = useRoomStore.getState();
      if (s.localActivityStatus === next) return;
      s.setLocalActivityStatus(next, false);
      if (!s.isDemoMode) {
        socketClient.sendActivityStatus(next);
      }
    };

    const markActive = (): void => {
      lastInputMs = Date.now();
      const s = useRoomStore.getState();
      if (s.localActivityManual) return;
      pushStatus('working');
    };

    const onVisibility = (): void => {
      const s = useRoomStore.getState();
      if (s.localActivityManual) return;
      if (document.hidden) {
        pushStatus('afk');
      } else {
        markActive();
      }
    };

    const checker = window.setInterval(() => {
      const s = useRoomStore.getState();
      if (s.localActivityManual) return;
      const idleMs = Date.now() - lastInputMs;
      if (document.hidden || idleMs >= AFK_AFTER_MS) {
        pushStatus('afk');
      } else if (idleMs >= IDLE_AFTER_MS) {
        pushStatus('idle');
      }
    }, 15_000);

    window.addEventListener('keydown', markActive);
    window.addEventListener('pointerdown', markActive);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(checker);
      window.removeEventListener('keydown', markActive);
      window.removeEventListener('pointerdown', markActive);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    stageRef.current?.syncRemotePeers(remotePeers);
  }, [remotePeers]);

  useEffect(() => {
    stageRef.current?.setShowAudioRadius(showAudioRadius);
  }, [showAudioRadius]);

  useEffect(() => {
    stageRef.current?.setLocalAppearance(avatarAppearance);
  }, [avatarAppearance]);

  useEffect(() => {
    stageRef.current?.setCameraZoom(cameraZoom);
  }, [cameraZoom]);

  useEffect(() => {
    if (waveNonce > 0) {
      stageRef.current?.triggerLocalWave();
    }
  }, [waveNonce]);

  useEffect(() => {
    stageRef.current?.setVideoCallActive(Boolean(activeVideoZoneId));
  }, [activeVideoZoneId]);

  useEffect(() => {
    stageRef.current?.updateBillboards(posters, placePosterMode);
  }, [placePosterMode, posters]);

  useEffect(() => {
    const isOwner = Boolean(localZoneName && privateRooms[localZoneName]?.ownerId === identity);
    const localBadge = getMemberHighestBadge(accessSnapshot, identity);
    const localColor =
      localBadge && localBadge.badgeColorToken in COLORS
        ? COLORS[localBadge.badgeColorToken as ColorTokenKey].hex
        : COLORS.avatarRemote.hex;
    stageRef.current?.setLocalMeta(
      displayName || 'You',
      isOwner,
      isMuted,
      Boolean(activeVideoZoneId),
      localBadge ? { name: localBadge.name, colorHex: localColor } : null,
    );

    const badgeMap = new Map<string, { readonly name: string; readonly colorHex: string }>();
    if (accessSnapshot) {
      for (const peerId of Object.keys(remotePeers)) {
        const badge = getMemberHighestBadge(accessSnapshot, peerId);
        if (!badge) continue;
        const hex =
          badge.badgeColorToken in COLORS
            ? COLORS[badge.badgeColorToken as ColorTokenKey].hex
            : COLORS.avatarRemote.hex;
        badgeMap.set(peerId, { name: badge.name, colorHex: hex });
      }
    }
    stageRef.current?.setMemberRoleBadges(badgeMap);
  }, [accessSnapshot, activeVideoZoneId, displayName, identity, isMuted, localZoneName, privateRooms, remotePeers]);

  // F1.2 + P1.2 + P1.3: Sync dynamic locked `doorCollider`s, keypad LEDs, trigger status, and dark fog veils.
  useEffect(() => {
    if (!floorplan || !stageRef.current) return;
    const locked = new Set<string>();
    const vaultStates = new Map<string, VaultVisualState>();
    const fogStates = new Map<string, PodFogState>();
    const podStatuses: Record<string, { readonly isLocked: boolean; readonly canEnter: boolean }> = {};
    const triggerZoneId = stageRef.current.getActiveTriggerZoneId();

    for (const zone of floorplan.privateZones) {
      if (zone.kind !== 'private_invite') continue;
      const acl = privateRooms[zone.zoneId];
      const isLocked = Boolean(acl?.isLocked);
      const accessMode = acl?.accessMode ?? 'open';
      const occupantCount = acl?.occupantCount ?? 0;
      const isInside = localZoneName === zone.zoneId;
      const allowed =
        acl?.canEnter ??
        (!isLocked || acl?.ownerId === identity || Boolean(acl?.invitedUserIds.includes(identity)));

      vaultStates.set(zone.zoneId, {
        isLocked,
        isAuthorized: allowed || isInside,
        hasPendingKnocks: Boolean(acl?.hasPendingKnocks ?? (acl?.pendingKnocks.length ?? 0) > 0),
        occupantCount,
        accessMode,
      });

      fogStates.set(zone.zoneId, {
        isLocked,
        accessMode,
        occupantCount,
        isInsideAndAuthorized: isInside && (allowed || !isLocked),
        isViewerInTrigger: triggerZoneId === zone.zoneId,
      });

      podStatuses[zone.zoneId] = { isLocked, canEnter: allowed };

      if (zone.doorCollider && isLocked && !allowed) {
        locked.add(zone.doorCollider.name);
      }
    }

    stageRef.current.setLockedDoorNames(locked);
    stageRef.current.setVaultVisualStates(vaultStates);
    stageRef.current.setPodFogStates(fogStates);
    stageRef.current.setPodStatuses(podStatuses);
  }, [floorplan, identity, localZoneName, privateRooms]);

  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={{ backgroundColor: COLORS.canvasBg.cssRef }}
    >
      <div
        ref={containerRef}
        data-testid="canvas-viewport"
        className="pixelated h-full w-full"
      />
      <aside
        aria-live="polite"
        className="pixel-panel font-pixel pointer-events-none fixed top-3 left-3 z-10 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[10px] text-ui-text select-none"
      >
        <span className="text-avatar-local">
          {position.x},{position.y}
        </span>
        <span className="text-ui-border-light">|</span>
        <span className={zoneLabel ? 'text-zone-highlight' : 'text-ui-text-muted'}>
          {zoneLabel ?? 'OPEN CAMPUS'}
        </span>
        <span className="text-ui-border-light">|</span>
        <span className="text-ui-text-muted">WASD · E SIT · {PHYSICS_CONFIG.movementSpeed}</span>
      </aside>
    </div>
  );
}
