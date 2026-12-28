/**
 * @fileoverview Glassmorphic banner displayed when the browser suspends or
 * interrupts audio (`AudioContext` `'suspended'` or iOS Safari `'interrupted'`),
 * recovering both Web Audio (`audioCtx.resume()`) and LiveKit (`room.startAudio()`)
 * inside a user gesture handler.
 * @module @collab/web/ui/AudioResumeBanner
 * @see Step 3.2 — AudioContext autoplay recovery, ICE restarts, and ghost cleanup
 */

import { useState, type ReactElement } from 'react';
import { spatialAudioEngine } from '../engine/audio/SpatialAudioEngine';
import { liveKitManager } from '../network/LiveKitManager';
import { useRoomStore } from '../store/useRoomStore';

/**
 * Prompts the user to click once to resume blocked or interrupted room audio.
 */
export function AudioResumeBanner(): ReactElement | null {
  const audioBlocked = useRoomStore((s) => s.audioBlocked);
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const setAudioBlocked = useRoomStore((s) => s.setAudioBlocked);
  const [resuming, setResuming] = useState(false);

  if (!audioBlocked || (connectionStatus !== 'connected' && connectionStatus !== 'reconnecting')) {
    return null;
  }

  const handleResume = async (): Promise<void> => {
    setResuming(true);
    try {
      await Promise.allSettled([
        spatialAudioEngine.unlock(),
        liveKitManager.startAudio(),
      ]);
      setAudioBlocked(spatialAudioEngine.isAudioBlocked());
    } finally {
      setResuming(false);
    }
  };

  return (
    <div
      role="alert"
      data-ui-overlay="true"
      className="fixed top-16 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-amber-400/60 bg-canvas-bg/95 px-4 py-2 text-xs text-amber-100 shadow-2xl backdrop-blur-md"
    >
      <span>Audio paused by browser autoplay or system interruption.</span>
      <button
        type="button"
        onClick={() => void handleResume()}
        disabled={resuming}
        className="rounded-lg bg-amber-400 px-3 py-1 font-semibold text-canvas-bg transition hover:brightness-110 disabled:opacity-60"
      >
        {resuming ? 'Resuming...' : 'Enable Audio'}
      </button>
    </div>
  );
}
