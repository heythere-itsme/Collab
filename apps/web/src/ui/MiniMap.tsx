/**
 * @fileoverview Glassmorphic SVG minimap displaying Tiled walls, private zones,
 * local/remote avatar markers, and optional spatial audio radius debug rings.
 * @module @collab/web/ui/MiniMap
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 */

import type { ReactElement } from 'react';
import { PHYSICS_CONFIG } from '../config/physics.config';
import { useRoomStore } from '../store/useRoomStore';

const MAP_WIDTH_PX = 192;

/**
 * Compact top-down spatial radar synchronized with the loaded floorplan.
 */
export function MiniMap(): ReactElement | null {
  const floorplan = useRoomStore((s) => s.floorplan);
  const localPosition = useRoomStore((s) => s.localPosition);
  const remotePeers = useRoomStore((s) => s.remotePeers);
  const showAudioRadius = useRoomStore((s) => s.showAudioRadius);

  if (!floorplan) {
    return null;
  }

  const scale = MAP_WIDTH_PX / floorplan.widthPx;
  const mapHeightPx = Math.round(floorplan.heightPx * scale);

  return (
    <aside
      aria-label="Office minimap"
      className="fixed top-14 left-3 z-10 overflow-hidden rounded-xl border border-wall-fill/80 bg-canvas-bg/80 p-1.5 shadow-xl backdrop-blur-md"
    >
      <svg
        width={MAP_WIDTH_PX}
        height={mapHeightPx}
        viewBox={`0 0 ${floorplan.widthPx} ${floorplan.heightPx}`}
        className="block rounded-lg bg-canvas-bg/90"
      >
        {floorplan.privateZones.map((zone) => {
          const pts = zone.polygon.map((pt) => `${pt.x},${pt.y}`).join(' ');
          return (
            <polygon
              key={zone.id}
              points={pts}
              fill="var(--color-zone-highlight)"
              fillOpacity={0.18}
              stroke="var(--color-zone-highlight)"
              strokeWidth={4}
            />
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
              strokeWidth={4}
              strokeDasharray="16 10"
            />
            <circle
              cx={localPosition.x}
              cy={localPosition.y}
              r={PHYSICS_CONFIG.refDistance}
              fill="none"
              stroke="var(--color-zone-highlight)"
              strokeWidth={4}
            />
          </g>
        )}

        {Object.values(remotePeers).map((peer) => (
          <circle
            key={peer.userId}
            cx={peer.x}
            cy={peer.y}
            r={22}
            fill="var(--color-avatar-remote)"
          />
        ))}

        <circle
          cx={localPosition.x}
          cy={localPosition.y}
          r={24}
          fill="var(--color-avatar-local)"
          stroke="#ffffff"
          strokeWidth={6}
        />
      </svg>
    </aside>
  );
}
