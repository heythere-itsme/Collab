/**
 * @fileoverview Server-authoritative state store for compact passcode-gated
 * private pods (P1.2 / P1.3). Manages per-room `crypto.scrypt` salted passcode
 * hashing with `crypto.timingSafeEqual` verification, monotonic `lockGeneration`
 * door grants (`gateGrant`), TOCTOU race guards on async hashing, per-user and
 * global IP/socket brute-force rate limiting (5 fails -> 45s lockout), 20s empty
 * pod auto-reset grace timers, and strict anti-peek viewer serialization.
 * @module @collab/server/state/privateRoomStore
 * @see P1.2 — Approach-triggered passcode gate dialog & occupied access lock
 * @see P1.3 — Server anti-peek redaction for locked private pods
 */

import {
  normalizeZoneId,
  PodPasscodeSchema,
  type KnockRequest,
  type PodAccessMode,
  type PrivateRoomErrorCode,
  type PrivateRoomState,
  type RedactedPodSummary,
} from '@collab/shared';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/** Default grace window after the last occupant leaves before auto-reset (unit: milliseconds). */
export const EMPTY_POD_RESET_GRACE_MS = 20_000;

/** Default grace window before reassigning ownership when an owner disconnects abruptly (unit: milliseconds). */
export const OWNER_RECONNECT_GRACE_MS = 10_000;

/** Maximum consecutive failed passcode attempts per `(userId, zoneId)` before lockout. */
export const MAX_PASSCODE_FAILURES = 5;

/** Lockout duration applied after hitting `MAX_PASSCODE_FAILURES` (unit: milliseconds). */
export const PASSCODE_LOCKOUT_MS = 45_000;

/** Global per-socket/IP passcode attempt limit within `GLOBAL_ATTEMPT_WINDOW_MS`. */
export const GLOBAL_MAX_PASSCODE_ATTEMPTS = 12;

/** Sliding window duration for global per-socket/IP passcode throttling (unit: milliseconds). */
export const GLOBAL_ATTEMPT_WINDOW_MS = 60_000;

/** Length of derived `scrypt` passcode digest (unit: bytes). */
const SCRYPT_KEY_LENGTH_BYTES = 64;

/** Length of per-room random salt (unit: bytes). */
const SCRYPT_SALT_LENGTH_BYTES = 16;

/** `scrypt` cost parameters balancing interactive latency and brute-force resistance. */
const SCRYPT_OPTIONS = { N: 16_384, r: 8, p: 1 } as const;

interface AttemptBucket {
  failures: number;
  lockedUntilMs: number;
}

/** Internal authoritative pod record; NEVER serialized directly to clients. */
export interface PodRecord {
  readonly roomId: string;
  readonly zoneId: string;
  ownerId: string | null;
  accessMode: PodAccessMode;
  isLocked: boolean;
  /** Server-only `scrypt` digest hex string (NEVER sent over any socket/HTTP response). */
  passcodeHash: string | null;
  /** Server-only per-pod random salt hex string (NEVER sent over any socket/HTTP response). */
  passcodeSalt: string | null;
  /** Monotonically incremented whenever a code is set, rotated, removed, or auto-reset. */
  lockGeneration: number;
  showNamesToOutsiders: boolean;
  allowBypassForOwnerOrInvite: boolean;
  allowKnocks: boolean;
  /** When false (default), any occupied pod closes its door against outsiders automatically. */
  allowWalkIns: boolean;
  readonly invitedOrder: string[];
  readonly invitedUserIds: Set<string>;
  readonly pendingKnocks: Map<string, KnockRequest>;
  readonly occupants: Set<string>;
  /** In-memory door authorization grants mapping `userId -> lockGeneration`. */
  readonly gateGrants: Map<string, number>;
  ownerGraceTimer: ReturnType<typeof setTimeout> | null;
  emptyResetTimer: ReturnType<typeof setTimeout> | null;
}

export interface PasscodeHashResult {
  readonly hashHex: string;
  readonly saltHex: string;
}

export interface StoreVerifyResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly code?: PrivateRoomErrorCode;
  readonly remainingAttempts?: number;
  readonly retryAfterSec?: number;
  readonly lockGeneration?: number;
}

export interface PrivateRoomStoreOptions {
  readonly now?: () => number;
  readonly emptyResetGraceMs?: number;
  readonly ownerGraceMs?: number;
  readonly maxFailures?: number;
  readonly lockoutMs?: number;
  readonly globalMaxAttempts?: number;
  readonly globalWindowMs?: number;
  readonly onAutoReset?: (record: PodRecord) => void;
  readonly onOwnerGraceExpired?: (record: PodRecord) => void;
}

/**
 * Derives a `scrypt` hex hash asynchronously so password verification never
 * blocks Node's main Socket.IO / HTTP event loop.
 */
function deriveScryptHex(passcode: string, saltHex: string): Promise<string> {
  const saltBuf = Buffer.from(saltHex, 'hex');
  return new Promise((resolve, reject) => {
    scrypt(passcode, saltBuf, SCRYPT_KEY_LENGTH_BYTES, SCRYPT_OPTIONS, (err, derived) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derived.toString('hex'));
    });
  });
}

/**
 * Generates a fresh per-room random salt and `scrypt` passcode digest (P1.2).
 */
export async function hashPodPasscode(passcode: string): Promise<PasscodeHashResult> {
  const normalized = PodPasscodeSchema.parse(passcode);
  const saltHex = randomBytes(SCRYPT_SALT_LENGTH_BYTES).toString('hex');
  const hashHex = await deriveScryptHex(normalized, saltHex);
  return { hashHex, saltHex };
}

/**
 * Verifies a candidate passcode against stored `scrypt` hash & salt using
 * constant-time comparison (`crypto.timingSafeEqual`) (P1.2).
 *
 * WHY (P1.2 security): Constant-time equality prevents attackers from measuring
 * byte-prefix timing differences to infer passcode characters.
 */
export async function verifyPodPasscodeHash(
  candidate: string,
  hashHex: string,
  saltHex: string,
): Promise<boolean> {
  const parsed = PodPasscodeSchema.safeParse(candidate);
  if (!parsed.success || !hashHex || !saltHex) {
    return false;
  }
  const derivedHex = await deriveScryptHex(parsed.data, saltHex);
  const a = Buffer.from(derivedHex, 'hex');
  const b = Buffer.from(hashHex, 'hex');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Central in-memory store managing private pod passcodes, `lockGeneration`
 * grants, rate limits, grace timers, and anti-peek viewer serialization.
 */
export class PrivateRoomStore {
  private readonly records = new Map<string, PodRecord>();
  private readonly userAttempts = new Map<string, AttemptBucket>();
  private readonly globalAttempts = new Map<string, number[]>();
  private readonly now: () => number;
  private readonly emptyResetGraceMs: number;
  private readonly ownerGraceMs: number;
  private readonly maxFailures: number;
  private readonly lockoutMs: number;
  private readonly globalMaxAttempts: number;
  private readonly globalWindowMs: number;
  private readonly onAutoReset: ((record: PodRecord) => void) | undefined;
  private readonly onOwnerGraceExpired: ((record: PodRecord) => void) | undefined;

  constructor(options: PrivateRoomStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.emptyResetGraceMs = options.emptyResetGraceMs ?? EMPTY_POD_RESET_GRACE_MS;
    this.ownerGraceMs = options.ownerGraceMs ?? OWNER_RECONNECT_GRACE_MS;
    this.maxFailures = options.maxFailures ?? MAX_PASSCODE_FAILURES;
    this.lockoutMs = options.lockoutMs ?? PASSCODE_LOCKOUT_MS;
    this.globalMaxAttempts = options.globalMaxAttempts ?? GLOBAL_MAX_PASSCODE_ATTEMPTS;
    this.globalWindowMs = options.globalWindowMs ?? GLOBAL_ATTEMPT_WINDOW_MS;
    this.onAutoReset = options.onAutoReset;
    this.onOwnerGraceExpired = options.onOwnerGraceExpired;
  }

  private key(roomId: string, zoneId: string): string {
    return `${roomId}::${normalizeZoneId(zoneId)}`;
  }

  getRecord(roomId: string, zoneId: string): PodRecord | undefined {
    return this.records.get(this.key(roomId, zoneId));
  }

  getOrCreateRecord(roomId: string, zoneId: string): PodRecord {
    const normalizedZone = normalizeZoneId(zoneId);
    const k = `${roomId}::${normalizedZone}`;
    let record = this.records.get(k);
    if (!record) {
      record = {
        roomId,
        zoneId: normalizedZone,
        ownerId: null,
        accessMode: 'open',
        isLocked: false,
        passcodeHash: null,
        passcodeSalt: null,
        lockGeneration: 0,
        showNamesToOutsiders: false,
        allowBypassForOwnerOrInvite: false,
        allowKnocks: true,
        allowWalkIns: false,
        invitedOrder: [],
        invitedUserIds: new Set(),
        pendingKnocks: new Map(),
        occupants: new Set(),
        gateGrants: new Map(),
        ownerGraceTimer: null,
        emptyResetTimer: null,
      };
      this.records.set(k, record);
    }
    return record;
  }

  addInvited(record: PodRecord, userId: string): void {
    if (!record.invitedUserIds.has(userId)) {
      record.invitedUserIds.add(userId);
      record.invitedOrder.push(userId);
    }
  }

  /**
   * Checks whether `userId` holds an active door grant for the current `lockGeneration`.
   */
  hasActiveGrant(record: PodRecord, userId: string): boolean {
    return record.gateGrants.get(userId) === record.lockGeneration;
  }

  /**
   * Returns `true` whenever a pod's exterior door must be shut against outsiders:
   * explicitly locked (`code_locked`/`invite_only`) OR occupied with walk-ins disabled.
   */
  isClosedForOutsiders(record: PodRecord): boolean {
    return (
      record.isLocked ||
      record.accessMode !== 'open' ||
      (record.occupants.size >= 1 && !record.allowWalkIns)
    );
  }

  /**
   * Evaluates whether `userId` is allowed to cross the pod doorway and join
   * its isolated audio/chat channel (P1.2).
   *
   * WHY (P1.2 strict code-gating): When a pod is occupied (with `allowWalkIns: false`)
   * or `code_locked`, NOBODY outside can enter without a valid `gateGrant` bound
   * to the current `lockGeneration` unless `allowBypassForOwnerOrInvite` is enabled.
   */
  canEnter(record: PodRecord, userId: string): boolean {
    if (record.occupants.has(userId)) {
      return true;
    }
    if (!this.isClosedForOutsiders(record)) {
      return true;
    }
    if (record.accessMode === 'open') {
      // Occupied pod where no passcode has been set yet: shut against outsiders
      // unless they hold an approved knock/owner grant for this generation.
      return this.hasActiveGrant(record, userId);
    }
    if (this.hasActiveGrant(record, userId)) {
      return true;
    }
    if (record.accessMode === 'code_locked') {
      return (
        record.allowBypassForOwnerOrInvite &&
        (record.ownerId === userId || record.invitedUserIds.has(userId))
      );
    }
    // `invite_only`
    return record.ownerId === userId || record.invitedUserIds.has(userId);
  }

  /**
   * Sets or rotates a pod passcode asynchronously, incrementing `lockGeneration`
   * and invalidating stale/unused grants (P1.2).
   */
  async setPasscode(
    record: PodRecord,
    actorId: string,
    rawPasscode: string,
    keepOccupants = true,
  ): Promise<{
    readonly ok: boolean;
    readonly error?: string;
    readonly code?: PrivateRoomErrorCode;
    readonly lockGeneration?: number;
    readonly ejectedUserIds: readonly string[];
  }> {
    const parsed = PodPasscodeSchema.safeParse(rawPasscode);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_PAYLOAD',
        error: parsed.error.issues[0]?.message ?? 'Invalid passcode format.',
        ejectedUserIds: [],
      };
    }

    // WHY (concurrency): Capture lockGeneration before awaiting async scrypt so
    // an older slow rotation can never overwrite a newer generation's hash.
    const snapshotGen = record.lockGeneration;
    const { hashHex, saltHex } = await hashPodPasscode(parsed.data);
    if (record.lockGeneration !== snapshotGen) {
      return {
        ok: false,
        code: 'CONFLICT',
        error: 'Pod lock changed while updating code. Please retry.',
        ejectedUserIds: [],
      };
    }

    record.ownerId = actorId;
    record.accessMode = 'code_locked';
    record.isLocked = true;
    record.passcodeHash = hashHex;
    record.passcodeSalt = saltHex;
    record.lockGeneration += 1;
    record.gateGrants.clear();
    record.occupants.add(actorId);
    this.addInvited(record, actorId);
    record.gateGrants.set(actorId, record.lockGeneration);
    this.cancelEmptyReset(record);

    const ejectedUserIds: string[] = [];
    if (keepOccupants) {
      for (const occupantId of record.occupants) {
        record.gateGrants.set(occupantId, record.lockGeneration);
      }
    } else {
      for (const occupantId of Array.from(record.occupants)) {
        if (occupantId !== actorId) {
          record.occupants.delete(occupantId);
          ejectedUserIds.push(occupantId);
        }
      }
    }

    return {
      ok: true,
      lockGeneration: record.lockGeneration,
      ejectedUserIds,
    };
  }

  /**
   * Removes the active passcode and reverts the pod to `'open'`, bumping
   * `lockGeneration` and purging all grants (P1.2).
   */
  removePasscode(record: PodRecord, actorId: string, ejectOthers = false): readonly string[] {
    const ejectedUserIds: string[] = [];
    if (ejectOthers) {
      for (const occupantId of Array.from(record.occupants)) {
        if (occupantId !== actorId) {
          record.occupants.delete(occupantId);
          ejectedUserIds.push(occupantId);
        }
      }
    }
    record.accessMode = 'open';
    record.isLocked = false;
    record.ownerId = null;
    record.passcodeHash = null;
    record.passcodeSalt = null;
    record.lockGeneration += 1;
    record.gateGrants.clear();
    record.pendingKnocks.clear();
    record.invitedUserIds.clear();
    record.invitedOrder.length = 0;
    record.showNamesToOutsiders = false;
    record.allowBypassForOwnerOrInvite = false;
    record.allowKnocks = true;
    record.allowWalkIns = true;
    return ejectedUserIds;
  }

  /**
   * Checks per-`(userId, zoneId)` and global per-socket/IP attempt throttles
   * before spending CPU on `scrypt` verification (P1.2 brute-force guard).
   */
  private checkRateLimits(
    roomId: string,
    zoneId: string,
    userId: string,
    sourceKey: string,
    ts: number,
  ): StoreVerifyResult | null {
    const globalKey = `${sourceKey}`;
    const recentGlobal = (this.globalAttempts.get(globalKey) ?? []).filter(
      (t) => ts - t < this.globalWindowMs,
    );
    if (recentGlobal.length >= this.globalMaxAttempts) {
      const oldest = recentGlobal[0] ?? ts;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.globalWindowMs - ts) / 1000));
      this.globalAttempts.set(globalKey, recentGlobal);
      return {
        ok: false,
        code: 'RATE_LIMITED',
        retryAfterSec,
        remainingAttempts: 0,
        error: `Too many code attempts. Try again in ${retryAfterSec}s.`,
      };
    }

    const userKey = `${roomId}::${normalizeZoneId(zoneId)}::${userId}`;
    const bucket = this.userAttempts.get(userKey);
    if (bucket && bucket.lockedUntilMs > ts) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.lockedUntilMs - ts) / 1000));
      return {
        ok: false,
        code: 'RATE_LIMITED',
        retryAfterSec,
        remainingAttempts: 0,
        error: `Locked out after too many attempts. Try again in ${retryAfterSec}s.`,
      };
    }

    recentGlobal.push(ts);
    this.globalAttempts.set(globalKey, recentGlobal);
    return null;
  }

  /**
   * Verifies a candidate passcode for `userId` and issues a `gateGrant` bound
   * to `(userId, zoneId, lockGeneration)` on success (P1.2).
   */
  async verifyPasscode(
    record: PodRecord,
    userId: string,
    rawPasscode: string,
    sourceKey: string,
    isStillPresent?: () => boolean,
  ): Promise<StoreVerifyResult> {
    const ts = this.now();
    const limitErr = this.checkRateLimits(record.roomId, record.zoneId, userId, sourceKey, ts);
    if (limitErr) {
      return limitErr;
    }

    if (record.accessMode !== 'code_locked' || !record.passcodeHash || !record.passcodeSalt) {
      if (record.accessMode === 'open' && !this.isClosedForOutsiders(record)) {
        return { ok: true, lockGeneration: record.lockGeneration };
      }
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        error:
          record.accessMode === 'open'
            ? 'Occupant has not set an access code yet — knock to request entry.'
            : 'This pod is invite-only — request entry instead.',
      };
    }

    const parsed = PodPasscodeSchema.safeParse(rawPasscode);
    const userKey = `${record.roomId}::${record.zoneId}::${userId}`;
    if (!parsed.success) {
      return this.recordFailure(userKey, ts, 'Passcode must be 4–8 letters or digits.');
    }

    // WHY (TOCTOU guard): Capture generation + hash/salt snapshot before async
    // `scrypt` so a mid-flight code rotation or auto-reset never grants stale access.
    const snapshotGen = record.lockGeneration;
    const snapshotHash = record.passcodeHash;
    const snapshotSalt = record.passcodeSalt;

    const valid = await verifyPodPasscodeHash(parsed.data, snapshotHash, snapshotSalt);
    if (isStillPresent && !isStillPresent()) {
      return { ok: false, code: 'UNAUTHORIZED', error: 'Session disconnected.' };
    }
    if (
      record.lockGeneration !== snapshotGen ||
      record.accessMode !== 'code_locked' ||
      record.passcodeHash !== snapshotHash
    ) {
      return {
        ok: false,
        code: 'CONFLICT',
        error: 'Passcode changed while verifying. Please enter the current code.',
      };
    }

    if (!valid) {
      return this.recordFailure(userKey, this.now(), 'Incorrect access code.');
    }

    this.userAttempts.delete(userKey);
    record.gateGrants.set(userId, record.lockGeneration);
    record.pendingKnocks.delete(userId);
    return {
      ok: true,
      lockGeneration: record.lockGeneration,
    };
  }

  private recordFailure(userKey: string, ts: number, baseMsg: string): StoreVerifyResult {
    const existing = this.userAttempts.get(userKey);
    const nextFailures = existing && existing.lockedUntilMs <= ts && existing.failures < this.maxFailures
      ? existing.failures + 1
      : existing && existing.lockedUntilMs > ts
        ? existing.failures + 1
        : 1;

    if (nextFailures >= this.maxFailures) {
      this.userAttempts.set(userKey, {
        failures: 0,
        lockedUntilMs: ts + this.lockoutMs,
      });
      const retryAfterSec = Math.max(1, Math.ceil(this.lockoutMs / 1000));
      return {
        ok: false,
        code: 'RATE_LIMITED',
        remainingAttempts: 0,
        retryAfterSec,
        error: `Too many failed attempts. Locked out for ${retryAfterSec}s.`,
      };
    }

    this.userAttempts.set(userKey, {
      failures: nextFailures,
      lockedUntilMs: 0,
    });
    const remainingAttempts = this.maxFailures - nextFailures;
    return {
      ok: false,
      code: 'INVALID_CODE',
      remainingAttempts,
      error: `${baseMsg} ${remainingAttempts} attempt${remainingAttempts === 1 ? '' : 's'} remaining.`,
    };
  }

  /**
   * Schedules the `20s` empty-pod auto-reset grace timer when the last occupant exits (P1.2).
   */
  scheduleEmptyResetIfNeeded(record: PodRecord): void {
    if (record.occupants.size > 0) {
      this.cancelEmptyReset(record);
      return;
    }
    if (
      !record.isLocked &&
      record.ownerId === null &&
      record.accessMode === 'open' &&
      record.passcodeHash === null
    ) {
      return;
    }
    if (record.emptyResetTimer) {
      return;
    }
    record.emptyResetTimer = setTimeout(() => {
      record.emptyResetTimer = null;
      if (record.occupants.size === 0) {
        this.resetEmptyPod(record);
        this.onAutoReset?.(record);
      }
    }, this.emptyResetGraceMs);
    record.emptyResetTimer.unref?.();
  }

  cancelEmptyReset(record: PodRecord): void {
    if (record.emptyResetTimer) {
      clearTimeout(record.emptyResetTimer);
      record.emptyResetTimer = null;
    }
  }

  /**
   * Immediately clears ownership, code hash/salt, invites, knocks, and grants
   * and increments `lockGeneration` so the next group receives a clean pod (P1.2).
   */
  resetEmptyPod(record: PodRecord): void {
    this.cancelEmptyReset(record);
    if (record.ownerGraceTimer) {
      clearTimeout(record.ownerGraceTimer);
      record.ownerGraceTimer = null;
    }
    record.ownerId = null;
    record.accessMode = 'open';
    record.isLocked = false;
    record.passcodeHash = null;
    record.passcodeSalt = null;
    record.lockGeneration += 1;
    record.gateGrants.clear();
    record.invitedUserIds.clear();
    record.invitedOrder.length = 0;
    record.pendingKnocks.clear();
    record.showNamesToOutsiders = false;
    record.allowBypassForOwnerOrInvite = false;
    record.allowKnocks = true;
    record.allowWalkIns = false;
  }

  scheduleOwnerGrace(record: PodRecord): void {
    if (record.ownerGraceTimer) {
      clearTimeout(record.ownerGraceTimer);
    }
    record.ownerGraceTimer = setTimeout(() => {
      record.ownerGraceTimer = null;
      this.onOwnerGraceExpired?.(record);
    }, this.ownerGraceMs);
    record.ownerGraceTimer.unref?.();
  }

  cancelOwnerGrace(record: PodRecord): void {
    if (record.ownerGraceTimer) {
      clearTimeout(record.ownerGraceTimer);
      record.ownerGraceTimer = null;
    }
  }

  /**
   * Produces the minimal anti-peek pod summary sent to outsiders (P1.3).
   */
  getRedactedSummary(record: PodRecord): RedactedPodSummary {
    return {
      zoneId: record.zoneId,
      occupantCount: record.occupants.size,
      isLocked: this.isClosedForOutsiders(record),
      accessMode: record.accessMode,
      hasPasscode: Boolean(record.passcodeHash),
    };
  }

  /**
   * Serializes authoritative pod state tailored to `viewerId`, stripping all
   * secrets (`passcodeHash`, `passcodeSalt`) and redacting interior identities
   * and knock requests from unauthorized outsiders (P1.2 / P1.3).
   */
  serializeForViewer(
    record: PodRecord,
    viewerId: string,
    resolveDisplayName?: (userId: string) => string | undefined,
  ): PrivateRoomState {
    const isOwner = record.ownerId === viewerId;
    const isAuthorized = this.canEnter(record, viewerId);
    const hasGrant = this.hasActiveGrant(record, viewerId);
    const canSeeNames = isAuthorized || record.showNamesToOutsiders;
    const closedForOutsiders = this.isClosedForOutsiders(record);

    const occupantNames =
      canSeeNames && resolveDisplayName
        ? Array.from(record.occupants).map((uid) => resolveDisplayName(uid) ?? 'Occupant')
        : undefined;

    // WHY (P1.3 anti-peek): Unauthorized outsiders NEVER receive interior user
    // IDs (unless owner explicitly enabled `showNamesToOutsiders`, in which case
    // only display names are surfaced — still zero coordinates/IDs/knocks),
    // invite lists, owner IDs, or server-only passcode hashes/salts.
    return {
      zoneId: record.zoneId,
      ownerId: isAuthorized || isOwner ? record.ownerId : null,
      isLocked: closedForOutsiders,
      accessMode: record.accessMode,
      hasPasscode: Boolean(record.passcodeHash),
      lockGeneration: record.lockGeneration,
      showNamesToOutsiders: record.showNamesToOutsiders,
      allowBypassForOwnerOrInvite: record.allowBypassForOwnerOrInvite,
      allowKnocks: record.allowKnocks,
      allowWalkIns: record.allowWalkIns,
      occupantCount: record.occupants.size,
      occupants: isAuthorized ? Array.from(record.occupants) : [],
      ...(occupantNames ? { occupantNames } : {}),
      invitedUserIds: isAuthorized ? Array.from(record.invitedUserIds) : [],
      pendingKnocks: isOwner ? Array.from(record.pendingKnocks.values()) : [],
      hasPendingKnocks: record.pendingKnocks.size > 0,
      hasActiveGrant: hasGrant,
      canEnter: isAuthorized,
    };
  }

  /**
   * Clears all pending timers cleanly on server shutdown / test teardown.
   */
  dispose(): void {
    for (const record of this.records.values()) {
      if (record.ownerGraceTimer) {
        clearTimeout(record.ownerGraceTimer);
        record.ownerGraceTimer = null;
      }
      if (record.emptyResetTimer) {
        clearTimeout(record.emptyResetTimer);
        record.emptyResetTimer = null;
      }
    }
  }
}
