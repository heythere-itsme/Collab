/**
 * @fileoverview Pure proximity trigger state machine for compact private pod
 * gates (P1.2). Fires the Passcode Gate Dialog only after an unauthorized
 * outsider dwells inside a locked pod's `gateTrigger` strip for `~400ms` (or
 * presses `E` / clicks the gate immediately). Enforces a `10s` per-pod cooldown
 * after Cancel / `Esc`, re-arms upon leaving the trigger strip, and suppresses
 * auto-open while typing in inputs, inside a video-room overlay, or while
 * another modal is open.
 * @module @collab/web/engine/physics/GateTriggerController
 * @see P1.2 — Approach-triggered passcode gate dialog & occupied access lock
 */

import type { GateTrigger } from '@collab/shared';
import type { PrivateZone, WorldPoint2D } from './TiledMapParser';

/** Dwell duration inside `gateTrigger` before auto-opening dialog (unit: milliseconds). */
export const GATE_DWELL_MS = 160;

/** Per-pod suppression cooldown after the user cancels or presses `Esc` (unit: milliseconds). */
export const GATE_DISMISS_COOLDOWN_MS = 10_000;

export interface GateTriggerPodStatus {
  readonly isLocked: boolean;
  readonly canEnter: boolean;
}

export interface GateTriggerUpdateInput {
  readonly position: WorldPoint2D;
  readonly nowMs: number;
  readonly zones: readonly PrivateZone[];
  readonly podStatuses: Readonly<Record<string, GateTriggerPodStatus>>;
  /** True when user is typing, in chat/input, in a video-room overlay, or has another modal open. */
  readonly isSuppressed: boolean;
}

export interface GateTriggerUpdateResult {
  /** Locked pod `gateTrigger` zone the avatar is currently standing inside (if any). */
  readonly activeTriggerZoneId: string | null;
  /** Zone ID that crossed the dwell threshold on this tick and should open the dialog. */
  readonly shouldOpenZoneId: string | null;
}

export function isPointInGateTrigger(point: WorldPoint2D, trigger: GateTrigger): boolean {
  return (
    point.x >= trigger.x &&
    point.x <= trigger.x + trigger.width &&
    point.y >= trigger.y &&
    point.y <= trigger.y + trigger.height
  );
}

/**
 * Tracks proximity dwell, per-pod dismiss cooldowns, and UX suppression guards.
 */
export class GateTriggerController {
  private readonly dwellMs: number;
  private readonly cooldownMs: number;
  private activeZoneId: string | null = null;
  private enteredAtMs: number | null = null;
  private readonly cooldownUntil = new Map<string, number>();
  private readonly dismissedWhileInside = new Set<string>();
  private readonly openedWhileInside = new Set<string>();

  constructor(options?: { readonly dwellMs?: number; readonly cooldownMs?: number }) {
    this.dwellMs = options?.dwellMs ?? GATE_DWELL_MS;
    this.cooldownMs = options?.cooldownMs ?? GATE_DISMISS_COOLDOWN_MS;
  }

  /**
   * Evaluates avatar position against all locked pod `gateTrigger` strips.
   */
  update(input: GateTriggerUpdateInput): GateTriggerUpdateResult {
    let hitZoneId: string | null = null;

    for (const zone of input.zones) {
      if (zone.kind !== 'private_invite' || !zone.gateTrigger) continue;
      if (!isPointInGateTrigger(input.position, zone.gateTrigger)) continue;
      const status = input.podStatuses[zone.zoneId];
      // Only trigger automatically on locked pods where the user cannot walk in freely.
      if (status?.isLocked && !status.canEnter) {
        hitZoneId = zone.zoneId;
        break;
      }
    }

    if (hitZoneId !== this.activeZoneId) {
      if (this.activeZoneId) {
        // Leaving the trigger strip re-arms future prompts once cooldown expires.
        this.dismissedWhileInside.delete(this.activeZoneId);
        this.openedWhileInside.delete(this.activeZoneId);
      }
      this.activeZoneId = hitZoneId;
      this.enteredAtMs = hitZoneId ? input.nowMs : null;
    } else if (!hitZoneId) {
      // Defensive: clear any lingering door-contact flags when standing outside all triggers.
      this.dismissedWhileInside.clear();
      this.openedWhileInside.clear();
    }

    if (!hitZoneId || this.enteredAtMs === null) {
      return { activeTriggerZoneId: null, shouldOpenZoneId: null };
    }

    if (
      input.isSuppressed ||
      this.dismissedWhileInside.has(hitZoneId) ||
      this.openedWhileInside.has(hitZoneId)
    ) {
      return { activeTriggerZoneId: hitZoneId, shouldOpenZoneId: null };
    }

    const until = this.cooldownUntil.get(hitZoneId) ?? 0;
    if (input.nowMs < until) {
      return { activeTriggerZoneId: hitZoneId, shouldOpenZoneId: null };
    }

    if (input.nowMs - this.enteredAtMs >= this.dwellMs) {
      this.openedWhileInside.add(hitZoneId);
      return { activeTriggerZoneId: hitZoneId, shouldOpenZoneId: hitZoneId };
    }

    return { activeTriggerZoneId: hitZoneId, shouldOpenZoneId: null };
  }

  /**
   * Immediately requests dialog open when bumping a closed `doorCollider`
   * unless suppressed by modal/video state, active `10s` cooldown, or already open.
   */
  triggerOnDoorContact(zoneId: string, nowMs: number, isSuppressed: boolean): boolean {
    if (
      isSuppressed ||
      this.dismissedWhileInside.has(zoneId) ||
      this.openedWhileInside.has(zoneId)
    ) {
      return false;
    }
    const until = this.cooldownUntil.get(zoneId) ?? 0;
    if (nowMs < until) {
      return false;
    }
    this.activeZoneId = zoneId;
    this.openedWhileInside.add(zoneId);
    return true;
  }

  /**
   * Records a user dismissal (Cancel button or `Esc`), starting a `10s` per-pod
   * cooldown and preventing immediate re-open while remaining on the strip.
   */
  dismiss(zoneId: string, nowMs: number): void {
    this.cooldownUntil.set(zoneId, nowMs + this.cooldownMs);
    this.dismissedWhileInside.add(zoneId);
    this.openedWhileInside.delete(zoneId);
  }

  /**
   * Clears cooldown and inside flags after a successful unlock.
   */
  clearZone(zoneId: string): void {
    this.cooldownUntil.delete(zoneId);
    this.dismissedWhileInside.delete(zoneId);
    this.openedWhileInside.delete(zoneId);
    if (this.activeZoneId === zoneId) {
      this.activeZoneId = null;
      this.enteredAtMs = null;
    }
  }

  /**
   * Resets all trigger timers and cooldowns (e.g. session disconnect).
   */
  reset(): void {
    this.activeZoneId = null;
    this.enteredAtMs = null;
    this.cooldownUntil.clear();
    this.dismissedWhileInside.clear();
    this.openedWhileInside.clear();
  }
}
