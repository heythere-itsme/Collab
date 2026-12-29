/**
 * @fileoverview Chunky-slate interactive SVG minimap rendering all 8 rooms on
 * the expanded 80x56 campus with pixel labels, lock badges, occupancy counts,
 * audio-radius rings, and clickable teleport waypoints (disabled when locked
 * and unauthorized).
 * @module @collab/web/ui/MiniMap
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 * @see F1.1–F1.2 — Multi-room topology & private-room lock privacy
 * @see D2.5 — Retro-modern chunky-slate styling strictly via colors.config.ts
 */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react';
import { COLORS } from '../config/colors.config';
import { PHYSICS_CONFIG } from '../config/physics.config';
import { isPointInPolygon } from '../engine/physics/ZoneManager';
import { useRoomStore } from '../store/useRoomStore';

const MIN_MAP_WIDTH_PX = 140;
const MAX_MAP_WIDTH_PX = 480;
const DEFAULT_MAP_WIDTH_PX = 200;
const MAP_PRESETS = [
  { label: 'S', width: 160, title: 'Small minimap' },
  { label: 'M', width: 220, title: 'Medium minimap' },
  { label: 'L', width: 340, title: 'Large minimap' },
] as const;
const STORAGE_WIDTH_KEY = 'collab:minimap-width';
const STORAGE_COLLAPSED_KEY = 'collab:minimap-collapsed';

function readInitialWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_MAP_WIDTH_PX;
  const raw = Number(window.localStorage.getItem(STORAGE_WIDTH_KEY));
  if (Number.isFinite(raw) && raw >= MIN_MAP_WIDTH_PX && raw <= MAX_MAP_WIDTH_PX) {
    return Math.round(raw);
  }
  return DEFAULT_MAP_WIDTH_PX;
}

function readInitialCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(STORAGE_COLLAPSED_KEY) === '1';
}

export interface MiniMapProps {
  readonly onTeleport?: ((x: number, y: number) => void) | undefined;
}

export function MiniMap({ onTeleport }: MiniMapProps): ReactElement | null {
  const floorplan = useRoomStore((s) => s.floorplan);
  const localPosition = useRoomStore((s) => s.localPosition);
  const remotePeers = useRoomStore((s) => s.remotePeers);
  const showAudioRadius = useRoomStore((s) => s.showAudioRadius);
  const privateRooms = useRoomStore((s) => s.privateRooms);
  const identity = useRoomStore((s) => s.identity);

  const [mapWidthPx, setMapWidthPx] = useState<number>(readInitialWidth);
  const [collapsed, setCollapsed] = useState<boolean>(readInitialCollapsed);
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(STORAGE_WIDTH_KEY, String(Math.round(mapWidthPx)));
  }, [mapWidthPx]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(STORAGE_COLLAPSED_KEY, collapsed ? '1' : '0');
  }, [collapsed]);

  if (!floorplan) {
    return null;
  }

  const clampWidth = (w: number): number =>
    Math.round(Math.min(MAX_MAP_WIDTH_PX, Math.max(MIN_MAP_WIDTH_PX, w)));

  const handleResizeStart = (ev: ReactPointerEvent<HTMLButtonElement>): void => {
    ev.preventDefault();
    ev.stopPropagation();
    dragStateRef.current = { startX: ev.clientX, startWidth: mapWidthPx };
    ev.currentTarget.setPointerCapture(ev.pointerId);
  };

  const handleResizeMove = (ev: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragStateRef.current;
    if (!drag) return;
    ev.preventDefault();
    setMapWidthPx(clampWidth(drag.startWidth + (ev.clientX - drag.startX)));
  };

  const handleResizeEnd = (ev: ReactPointerEvent<HTMLButtonElement>): void => {
    if (!dragStateRef.current) return;
    dragStateRef.current = null;
    if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
      ev.currentTarget.releasePointerCapture(ev.pointerId);
    }
  };

  const scale = mapWidthPx / floorplan.widthPx;
  const mapHeightPx = Math.round(floorplan.heightPx * scale);

  const countOccupants = (zoneId: string, polygon: readonly { x: number; y: number }[]): number => {
    const privateState = privateRooms[zoneId];
    if (privateState) {
      return privateState.occupantCount;
    }
    let count = isPointInPolygon(localPosition, polygon) ? 1 : 0;
    for (const peer of Object.values(remotePeers)) {
      if (isPointInPolygon({ x: peer.x, y: peer.y }, polygon)) {
        count += 1;
      }
    }
    return count;
  };

  if (collapsed) {
    return (
      <button
        type="button"
        aria-label="Expand map"
        aria-expanded={false}
        data-ui-overlay="true"
        onClick={() => setCollapsed(false)}
        className="pixel-panel pixel-btn font-pixel fixed top-14 left-3 z-10 flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-bold text-ui-text"
      >
        <span>MAP</span>
        <span className="text-avatar-local">+</span>
      </button>
    );
  }

  return (
    <aside
      aria-label="Office minimap"
      data-ui-overlay="true"
      className="pixel-panel fixed top-14 left-3 z-10 overflow-hidden rounded-xl p-1.5"
    >
      <div className="mb-1 flex items-center justify-between gap-2 px-0.5">
        <span className="font-pixel text-[9px] font-bold tracking-wider text-ui-text-muted">
          MAP
        </span>
        <div className="flex items-center gap-1">
          {MAP_PRESETS.map((preset) => {
            const active = Math.abs(mapWidthPx - preset.width) <= 12;
            return (
              <button
                key={preset.label}
                type="button"
                title={preset.title}
                aria-label={preset.title}
                aria-pressed={active}
                onClick={() => setMapWidthPx(preset.width)}
                className={`font-pixel rounded px-1.5 py-0.5 text-[9px] font-bold transition-colors ${
                  active
                    ? 'bg-avatar-local text-ui-panel'
                    : 'bg-ui-surface-alt text-ui-text-muted hover:text-ui-text'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
          <button
            type="button"
            title="Minimize map"
            aria-label="Minimize map"
            aria-expanded={true}
            onClick={() => setCollapsed(true)}
            className="font-pixel rounded bg-ui-surface-alt px-1.5 py-0.5 text-[9px] font-bold text-ui-text-muted hover:text-ui-text"
          >
            −
          </button>
        </div>
      </div>

      <div className="relative">
        <svg
          width={mapWidthPx}
          height={mapHeightPx}
          viewBox={`0 0 ${floorplan.widthPx} ${floorplan.heightPx}`}
          className="block rounded-lg"
          style={{ backgroundColor: COLORS.uiPanel.cssRef }}
        >
        {floorplan.privateZones.map((zone) => {
          const pts = zone.polygon.map((pt) => `${pt.x},${pt.y}`).join(' ');
          const cx = zone.bounds.x + zone.bounds.width / 2;
          const cy = zone.bounds.y + zone.bounds.height / 2;
          const acl = privateRooms[zone.zoneId];
          const isLocked = zone.kind === 'private_invite' && Boolean(acl?.isLocked);
          const isAuthorized =
            acl?.canEnter ??
            (!isLocked ||
              acl?.ownerId === identity ||
              Boolean(acl?.invitedUserIds.includes(identity)));
          const occ = countOccupants(zone.zoneId, zone.polygon);
          const isCompactPod = zone.zoneId.startsWith('private-pod-');
          const shortPodLabel = isCompactPod
            ? `P${zone.zoneId.slice('private-pod-'.length)}`
            : null;
          const fillColor =
            zone.kind === 'private_invite'
              ? COLORS.avatarRemote.cssRef
              : zone.kind === 'video_call'
                ? COLORS.avatarLocal.cssRef
                : COLORS.zoneHighlight.cssRef;

          return (
            <g
              key={zone.id}
              role="button"
              tabIndex={isAuthorized ? 0 : -1}
              aria-label={`${zone.label} (${occ} inside)${isLocked && !isAuthorized ? ' — Locked' : ''}`}
              aria-disabled={!isAuthorized}
              className={isAuthorized ? 'cursor-pointer' : 'cursor-not-allowed opacity-75'}
              onClick={() => {
                if (isAuthorized && onTeleport) {
                  onTeleport(cx, cy);
                }
              }}
            >
              <polygon
                points={pts}
                fill={fillColor}
                fillOpacity={isLocked && !isAuthorized ? 0.34 : 0.16}
                stroke={isLocked ? COLORS.uiDangerSoft.hex : fillColor}
                strokeWidth={10}
              />
              <text
                x={cx}
                y={isCompactPod ? cy - 10 : cy - 18}
                textAnchor="middle"
                fill={COLORS.uiText.hex}
                fontSize={isCompactPod ? 58 : 62}
                fontFamily="ui-monospace, Consolas, monospace"
                fontWeight="700"
              >
                {shortPodLabel ??
                  (zone.zoneId === 'atrium-lobby'
                    ? 'Atrium'
                    : zone.zoneId === 'cubicle-west'
                      ? 'Cubicles'
                      : zone.zoneId === 'cafeteria-ne'
                        ? 'Cafe'
                        : zone.zoneId === 'lounge-sw'
                          ? 'Lounge'
                          : zone.zoneId === 'video-stage-se'
                            ? 'Stage'
                            : zone.zoneId === 'video-pod-se'
                              ? 'Video Pod'
                              : zone.label.split(' ')[0])}
              </text>
              {isCompactPod && isLocked && (
                <g transform={`translate(${cx - 98}, ${cy - 44})`} aria-hidden="true">
                  <rect
                    x={0}
                    y={16}
                    width={36}
                    height={28}
                    rx={6}
                    fill={COLORS.uiPanel.hex}
                    stroke={COLORS.uiDangerSoft.hex}
                    strokeWidth={6}
                  />
                  <path
                    d="M8,16 V9 a10,10 0 0 1 20,0 V16"
                    fill="none"
                    stroke={COLORS.uiDangerSoft.hex}
                    strokeWidth={6}
                  />
                </g>
              )}
              {isCompactPod ? (
                <g transform={`translate(${cx - 44}, ${cy + 14})`}>
                  <rect
                    x={0}
                    y={0}
                    width={88}
                    height={44}
                    rx={12}
                    fill={COLORS.uiPanel.hex}
                    stroke={isLocked ? COLORS.uiDangerSoft.hex : COLORS.uiBorderLight.hex}
                    strokeWidth={5}
                  />
                  <text
                    x={44}
                    y={32}
                    textAnchor="middle"
                    fill={isLocked ? COLORS.uiDangerSoft.hex : COLORS.uiTextMuted.hex}
                    fontSize={34}
                    fontFamily="ui-monospace, Consolas, monospace"
                    fontWeight="700"
                  >
                    {occ}/{zone.capacity}
                  </text>
                </g>
              ) : (
                <text
                  x={cx}
                  y={cy + 42}
                  textAnchor="middle"
                  fill={isLocked ? COLORS.uiDangerSoft.hex : COLORS.uiTextMuted.hex}
                  fontSize={44}
                  fontFamily="ui-monospace, Consolas, monospace"
                  fontWeight="700"
                >
                  {isLocked ? `Locked • ${occ}` : `${occ}/${zone.capacity}`}
                </text>
              )}
            </g>
          );
        })}

        {floorplan.walls.map((wall) => (
          <rect
            key={wall.id}
            x={wall.x}
            y={wall.y}
            width={wall.width}
            height={wall.height}
            fill={COLORS.wallFill.cssRef}
            pointerEvents="none"
          />
        ))}

        {showAudioRadius && (
          <g pointerEvents="none">
            <circle
              cx={localPosition.x}
              cy={localPosition.y}
              r={PHYSICS_CONFIG.maxDistance}
              fill={COLORS.avatarLocal.cssRef}
              fillOpacity={0.08}
              stroke={COLORS.avatarLocal.cssRef}
              strokeWidth={10}
              strokeDasharray="32 20"
            />
            <circle
              cx={localPosition.x}
              cy={localPosition.y}
              r={PHYSICS_CONFIG.refDistance}
              fill="none"
              stroke={COLORS.zoneHighlight.cssRef}
              strokeWidth={10}
            />
          </g>
        )}

        {Object.values(remotePeers).map((peer) => (
          <circle
            key={peer.userId}
            cx={peer.x}
            cy={peer.y}
            r={34}
            fill={COLORS.avatarRemote.cssRef}
            pointerEvents="none"
          />
        ))}

        <circle
          cx={localPosition.x}
          cy={localPosition.y}
          r={40}
          fill={COLORS.avatarLocal.cssRef}
          stroke={COLORS.uiText.hex}
          strokeWidth={10}
          pointerEvents="none"
        />
        </svg>

        <button
          type="button"
          title="Drag to resize map"
          aria-label="Resize map"
          onPointerDown={handleResizeStart}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          onPointerCancel={handleResizeEnd}
          onKeyDown={(ev) => {
            if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
              ev.preventDefault();
              setMapWidthPx((w) => clampWidth(w + 24));
            } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
              ev.preventDefault();
              setMapWidthPx((w) => clampWidth(w - 24));
            }
          }}
          className="absolute right-0 bottom-0 flex h-5 w-5 cursor-nwse-resize items-end justify-end rounded-br-lg p-0.5 text-ui-text-muted hover:text-avatar-local focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path
              d="M9 1L1 9M9 5L5 9M9 9H9"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
    </aside>
  );
}
