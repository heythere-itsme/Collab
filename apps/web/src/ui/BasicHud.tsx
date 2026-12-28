/**
 * @fileoverview WAI-ARIA 1.2 glassmorphic room controls toolbar providing Room
 * status, Mute toggle, Screen Share toggle, Audio Radius debug toggle,
 * Telemetry toggle, Leave button, and keyboard focus isolation.
 * @module @collab/web/ui/BasicHud
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 * @see Step 3.2 — AudioContext autoplay recovery, ICE restarts, and ghost cleanup
 * @see Step 3.3 — Padded viewport culling and throttled FPS/RTT telemetry HUD
 * @see Step 4.2 — Safari/Firefox PannerNode quirks and WAI-ARIA keyboard navigation
 */

import type { ReactElement } from 'react';
import { soloDemoController } from '../engine/demo/SoloDemoController';
import { liveKitManager } from '../network/LiveKitManager';
import { useRoomStore } from '../store/useRoomStore';

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:ring-offset-1 focus-visible:ring-offset-canvas-bg';

/**
 * Floating glassmorphic toolbar rendered while connected to a room.
 */
export function BasicHud(): ReactElement {
  const roomName = useRoomStore((s) => s.roomName);
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const isMuted = useRoomStore((s) => s.isMuted);
  const listenOnly = useRoomStore((s) => s.listenOnly);
  const isDemoMode = useRoomStore((s) => s.isDemoMode);
  const isScreenSharing = useRoomStore((s) => s.isScreenSharing);
  const screenShareNotice = useRoomStore((s) => s.screenShareNotice);
  const showAudioRadius = useRoomStore((s) => s.showAudioRadius);
  const showTelemetry = useRoomStore((s) => s.showTelemetry);
  const error = useRoomStore((s) => s.error);
  const peerCount = useRoomStore((s) => Object.keys(s.remotePeers).length);
  const toggleAudioRadius = useRoomStore((s) => s.toggleAudioRadius);
  const toggleTelemetry = useRoomStore((s) => s.toggleTelemetry);

  const handleToggleMute = (): void => {
    void liveKitManager.toggleMute();
  };

  const handleToggleScreenShare = (): void => {
    void liveKitManager.toggleScreenShare();
  };

  const handleLeave = (): void => {
    if (isDemoMode) {
      void soloDemoController.stop();
      return;
    }
    void liveKitManager.leave();
  };

  return (
    <div
      data-ui-overlay="true"
      className="fixed top-3 right-3 z-20 flex flex-col items-end gap-2"
    >
      <div
        role="toolbar"
        aria-label="Room controls"
        className="flex items-center gap-2 rounded-xl border border-wall-fill/80 bg-canvas-bg/80 px-3 py-2 text-xs text-slate-100 shadow-xl backdrop-blur-md"
      >
        <span className="font-semibold text-avatar-local">{roomName}</span>
        {isDemoMode && (
          <span
            role="status"
            className="rounded bg-zone-highlight/20 px-1.5 py-0.5 text-[10px] font-semibold text-zone-highlight"
          >
            Solo Demo
          </span>
        )}
        {connectionStatus === 'reconnecting' && (
          <span
            role="status"
            aria-live="polite"
            className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300"
          >
            Reconnecting...
          </span>
        )}
        <span aria-live="polite" className="text-avatar-remote">
          {peerCount} {peerCount === 1 ? 'peer' : 'peers'}
        </span>

        <button
          type="button"
          onClick={toggleAudioRadius}
          aria-pressed={showAudioRadius}
          aria-label="Toggle spatial audio radius overlay"
          className={`rounded-lg border px-2.5 py-1 font-medium transition ${FOCUS_RING} ${
            showAudioRadius
              ? 'border-zone-highlight bg-zone-highlight/20 text-zone-highlight'
              : 'border-wall-fill text-slate-300 hover:bg-wall-fill/50'
          }`}
        >
          Audio Radius
        </button>

        <button
          type="button"
          onClick={toggleTelemetry}
          aria-pressed={showTelemetry}
          aria-label="Toggle performance telemetry HUD"
          className={`rounded-lg border px-2.5 py-1 font-medium transition ${FOCUS_RING} ${
            showTelemetry
              ? 'border-avatar-local bg-avatar-local/20 text-avatar-local'
              : 'border-wall-fill text-slate-300 hover:bg-wall-fill/50'
          }`}
        >
          Telemetry
        </button>

        <button
          type="button"
          onClick={handleToggleMute}
          disabled={listenOnly || isDemoMode}
          aria-pressed={isMuted}
          aria-label={isDemoMode ? 'Microphone disabled in solo demo' : listenOnly ? 'Microphone unavailable (listen-only mode)' : isMuted ? 'Unmute microphone' : 'Mute microphone'}
          className={`rounded-lg border border-wall-fill px-2.5 py-1 font-semibold text-white transition ${FOCUS_RING} ${
            listenOnly || isDemoMode
              ? 'cursor-not-allowed bg-wall-fill/50 opacity-60'
              : isMuted
                ? 'bg-wall-fill hover:bg-slate-600'
                : 'bg-zone-highlight text-canvas-bg hover:brightness-110'
          }`}
        >
          {isDemoMode ? 'Demo Mode' : listenOnly ? 'Listen-only' : isMuted ? 'Unmute' : 'Mute'}
        </button>

        <button
          type="button"
          onClick={handleToggleScreenShare}
          disabled={isDemoMode}
          aria-pressed={isScreenSharing}
          aria-label={isDemoMode ? 'Screen sharing unavailable in offline solo demo' : isScreenSharing ? 'Stop sharing screen' : 'Share screen'}
          className={`rounded-lg border border-wall-fill px-2.5 py-1 font-semibold transition ${FOCUS_RING} ${
            isDemoMode
              ? 'cursor-not-allowed opacity-50'
              : isScreenSharing
                ? 'bg-zone-highlight text-canvas-bg hover:brightness-110'
                : 'text-slate-100 hover:bg-wall-fill/50'
          }`}
        >
          {isScreenSharing ? 'Stop Share' : 'Share Screen'}
        </button>

        <button
          type="button"
          onClick={handleLeave}
          aria-label="Leave room"
          className={`rounded-lg border border-wall-fill px-2.5 py-1 text-slate-200 transition hover:bg-wall-fill/50 ${FOCUS_RING}`}
        >
          Leave
        </button>
      </div>

      {listenOnly && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-zone-highlight/70 bg-canvas-bg/90 px-3 py-1 text-[11px] text-zone-highlight backdrop-blur-md"
        >
          Microphone permission denied — joined in listen-only mode.
        </div>
      )}

      {screenShareNotice && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-avatar-local/70 bg-canvas-bg/90 px-3 py-1 text-[11px] text-avatar-local backdrop-blur-md"
        >
          {screenShareNotice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="max-w-xs rounded-lg border border-red-900/70 bg-red-950/90 px-3 py-1 text-[11px] text-red-200"
        >
          {error}
        </div>
      )}
    </div>
  );
}
