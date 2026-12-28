/**
 * @fileoverview Glassmorphic interactive SVG minimap rendering all 8 rooms on
 * the expanded 80x56 campus with labels, lock badges, occupancy counts,
 * audio-radius debug rings, and clickable teleport waypoints (disabled for
 * locked private vaults unless the user is owner or invited).
 * @module @collab/web/ui/MiniMap
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 * @see F1.1 — Expanded multi-room map topology & zone metadata
 * @see F1.2 — Private-room lock state & outsider privacy
 */

import type { ReactElement } from 'react';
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
      className="fixed top-14 left-3 z-10 overflow-hidden rounded-xl border border-wall-fill/80 bg-canvas-bg/85 p-1.5 shadow-xl backdrop-blur-md"
    >
      <svg
        width={MAP_WIDTH_PX}
        height={mapHeightPx}
        viewBox={`0 0 ${floorplan.widthPx} ${floorplan.heightPx}`}
        className="block rounded-lg bg-canvas-bg/95"
      >
        {floorplan.privateZones.map((zone) => {
          const pts = zone.polygon.map((pt) => `${pt.x},${pt.y}`).join(' ');
          const cx = zone.bounds.x + zone.bounds.width / 2;
          const cy = zone.bounds.y + zone.bounds.height / 2;
          const acl = privateRooms[zone.zoneId];
          const isLocked = zone.kind === 'private_invite' && Boolean(acl?.isLocked);
          const isAuthorized =
            !isLocked ||
            acl?.ownerId === identity ||
            Boolean(acl?.invitedUserIds.includes(identity));
          const occ = countOccupants(zone.zoneId, zone.polygon);
          const fillColor =
            zone.kind === 'private_invite'
              ? 'var(--color-avatar-remote)'
              : zone.kind === 'video_call'
                ? 'var(--color-avatar-local)'
                : 'var(--color-zone-highlight)';

          return (
            <g
              key={zone.id}
              role="button"
              tabIndex={isAuthorized ? 0 : -1}
              aria-label={`${zone.label} (${occ} inside)${isLocked && !isAuthorized ? ' — Locked' : ''}`}
              aria-disabled={!isAuthorized}
              className={isAuthorized ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'}
              onClick={() => {
                if (isAuthorized && onTeleport) {
                  onTeleport(cx, cy);
                }
              }}
            >
              <polygon
                points={pts}
                fill={fillColor}
                fillOpacity={isLocked && !isAuthorized ? 0.25 : 0.14}
                stroke={isLocked ? '#f87171' : fillColor}
                strokeWidth={8}
              />
              <text
                x={cx}
                y={cy - 18}
                textAnchor="middle"
                fill="#f8fafc"
                fontSize={52}
                fontWeight="700"
              >
                {zone.label.split(' ').slice(0, 2).join(' ')}
              </text>
              <text
                x={cx}
                y={cy + 42}
                textAnchor="middle"
                fill={isLocked ? '#fca5a5' : '#cbd5e1'}
                fontSize={44}
                fontWeight="600"
              >
                {isLocked ? `Locked • ${occ}` : `${occ}/${zone.capacity}`}
              </text>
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
            fill="var(--color-wall-fill)"
          />
        ))}

        {showAudioRadius && (
          <g>
            <circle
              cx={localPosition.x}
              cy={localPosition.y}
              r={PHYSICS_CONFIG.maxDistance}
              fill="var(--color-avatar-local)"
              fillOpacity={0.08}
              stroke="var(--color-avatar-local)"
              strokeWidth={8}
              strokeDasharray="32 20"
            />
            <circle
              cx={localPosition.x}
              cy={localPosition.y}
              r={PHYSICS_CONFIG.refDistance}
              fill="none"
              stroke="var(--color-zone-highlight)"
              strokeWidth={8}
            />
          </g>
        )}

        {Object.values(remotePeers).map((peer) => (
          <circle
            key={peer.userId}
            cx={peer.x}
            cy={peer.y}
            r={34}
            fill="var(--color-avatar-remote)"
          />
        ))}

        <circle
          cx={localPosition.x}
          cy={localPosition.y}
          r={38}
          fill="var(--color-avatar-local)"
          stroke="#ffffff"
          strokeWidth={10}
        />
      </svg>
    </aside>
  );
}
