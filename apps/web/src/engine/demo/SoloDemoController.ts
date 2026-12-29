/**
 * @fileoverview 100% client-side offline Solo Demo controller spawning moving
 * AI bots whose synthesized Web Audio sources (`OscillatorNode` and
 * `AudioBufferSourceNode`) flow through the real `BiquadFilterNode` (lowpass)
 * + `PannerNode` (HRTF, inverse) + `GainNode` occlusion and zone-isolation graph.
 * Requires zero LiveKit SFU or Fastify backend and cleanly disposes every node,
 * buffer, and interval on exit.
 * @module @collab/web/engine/demo/SoloDemoController
 * @see Step 4.3 — Architecture docs, milestone tag guide, and offline solo demo mode
 */

import type { ActivityStatus } from '@collab/shared';
import { PHYSICS_CONFIG } from '../../config/physics.config';
import { useRoomStore } from '../../store/useRoomStore';
import {
  CLEAR_CUTOFF_FREQ_HZ,
  GAIN_SMOOTHING_TIME_CONSTANT_S,
  OCCLUDED_CUTOFF_FREQ_HZ,
  OCCLUDED_GAIN_MULTIPLIER,
  OCCLUSION_FREQ_TIME_CONSTANT_S,
  POSITION_SMOOTHING_TIME_CONSTANT_S,
} from '../audio/PeerAudioGraph';
import {
  applyListenerOrientation,
  applyListenerPosition,
  createCrossBrowserAudioContext,
} from '../audio/SpatialAudioEngine';
import { isLineOfSightOccluded } from '../physics/RaycastOcclusion';
import type { WorldPoint2D, WorldRect } from '../physics/TiledMapParser';
import { ZoneManager } from '../physics/ZoneManager';

/** Default demo passcode locking Private Pod 1 while Sora (AI) is inside (offline Solo Demo). */
export const DEMO_POD_PASSCODE = '1234';

/** Tick interval for AI bot patrol movement and occlusion updates (unit: milliseconds; 20Hz = 50ms). */
const DEMO_TICK_MS = 1000 / PHYSICS_CONFIG.tickRateHz;

/** Base carrier gain for synthesized bot voices so demos stay gentle on headphones (unit: linear gain). */
const BOT_VOICE_BASE_GAIN = 0.08;

/** Injectable runtime dependencies enabling headless Vitest verification. */
export interface SoloDemoOptions {
  readonly createAudioContext?: (() => AudioContext) | undefined;
  readonly now?: (() => number) | undefined;
}

interface DemoBotConfig {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'oscillator' | 'buffer';
  readonly baseFreqHz: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly radiusX: number;
  readonly radiusY: number;
  readonly speedRadPerSec: number;
  readonly initialPhase: number;
  readonly activityStatus: ActivityStatus;
  readonly joinedAgoMs: number;
}

interface ActiveDemoBot {
  readonly config: DemoBotConfig;
  readonly sourceNode: OscillatorNode | AudioBufferSourceNode;
  readonly voiceGainNode: GainNode;
  readonly filterNode: BiquadFilterNode;
  readonly pannerNode: PannerNode;
  readonly gainNode: GainNode;
  phase: number;
  x: number;
  y: number;
  seq: number;
  occluded: boolean;
}

const DEMO_BOT_CONFIGS: readonly DemoBotConfig[] = [
  {
    userId: 'demo-bot-open',
    displayName: 'Aria (AI)',
    kind: 'oscillator',
    baseFreqHz: 261.63, // C4 gentle sine hum patrolling Central Atrium
    centerX: 1420,
    centerY: 896,
    radiusX: 110,
    radiusY: 45,
    speedRadPerSec: 0.75,
    initialPhase: 0,
    activityStatus: 'working',
    joinedAgoMs: 18 * 60_000,
  },
  {
    userId: 'demo-bot-pillar',
    displayName: 'Marcus (AI)',
    kind: 'oscillator',
    baseFreqHz: 329.63, // E4 behind atrium_reception_desk for instant wall-occlusion muffling
    centerX: 1280,
    centerY: 650,
    radiusX: 90,
    radiusY: 14,
    speedRadPerSec: -0.6,
    initialPhase: 1.4,
    activityStatus: 'idle',
    joinedAgoMs: 42 * 60_000,
  },
  {
    userId: 'demo-bot-booth',
    displayName: 'Sora (AI)',
    kind: 'buffer',
    baseFreqHz: 392.0, // G4 filtered pulsing buffer inside Private Pod 1
    centerX: 192,
    centerY: 176,
    radiusX: 60,
    radiusY: 16,
    speedRadPerSec: 0.9,
    initialPhase: 2.6,
    activityStatus: 'dnd',
    joinedAgoMs: 7 * 60_000,
  },
] as const;

function applyPannerCompat(
  panner: PannerNode,
  x: number,
  y: number,
  currentTime: number,
  immediate: boolean,
): void {
  const compat = panner as PannerNode & {
    positionX?: AudioParam;
    positionY?: AudioParam;
    positionZ?: AudioParam;
    setPosition?: (px: number, py: number, pz: number) => void;
  };
  if (compat.positionX && compat.positionY && compat.positionZ) {
    if (immediate) {
      compat.positionX.value = x;
      compat.positionY.value = 0;
      compat.positionZ.value = y;
    } else {
      compat.positionX.setTargetAtTime(x, currentTime, POSITION_SMOOTHING_TIME_CONSTANT_S);
      compat.positionY.setTargetAtTime(0, currentTime, POSITION_SMOOTHING_TIME_CONSTANT_S);
      compat.positionZ.setTargetAtTime(y, currentTime, POSITION_SMOOTHING_TIME_CONSTANT_S);
    }
    return;
  }
  compat.setPosition?.(x, 0, y);
}

/**
 * Generates a softly modulated 1-second mono `AudioBuffer` simulating a warm
 * speech-cadence tone for `AudioBufferSourceNode` demo playback.
 */
function createCadenceAudioBuffer(context: AudioContext, freqHz: number): AudioBuffer {
  const sampleRate = context.sampleRate || 44_100;
  const length = sampleRate;
  const buffer = context.createBuffer(1, length, sampleRate);
  const channel = buffer.getChannelData(0);

  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const syllableEnvelope = 0.35 + 0.65 * Math.pow(Math.max(0, Math.sin(Math.PI * 2 * 1.5 * t)), 2);
    const fundamental = Math.sin(Math.PI * 2 * freqHz * t);
    const harmonic = 0.25 * Math.sin(Math.PI * 2 * freqHz * 2 * t);
    channel[i] = (fundamental + harmonic) * syllableEnvelope * 0.6;
  }

  return buffer;
}

/**
 * Manages the offline client-side solo demo session with patrolling AI bots.
 */
export class SoloDemoController {
  private readonly createAudioContext: () => AudioContext;
  private readonly now: () => number;

  private active = false;
  private previousRoomName = 'lobby-1';
  private context: AudioContext | null = null;
  private zoneManager: ZoneManager | null = null;
  private walls: readonly WorldRect[] = [];
  private listenerPos: WorldPoint2D = { x: 640, y: 400 };
  private bots: ActiveDemoBot[] = [];
  private readonly botVolumes = new Map<string, number>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: SoloDemoOptions = {}) {
    this.createAudioContext = options.createAudioContext ?? (() => createCrossBrowserAudioContext());
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Returns `true` while the offline solo demo session is active.
   */
  isActive(): boolean {
    return this.active;
  }

  /**
   * Starts the offline demo immediately inside a user gesture handler, spawning
   * 3 AI bots wired through real `BiquadFilterNode -> PannerNode -> GainNode`.
   */
  async start(): Promise<void> {
    if (this.active) {
      await this.stop();
    }

    const store = useRoomStore.getState();
    const floorplan = store.floorplan;
    this.walls = floorplan?.walls ?? [];
    this.zoneManager = new ZoneManager(floorplan?.privateZones ?? []);
    this.listenerPos = {
      x: store.localPosition.x || floorplan?.defaultSpawn.x || 640,
      y: store.localPosition.y || floorplan?.defaultSpawn.y || 400,
    };

    const context = this.createAudioContext();
    this.context = context;
    applyListenerOrientation(context.listener, 0, 0, -1, 0, 1, 0);
    applyListenerPosition(
      context.listener,
      this.listenerPos.x,
      this.listenerPos.y,
      context.currentTime,
      POSITION_SMOOTHING_TIME_CONSTANT_S,
      true,
    );

    if (context.state === 'suspended' && typeof context.resume === 'function') {
      await context.resume().catch(() => undefined);
    }

    this.active = true;
    this.previousRoomName = store.roomName === 'solo-demo' ? 'lobby-1' : store.roomName;
    store.setRoomName('solo-demo');
    store.setDemoMode(true);
    store.setLocalJoinedAt(this.now());
    store.setMuted(true);
    store.setListenOnly(false);
    store.setConnectionStatus('connected', null);
    // Seed realistic map hierarchy roles so clicking any AI bot avatar shows full profile details.
    store.setAccessSnapshot({
      roomId: 'solo-demo',
      creatorId: 'demo-bot-open',
      roles: [
        { roleId: 'role-mod', name: 'Host', badgeColorToken: 'avatarLocal', permissions: [], priority: 900 },
        { roleId: 'role-eng', name: 'Engineer', badgeColorToken: 'zoneHighlight', permissions: [], priority: 500 },
        { roleId: 'role-design', name: 'Designer', badgeColorToken: 'avatarRemote', permissions: [], priority: 400 },
        { roleId: 'role-member', name: 'Member', badgeColorToken: 'uiTextMuted', permissions: [], priority: 100 },
      ],
      members: {
        'demo-bot-open': {
          userId: 'demo-bot-open',
          roleIds: ['role-mod', 'role-design'],
          allowOverrides: [],
          denyOverrides: [],
          effectivePermissions: [],
          highestPriority: 900,
          isCreator: true,
          customTags: ['Host'],
          statusTag: 'Leading',
        },
        'demo-bot-pillar': {
          userId: 'demo-bot-pillar',
          roleIds: ['role-eng'],
          allowOverrides: [],
          denyOverrides: [],
          effectivePermissions: [],
          highestPriority: 500,
          isCreator: false,
          customTags: ['Backend'],
          statusTag: 'Coffee',
        },
        'demo-bot-booth': {
          userId: 'demo-bot-booth',
          roleIds: ['role-design'],
          allowOverrides: [],
          denyOverrides: [],
          effectivePermissions: [],
          highestPriority: 400,
          isCreator: false,
          statusTag: 'Focus',
        },
        [store.identity]: {
          userId: store.identity,
          roleIds: ['role-member'],
          allowOverrides: [],
          denyOverrides: [],
          effectivePermissions: [],
          highestPriority: 100,
          isCreator: false,
        },
      },
      serverMuted: {},
    });
    store.appendChatMessage({
      id: `demo-welcome-${this.now()}`,
      roomId: 'solo-demo',
      senderId: 'demo-system',
      senderName: 'Demo Guide',
      scope: 'proximity',
      channel: 'proximity',
      tags: [],
      mentions: [],
      body: 'Offline Solo Demo active! Walk toward Marcus (behind the reception desk) for occlusion muffling, or walk to Private Pod 1 (occupied by Sora — enter demo code 1234 to unlock).',
      sentAt: this.now(),
    });

    // Close Private Pod 1 by default in Solo Demo so users can test the shutter door & passcode gate offline.
    store.setPrivateRoomState({
      zoneId: 'private-pod-1',
      ownerId: 'demo-bot-booth',
      isLocked: true,
      accessMode: 'code_locked',
      hasPasscode: true,
      lockGeneration: 1,
      showNamesToOutsiders: false,
      allowBypassForOwnerOrInvite: false,
      allowKnocks: true,
      allowWalkIns: false,
      occupantCount: 1,
      occupants: [],
      invitedUserIds: [],
      pendingKnocks: [],
      hasPendingKnocks: false,
      hasActiveGrant: false,
      canEnter: false,
    });

    this.bots = DEMO_BOT_CONFIGS.map((config) => this.createBot(context, config));

    // Seed initial peer positions and zones immediately.
    this.stepBots(0);

    this.tickTimer = setInterval(() => {
      this.stepBots(DEMO_TICK_MS / 1000);
    }, DEMO_TICK_MS);
  }

  /**
   * Updates the local listener coordinate inside the offline demo audio graph.
   */
  setListenerPosition(x: number, y: number): void {
    this.listenerPos = { x, y };
    if (!this.active || !this.context) {
      return;
    }

    applyListenerPosition(
      this.context.listener,
      x,
      y,
      this.context.currentTime,
      POSITION_SMOOTHING_TIME_CONSTANT_S,
      false,
    );
    this.updateBotAudioStates();
  }

  /**
   * Returns the number of active synthesized `PannerNode` bot graphs.
   */
  getActiveBotCount(): number {
    return this.bots.length;
  }

  /**
   * Adjusts an individual AI bot's output gain (`0..2`) so the profile card's
   * Mute/Unmute button genuinely silences demo bot voices offline.
   */
  setBotVolume(userId: string, volume: number): void {
    this.botVolumes.set(userId, Math.min(2, Math.max(0, volume)));
    this.updateBotAudioStates();
  }

  /**
   * Offline passcode check for Solo Demo so the sliding shutter door and
   * `PasscodeGateDialog` can be tested with zero backend running.
   */
  verifyDemoPodPasscode(zoneId: string, candidate: string): { readonly ok: boolean; readonly error?: string } {
    const trimmed = candidate.trim();
    if (zoneId === 'private-pod-1' && trimmed === DEMO_POD_PASSCODE) {
      const store = useRoomStore.getState();
      const existing = store.privateRooms[zoneId];
      if (existing) {
        store.setPrivateRoomState({
          ...existing,
          hasActiveGrant: true,
          canEnter: true,
        });
      }
      return { ok: true };
    }
    return { ok: false, error: `Incorrect access code (Solo Demo hint: ${DEMO_POD_PASSCODE}).` };
  }

  /**
   * Stops every bot oscillator/buffer, clears the patrol timer, disconnects all
   * Web Audio nodes, closes the demo `AudioContext`, and resets store state.
   */
  async stop(): Promise<void> {
    if (!this.active && !this.context && this.bots.length === 0) {
      return;
    }
    this.active = false;

    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }

    for (const bot of this.bots) {
      try {
        bot.sourceNode.stop();
      } catch {
        // Source may already be stopped in edge cases.
      }
      bot.sourceNode.disconnect();
      bot.voiceGainNode.disconnect();
      bot.filterNode.disconnect();
      bot.pannerNode.disconnect();
      bot.gainNode.disconnect();
    }
    this.bots = [];
    this.botVolumes.clear();
    this.zoneManager?.clear();
    this.zoneManager = null;
    this.walls = [];

    if (this.context) {
      const ctx = this.context;
      this.context = null;
      await ctx.close().catch(() => undefined);
    }

    const restoreRoom = this.previousRoomName || 'lobby-1';
    useRoomStore.getState().resetSession();
    useRoomStore.getState().setRoomName(restoreRoom);
  }

  private createBot(context: AudioContext, config: DemoBotConfig): ActiveDemoBot {
    let sourceNode: OscillatorNode | AudioBufferSourceNode;
    if (config.kind === 'buffer' && typeof context.createBuffer === 'function') {
      const bufferSource = context.createBufferSource();
      bufferSource.buffer = createCadenceAudioBuffer(context, config.baseFreqHz);
      bufferSource.loop = true;
      sourceNode = bufferSource;
    } else {
      const osc = context.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = config.baseFreqHz;
      sourceNode = osc;
    }

    const voiceGainNode = context.createGain();
    voiceGainNode.gain.value = BOT_VOICE_BASE_GAIN;

    const filterNode = context.createBiquadFilter();
    filterNode.type = 'lowpass';
    filterNode.Q.value = Math.SQRT1_2;
    filterNode.frequency.value = CLEAR_CUTOFF_FREQ_HZ;

    const pannerNode = context.createPanner();
    try {
      pannerNode.panningModel = 'HRTF';
    } catch {
      pannerNode.panningModel = 'equalpower';
    }
    pannerNode.distanceModel = 'inverse';
    pannerNode.refDistance = PHYSICS_CONFIG.refDistance;
    pannerNode.maxDistance = PHYSICS_CONFIG.maxDistance;
    pannerNode.rolloffFactor = PHYSICS_CONFIG.rolloffFactor;

    const gainNode = context.createGain();
    gainNode.gain.value = 1;

    const initX = config.centerX + Math.cos(config.initialPhase) * config.radiusX;
    const initY = config.centerY + Math.sin(config.initialPhase) * config.radiusY;
    applyPannerCompat(pannerNode, initX, initY, context.currentTime, true);

    // Real spatial audio graph:
    // Source -> voiceGain -> BiquadFilterNode (lowpass) -> PannerNode (HRTF) -> GainNode -> destination
    sourceNode.connect(voiceGainNode);
    voiceGainNode.connect(filterNode);
    filterNode.connect(pannerNode);
    pannerNode.connect(gainNode);
    gainNode.connect(context.destination);

    sourceNode.start();

    useRoomStore.getState().upsertRemotePeer({
      userId: config.userId,
      displayName: config.displayName,
      x: initX,
      y: initY,
      joinedAt: this.now() - config.joinedAgoMs,
      activityStatus: config.activityStatus,
      lastActiveAt: this.now(),
      lastSeq: 0,
      lastTs: this.now(),
    });

    return {
      config,
      sourceNode,
      voiceGainNode,
      filterNode,
      pannerNode,
      gainNode,
      phase: config.initialPhase,
      x: initX,
      y: initY,
      seq: 0,
      occluded: false,
    };
  }

  private stepBots(dtSeconds: number): void {
    if (!this.active || !this.context) {
      return;
    }

    const store = useRoomStore.getState();
    const ts = this.now();

    for (const bot of this.bots) {
      bot.phase += bot.config.speedRadPerSec * dtSeconds;
      bot.x = bot.config.centerX + Math.cos(bot.phase) * bot.config.radiusX;
      bot.y = bot.config.centerY + Math.sin(bot.phase) * bot.config.radiusY;
      bot.seq += 1;

      applyPannerCompat(bot.pannerNode, bot.x, bot.y, this.context.currentTime, dtSeconds === 0);
      store.applyRemotePosition(bot.config.userId, bot.x, bot.y, bot.seq, ts);

      const zone = this.zoneManager?.updateEntityPosition(bot.config.userId, { x: bot.x, y: bot.y }) ?? null;
      store.setPeerZone(bot.config.userId, zone);
    }

    this.updateBotAudioStates();
  }

  private updateBotAudioStates(): void {
    if (!this.context) {
      return;
    }

    const nowTime = this.context.currentTime;
    const listenerZone = this.zoneManager?.updateEntityPosition('__listener__', this.listenerPos) ?? null;

    for (const bot of this.bots) {
      const botPos = { x: bot.x, y: bot.y };
      const botZone = this.zoneManager?.updateEntityPosition(bot.config.userId, botPos) ?? null;
      const dist = Math.hypot(botPos.x - this.listenerPos.x, botPos.y - this.listenerPos.y);
      const distanceGain = dist <= PHYSICS_CONFIG.maxDistance ? 1 : 0;
      const zoneGain = this.zoneManager ? this.zoneManager.getIsolationGain(listenerZone, botZone) : 1;

      let targetGain = distanceGain * zoneGain * (this.botVolumes.get(bot.config.userId) ?? 1);
      if (targetGain > 0 && this.walls.length > 0) {
        const occluded = isLineOfSightOccluded(this.listenerPos, botPos, this.walls);
        if (occluded !== bot.occluded) {
          bot.occluded = occluded;
          bot.filterNode.frequency.setTargetAtTime(
            occluded ? OCCLUDED_CUTOFF_FREQ_HZ : CLEAR_CUTOFF_FREQ_HZ,
            nowTime,
            OCCLUSION_FREQ_TIME_CONSTANT_S,
          );
        }
        if (occluded) {
          targetGain *= OCCLUDED_GAIN_MULTIPLIER;
        }
      }

      bot.gainNode.gain.setTargetAtTime(targetGain, nowTime, GAIN_SMOOTHING_TIME_CONSTANT_S);
    }
  }
}

/** Shared singleton offline demo controller. */
export const soloDemoController = new SoloDemoController();
