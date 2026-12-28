/**
 * @fileoverview Collapsible participant drawer inside `VideoRoomOverlay`.
 * @module @collab/web/ui/video/VideoParticipantList
 * @see F1.5 — Discord-style video call rooms
 */

import type { ReactElement } from 'react';
import type { VideoTileItem } from './VideoTile';

export interface VideoParticipantListProps {
  readonly items: readonly VideoTileItem[];
  readonly onPinToggle: (tileId: string) => void;
  readonly onVolumeChange: (peerId: string, volume: number) => void;
}

export function VideoParticipantList({
  items,
  onPinToggle,
  onVolumeChange,
}: VideoParticipantListProps): ReactElement {
  return (
    <aside
      aria-label="Video call participants"
      className="flex h-full w-64 shrink-0 flex-col gap-2 overflow-y-auto rounded-xl border border-wall-fill/80 bg-canvas-bg/90 p-3 text-xs text-slate-100"
    >
      <h3 className="border-b border-wall-fill/70 pb-1.5 text-[11px] font-bold tracking-wider text-avatar-local uppercase">
        Participants ({items.length})
      </h3>
      {items.map((item) => (
        <div
          key={item.id}
          className={`space-y-1.5 rounded-lg border p-2 ${
            item.isSpeaking ? 'border-zone-highlight bg-zone-highlight/10' : 'border-wall-fill/60 bg-slate-900/60'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">
              {item.displayName}
              {item.isLocal ? ' (You)' : ''}
              {item.isScreenShare ? ' [LIVE]' : ''}
            </span>
            <button
              type="button"
              onClick={() => onPinToggle(item.id)}
              className="rounded bg-wall-fill/70 px-1.5 py-0.5 text-[10px] hover:bg-avatar-local hover:text-canvas-bg"
            >
              {item.isPinned ? 'Unpin' : 'Pin'}
            </button>
          </div>
          {!item.isLocal && (
            <label className="flex items-center gap-2 text-[10px] text-slate-400">
              <span>Vol</span>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={item.volume}
                onChange={(e) => onVolumeChange(item.peerId, Number(e.target.value))}
                className="flex-1 accent-sky-400"
              />
              <span>{Math.round(item.volume * 100)}%</span>
            </label>
          )}
        </div>
      ))}
    </aside>
  );
}
