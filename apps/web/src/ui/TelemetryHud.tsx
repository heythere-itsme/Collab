/**
 * @fileoverview Toggleable glassmorphic telemetry HUD displaying live FPS,
 * throttled 1Hz WebRTC RTT (ms), active `PannerNode` count, and culled sprite
 * and tile counts.
 * @module @collab/web/ui/TelemetryHud
 * @see Step 3.3 — Padded viewport culling and throttled FPS/RTT telemetry HUD
 */

import { useEffect, useState, type ReactElement } from 'react';
import { spatialAudioEngine } from '../engine/audio/SpatialAudioEngine';
import { soloDemoController } from '../engine/demo/SoloDemoController';
import { liveKitManager } from '../network/LiveKitManager';
import {
  readCullingStats,
  StatsCollector,
  type TelemetrySnapshot,
} from '../network/StatsCollector';
import { useRoomStore } from '../store/useRoomStore';

/** Shared frame-counter handle ticked from `StageManager` with zero overhead. */
export const telemetryCollector = new StatsCollector({
  getStatsReport: () => liveKitManager.getPeerConnectionStats(),
  getActivePannerCount: () =>
    soloDemoController.isActive()
      ? soloDemoController.getActiveBotCount()
      : spatialAudioEngine.getActivePeerCount(),
  getCullingStats: () => readCullingStats(),
});

const INITIAL_SNAPSHOT: TelemetrySnapshot = {
  fps: 0,
  rttMs: null,
  activePannerCount: 0,
  culledSprites: 0,
  totalSprites: 0,
  culledTiles: 0,
  totalTiles: 0,
};

/**
 * Glassmorphic diagnostics panel mounted only when `showTelemetry` is enabled.
 */
export function TelemetryHud(): ReactElement | null {
  const showTelemetry = useRoomStore((s) => s.showTelemetry);
  const [stats, setStats] = useState<TelemetrySnapshot>(INITIAL_SNAPSHOT);

  useEffect(() => {
    if (!showTelemetry) {
      telemetryCollector.stop();
      return;
    }

    const unsubscribe = telemetryCollector.subscribe(setStats);
    telemetryCollector.start();

    return () => {
      unsubscribe();
      telemetryCollector.stop();
    };
  }, [showTelemetry]);

  if (!showTelemetry) {
    return null;
  }

  return (
    <aside
      aria-label="Performance telemetry"
      data-ui-overlay="true"
      className="fixed top-16 right-3 z-20 w-56 space-y-1.5 rounded-xl border border-wall-fill/80 bg-canvas-bg/85 p-3 font-mono text-[11px] text-slate-200 shadow-xl backdrop-blur-md"
    >
      <div className="flex items-center justify-between border-b border-wall-fill/60 pb-1 text-[10px] font-sans font-semibold tracking-wider text-avatar-local uppercase">
        <span>Telemetry</span>
        <span className="text-slate-400">1Hz</span>
      </div>

      <dl className="grid grid-cols-2 gap-y-1">
        <dt className="text-slate-400">FPS</dt>
        <dd className="text-right font-semibold text-zone-highlight">{stats.fps}</dd>

        <dt className="text-slate-400">WebRTC RTT</dt>
        <dd className="text-right font-semibold text-avatar-local">
          {stats.rttMs !== null ? `${stats.rttMs.toFixed(1)} ms` : '—'}
        </dd>

        <dt className="text-slate-400">PannerNodes</dt>
        <dd className="text-right font-semibold text-avatar-remote">
          {stats.activePannerCount}
        </dd>

        <dt className="text-slate-400">Culled Sprites</dt>
        <dd className="text-right font-semibold">
          {stats.culledSprites} / {stats.totalSprites}
        </dd>

        <dt className="text-slate-400">Culled Tiles</dt>
        <dd className="text-right font-semibold">
          {stats.culledTiles} / {stats.totalTiles}
        </dd>
      </dl>
    </aside>
  );
}
