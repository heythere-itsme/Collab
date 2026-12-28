/**
 * @fileoverview Discord-style 16:9 aspect-locked video tile supporting camera
 * tracks, first-class screen-share tiles with `"LIVE"` badge, active-speaker
 * glow border, username/mute/deafen overlays, connection quality bars, pin
 * button, hover/right-click per-peer volume slider, and avatar-card fallback
 * when camera is off or denied (`NotAllowedError`).
 * @module @collab/web/ui/video/VideoTile
 * @see F1.5 — Discord-style video call rooms
 */

import type { LocalVideoTrack, RemoteVideoTrack } from 'livekit-client';
import { useEffect, useRef, useState, type ReactElement } from 'react';

export interface VideoTileItem {
  readonly id: string;
  readonly peerId: string;
  readonly displayName: string;
  readonly isLocal: boolean;
  readonly isScreenShare: boolean;
  readonly isSpeaking: boolean;
  readonly isMuted: boolean;
  readonly isDeafened?: boolean;
  readonly isPinned: boolean;
  readonly cameraDenied?: boolean;
  readonly quality: 'excellent' | 'good' | 'poor' | 'unknown';
  readonly volume: number;
  readonly roleBadgeName?: string | undefined;
  readonly roleBadgeColor?: string | undefined;
  readonly customTags?: readonly string[] | undefined;
  readonly statusTag?: string | null | undefined;
  readonly isServerMuted?: boolean | undefined;
  readonly track: RemoteVideoTrack | LocalVideoTrack | null;
}

export interface VideoTileProps {
  readonly item: VideoTileItem;
  readonly onPinToggle: (tileId: string) => void;
  readonly onVolumeChange?: ((peerId: string, volume: number) => void) | undefined;
  readonly compact?: boolean | undefined;
}

function QualityBars({ quality }: { readonly quality: VideoTileItem['quality'] }): ReactElement {
  const filled =
    quality === 'excellent' ? 3 : quality === 'good' ? 2 : quality === 'poor' ? 1 : 0;
  const color =
    quality === 'poor' ? 'bg-amber-400' : filled > 0 ? 'bg-zone-highlight' : 'bg-slate-600';

  return (
    <span className="flex items-end gap-0.5" aria-label={`Connection quality: ${quality}`}>
      {[6, 10, 14].map((h, i) => (
        <span
          key={h}
          style={{ height: `${h}px` }}
          className={`w-1 rounded-sm ${i < filled ? color : 'bg-slate-600/60'}`}
        />
      ))}
    </span>
  );
}

export function VideoTile({
  item,
  onPinToggle,
  onVolumeChange,
  compact = false,
}: VideoTileProps): ReactElement {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [showVolume, setShowVolume] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    const track = item.track;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [item.track]);

  const initials = item.displayName
    .split(/\s+/)
    .map((p) => p[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div
      onMouseEnter={() => setShowVolume(true)}
      onMouseLeave={() => setShowVolume(false)}
      onContextMenu={(e) => {
        if (!item.isLocal && onVolumeChange) {
          e.preventDefault();
          setShowVolume((prev) => !prev);
        }
      }}
      className={`group relative aspect-video w-full overflow-hidden rounded-xl border-2 bg-ui-surface transition ${
        item.isSpeaking
          ? 'speaker-pulse border-zone-highlight'
          : 'border-ui-border'
      }`}
    >
      {item.track ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={item.isLocal}
          className={`h-full w-full ${item.isScreenShare ? 'object-contain' : 'object-cover'}`}
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-ui-surface">
          <div className="font-pixel flex h-16 w-16 items-center justify-center rounded-xl border-2 border-avatar-local/50 bg-avatar-local/15 text-lg font-bold text-avatar-local">
            {initials || '?'}
          </div>
          {item.cameraDenied && (
            <span className="text-[10px] text-ui-amber">Camera denied — voice only</span>
          )}
        </div>
      )}

      {/* Top badges */}
      <div className="pointer-events-none absolute top-2 left-2 flex items-center gap-1.5">
        {item.isScreenShare && (
          <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white uppercase">
            LIVE
          </span>
        )}
        {item.isPinned && (
          <span className="rounded bg-avatar-local px-1.5 py-0.5 text-[10px] font-semibold text-canvas-bg">
            Pinned
          </span>
        )}
      </div>

      {/* Pin action */}
      <button
        type="button"
        onClick={() => onPinToggle(item.id)}
        aria-pressed={item.isPinned}
        aria-label={item.isPinned ? `Unpin ${item.displayName}` : `Pin ${item.displayName}`}
        className="absolute top-2 right-2 rounded-md border border-wall-fill/80 bg-canvas-bg/85 px-2 py-0.5 text-[10px] font-semibold text-slate-100 opacity-85 transition hover:bg-avatar-local hover:text-canvas-bg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none group-hover:opacity-100"
      >
        {item.isPinned ? 'Unpin' : 'Pin'}
      </button>

      {/* Bottom-left frosted identity pill */}
      <div className="pointer-events-none absolute bottom-2 left-2 flex max-w-[75%] items-center gap-1.5 rounded-md border border-ui-border bg-ui-panel/85 px-2 py-1 text-[11px] font-semibold text-ui-text backdrop-blur-xs">
        <span className="truncate">
          {item.displayName}
          {item.isLocal ? ' (You)' : ''}
          {item.isScreenShare ? ' · Screen' : ''}
        </span>
        {item.roleBadgeName && (
          <span
            className="font-pixel shrink-0 rounded px-1 text-[8px] font-bold text-ui-panel"
            style={{ backgroundColor: item.roleBadgeColor ?? 'var(--color-avatar-remote)' }}
          >
            {item.roleBadgeName}
          </span>
        )}
        {item.customTags?.slice(0, 1).map((tag) => (
          <span
            key={tag}
            className="font-pixel shrink-0 rounded border border-avatar-remote/60 bg-avatar-remote/20 px-1 text-[8px] text-avatar-remote"
          >
            {tag}
          </span>
        ))}
        {item.isServerMuted && (
          <span className="font-pixel shrink-0 rounded bg-ui-amber-bg px-1 text-[8px] text-ui-amber">
            SrvMuted
          </span>
        )}
        {item.isMuted && (
          <span aria-label="Muted" className="text-[10px] text-red-400">
            🔇
          </span>
        )}
        {item.isDeafened && (
          <span aria-label="Deafened" className="text-[10px] text-amber-300">
            🎧
          </span>
        )}
      </div>

      {/* Bottom-right connection quality */}
      <div className="pointer-events-none absolute right-2 bottom-2 rounded bg-canvas-bg/70 p-1">
        <QualityBars quality={item.quality} />
      </div>

      {/* Per-peer volume slider (hover or right-click) */}
      {!compact && !item.isLocal && onVolumeChange && showVolume && (
        <label className="absolute right-2 bottom-9 flex items-center gap-1.5 rounded-lg border border-wall-fill bg-canvas-bg/95 px-2 py-1 text-[10px] text-slate-200 shadow-lg">
          <span>Vol</span>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={item.volume}
            onChange={(e) => onVolumeChange(item.peerId, Number(e.target.value))}
            aria-label={`Volume for ${item.displayName}`}
            className="w-16 accent-sky-400"
          />
          <span>{Math.round(item.volume * 100)}%</span>
        </label>
      )}
    </div>
  );
}
