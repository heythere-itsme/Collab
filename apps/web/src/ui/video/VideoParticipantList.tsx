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
      className="pixel-panel flex h-full w-64 shrink-0 flex-col gap-2 overflow-y-auto rounded-xl p-3 text-xs text-ui-text"
    >
      <h3 className="font-pixel border-b-2 border-ui-border pb-1.5 text-[10px] font-bold tracking-wider text-avatar-local uppercase">
        Participants ({items.length})
      </h3>
      {items.map((item) => (
        <div
          key={item.id}
          className={`space-y-1.5 rounded-lg border-2 p-2 ${
            item.isSpeaking
              ? 'border-zone-highlight bg-zone-highlight/10'
              : 'border-ui-border bg-ui-panel'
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
              className="pixel-btn rounded bg-ui-surface-alt px-1.5 py-0.5 text-[10px] font-semibold hover:bg-avatar-local hover:text-ui-panel"
            >
              {item.isPinned ? 'Unpin' : 'Pin'}
            </button>
          </div>
          {!item.isLocal && (
            <label className="flex items-center gap-2 text-[10px] text-ui-text-muted">
              <span>Vol</span>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={item.volume}
                onChange={(e) => onVolumeChange(item.peerId, Number(e.target.value))}
                className="flex-1 accent-avatar-local"
              />
              <span>{Math.round(item.volume * 100)}%</span>
            </label>
          )}
        </div>
      ))}
    </aside>
  );
}
