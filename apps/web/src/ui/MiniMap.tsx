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

import type { ReactElement } from 'react';
import { COLORS } from '../config/colors.config';
import { PHYSICS_CONFIG } from '../config/physics.config';
import { isPointInPolygon } from '../engine/physics/ZoneManager';
import { useRoomStore } from '../store/useRoomStore';

const MAP_WIDTH_PX = 248;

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

  if (!floorplan) {
    return null;
  }

  const scale = MAP_WIDTH_PX / floorplan.widthPx;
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

  return (
    <aside
      aria-label="Office minimap"
      data-ui-overlay="true"
      className="pixel-panel fixed top-14 left-3 z-10 overflow-hidden rounded-xl p-1.5"
    >
      <svg
        width={MAP_WIDTH_PX}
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
    </aside>
  );
}
