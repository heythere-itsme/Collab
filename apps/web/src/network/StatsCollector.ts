/**
 * @fileoverview Throttled performance and WebRTC telemetry collector sampling
 * rolling FPS, `RTCPeerConnection.getStats()` round-trip time (1Hz max),
 * active `PannerNode` count, and viewport-culled sprite/tile counts.
 * @module @collab/web/network/StatsCollector
 * @see Step 3.3 — Padded viewport culling and throttled FPS/RTT telemetry HUD
 */

/** Minimum interval between `RTCPeerConnection.getStats()` calls (unit: milliseconds; 1000ms = 1Hz). */
export const STATS_POLL_INTERVAL_MS = 1000;

/** Viewport culling counters reported by `StageManager`. */
export interface CullingStats {
  readonly culledSprites: number;
  readonly totalSprites: number;
  readonly culledTiles: number;
  readonly totalTiles: number;
}

/** Snapshot rendered by `TelemetryHud`. */
export interface TelemetrySnapshot {
  readonly fps: number;
  readonly rttMs: number | null;
  readonly activePannerCount: number;
  readonly culledSprites: number;
  readonly totalSprites: number;
  readonly culledTiles: number;
  readonly totalTiles: number;
}

/** Injectable data sources enabling deterministic testing without a browser. */
export interface StatsCollectorSources {
  readonly getStatsReport: () => Promise<RTCStatsReport | null>;
  readonly getActivePannerCount: () => number;
  readonly getCullingStats: () => CullingStats;
  readonly now?: (() => number) | undefined;
}

interface CandidatePairReportLike {
  readonly type?: string;
  readonly state?: string;
  readonly nominated?: boolean;
  readonly selected?: boolean;
  readonly currentRoundTripTime?: number;
}

/**
 * Extracts round-trip time in milliseconds from a WebRTC `RTCStatsReport`
 * by preferring the active nominated/selected succeeded ICE candidate pair.
 */
export function extractRttMsFromStats(report: RTCStatsReport | Iterable<CandidatePairReportLike> | null): number | null {
  if (!report) {
    return null;
  }

  let fallbackRttSec: number | null = null;
  const entries =
    typeof (report as RTCStatsReport).values === 'function'
      ? (report as RTCStatsReport).values()
      : (report as Iterable<CandidatePairReportLike>);

  for (const raw of entries) {
    const stat = raw as CandidatePairReportLike;
    if (stat.type !== 'candidate-pair' || typeof stat.currentRoundTripTime !== 'number') {
      continue;
    }
    if (!Number.isFinite(stat.currentRoundTripTime) || stat.currentRoundTripTime < 0) {
      continue;
    }

    if (stat.state === 'succeeded' && (stat.nominated === true || stat.selected === true)) {
      return Math.round(stat.currentRoundTripTime * 1000 * 10) / 10;
    }
    if (stat.state === 'succeeded' && fallbackRttSec === null) {
      fallbackRttSec = stat.currentRoundTripTime;
    }
  }

  return fallbackRttSec !== null ? Math.round(fallbackRttSec * 1000 * 10) / 10 : null;
}

/**
 * Collects live FPS and throttled 1Hz WebRTC/audio/culling telemetry with
 * negligible overhead (<1% CPU) and zero per-frame `getStats()` invocations.
 */
export class StatsCollector {
  private readonly sources: StatsCollectorSources;
  private readonly now: () => number;
  private readonly listeners = new Set<(snapshot: TelemetrySnapshot) => void>();

  private timer: ReturnType<typeof setInterval> | null = null;
  private statsInFlight = false;
  private lastStatsPollMs = Number.NEGATIVE_INFINITY;
  private frameCount = 0;
  private windowStartMs = 0;
  private lastRttMs: number | null = null;
  private lastFps = 0;

  constructor(sources: StatsCollectorSources) {
    this.sources = sources;
    this.now = sources.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  }

  /**
   * Increments the lightweight frame counter (safe to call inside Pixi's ticker).
   */
  recordFrame(): void {
    this.frameCount += 1;
  }

  /**
   * Subscribes a listener to 1Hz telemetry snapshots.
   */
  subscribe(listener: (snapshot: TelemetrySnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Begins 1Hz telemetry sampling. Calling `start()` while already running is a no-op.
   */
  start(): void {
    if (this.timer !== null) {
      return;
    }

    this.frameCount = 0;
    this.windowStartMs = this.now();

    void this.pollOnce();
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, STATS_POLL_INTERVAL_MS);
  }

  /**
   * Stops all telemetry polling timers immediately so hidden overlays incur zero cost.
   */
  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.frameCount = 0;
  }

  /**
   * Performs one throttled telemetry snapshot cycle. Calling `pollOnce()` faster
   * than `STATS_POLL_INTERVAL_MS` never triggers duplicate `getStats()` queries.
   */
  async pollOnce(): Promise<TelemetrySnapshot> {
    const currentMs = this.now();
    const elapsedMs = Math.max(1, currentMs - this.windowStartMs);
    if (this.windowStartMs > 0 && currentMs > this.windowStartMs) {
      this.lastFps = Math.round((this.frameCount * 1000) / elapsedMs);
    }
    this.frameCount = 0;
    this.windowStartMs = currentMs;

    // WHY: `RTCPeerConnection.getStats()` serializes internal WebRTC metrics
    // across IPC/worker boundaries. Strictly throttling it to 1Hz (1000ms) and
    // preventing overlapping in-flight promises keeps telemetry overhead <1%.
    if (!this.statsInFlight && currentMs - this.lastStatsPollMs >= STATS_POLL_INTERVAL_MS) {
      this.statsInFlight = true;
      this.lastStatsPollMs = currentMs;
      try {
        const report = await this.sources.getStatsReport();
        this.lastRttMs = extractRttMsFromStats(report);
      } catch {
        this.lastRttMs = null;
      } finally {
        this.statsInFlight = false;
      }
    }

    const culling = this.sources.getCullingStats();
    const snapshot: TelemetrySnapshot = {
      fps: this.lastFps,
      rttMs: this.lastRttMs,
      activePannerCount: this.sources.getActivePannerCount(),
      culledSprites: culling.culledSprites,
      totalSprites: culling.totalSprites,
      culledTiles: culling.culledTiles,
      totalTiles: culling.totalTiles,
    };

    for (const listener of this.listeners) {
      listener(snapshot);
    }

    return snapshot;
  }
}

let activeCullingStatsProvider: () => CullingStats = () => ({
  culledSprites: 0,
  totalSprites: 0,
  culledTiles: 0,
  totalTiles: 0,
});

/**
 * Registers the live `StageManager` culling stats callback for the singleton collector.
 */
export function registerCullingStatsProvider(provider: () => CullingStats): void {
  activeCullingStatsProvider = provider;
}

/**
 * Reads the latest culling counters from the active stage (if mounted).
 */
export function readCullingStats(): CullingStats {
  return activeCullingStatsProvider();
}
