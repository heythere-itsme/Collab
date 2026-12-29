/**
 * @fileoverview Server-authoritative ACL & passcode-gate manager and Socket.IO
 * handlers for compact private pods (`private-pod-1`..`private-pod-4`, plus
 * legacy alias support for `private-vault-a`/`b`). Enforces `scrypt` passcode
 * locking via `PrivateRoomStore`, monotonic `lockGeneration` door grants,
 * physical anti-spoof coordinate clamping outside locked `doorCollider`s,
 * knock cooldowns, 20s empty-pod auto-reset, anti-peek visibility filtering,
 * and LiveKit SFU track-subscription isolation.
 * @module @collab/server/sockets/privateRoom
 * @see F1.2 — Invite-only private rooms with strict access & acoustic isolation
 * @see P1.1 — Compact 2x2 private pod cluster & gateTrigger metadata
 * @see P1.2 — Passcode-gated pods, door grants & brute-force protection
 * @see P1.3 — Server anti-peek redaction for locked pods
 */

import {
  DynamicPrivateRoomModeSchema,
  InvitePayloadSchema,
  normalizeZoneId,
  SetPodPasscodePayloadSchema,
  UpdatePodSettingsPayloadSchema,
  VerifyPodPasscodePayloadSchema,
  type DoorCollider,
  type DynamicPrivateRoom,
  type GateTrigger,
  type KnockRequest,
  type PrivateRoomActionAck,
  type RoomMember,
} from '@collab/shared';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import { z } from 'zod';
import { LiveKitIsolationService } from '../services/livekitIsolation.js';
import {
  EMPTY_POD_RESET_GRACE_MS,
  OWNER_RECONNECT_GRACE_MS,
  PrivateRoomStore,
  type PodRecord,
} from '../state/privateRoomStore.js';
import type { ActiveSocketMembership } from './chat.socket.js';

/** Cooldown between knock requests from the same user to one room (unit: milliseconds). */
export const KNOCK_COOLDOWN_MS = 5_000;

/** Re-export owner grace constant for compatibility with existing callers/tests. */
export { OWNER_RECONNECT_GRACE_MS, EMPTY_POD_RESET_GRACE_MS };

/** Distance outside a locked door where rejected/kicked peers are clamped (unit: pixels). */
const EJECTION_CLEARANCE_PX = 36;

export interface ServerZoneDefinition {
  readonly zoneId: string;
  readonly label: string;
  readonly kind: 'open' | 'private_invite' | 'video_call';
  readonly capacity: number;
  readonly polygon: readonly { readonly x: number; readonly y: number }[];
  readonly doorCollider?: DoorCollider;
  readonly gateTrigger?: GateTrigger;
}

const ZoneIdPayloadSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
});

const RemovePasscodePayloadSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
  ejectOthers: z.boolean().optional(),
});

const KnockRespondSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
  requesterId: z.string().trim().min(1).max(64),
  approve: z.boolean(),
});

const KickPayloadSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
  targetUserId: z.string().trim().min(1).max(64),
});

const TransferPayloadSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
  newOwnerId: z.string().trim().min(1).max(64),
});

export interface PrivateRoomRelayOptions {
  readonly zones?: readonly ServerZoneDefinition[];
  readonly knockCooldownMs?: number;
  readonly ownerGraceMs?: number;
  readonly emptyResetGraceMs?: number;
  readonly emptyDynamicGraceMs?: number;
  readonly now?: () => number;
  readonly canCreateDynamicRoom?: (roomId: string, userId: string) => boolean;
  readonly isMutuallyBlocked?: (roomId: string, userA: string, userB: string) => boolean;
  readonly onAudit?: (roomId: string, actorId: string, actorName: string, action: string, targetId?: string, details?: string) => void;
  /** Invoked when a viewer gains access to a locked pod so their snapshot resyncs immediately. */
  readonly onAccessGranted?: (roomId: string, userId: string) => void;
  /** Invoked when a pod locks/rotates so unauthorized outsiders purge cached interior peers. */
  readonly onVisibilityChanged?: (roomId: string, zoneId: string, occupantIds: readonly string[]) => void;
  readonly livekit?: {
    readonly url?: string;
    readonly apiKey?: string;
    readonly apiSecret?: string;
  };
}

function isPointInsidePoly(
  point: { readonly x: number; readonly y: number },
  polygon: readonly { readonly x: number; readonly y: number }[],
): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const vi = polygon[i];
    const vj = polygon[j];
    if (!vi || !vj) continue;
    const straddlesY = (vi.y > point.y) !== (vj.y > point.y);
    if (!straddlesY) continue;
    const ix = vi.x + ((point.y - vi.y) * (vj.x - vi.x)) / (vj.y - vi.y);
    if (point.x < ix) inside = !inside;
  }
  return inside;
}

/**
 * Loads all typed zones (including `kind` and resolved `doorCollider`) from
 * `office-floorplan.json`, applying Tiled `(x, y)` polygon origin offsets.
 */
export function loadServerFloorplanZones(customPath?: string): readonly ServerZoneDefinition[] {
  const defaultPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../web/public/assets/maps/office-floorplan.json',
  );
  const filePath = customPath ?? defaultPath;
  if (!fs.existsSync(filePath)) {
    return [];
  }

  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
    layers?: Array<{
      name?: string;
      type?: string;
      objects?: Array<{
        id?: number;
        name?: string;
        type?: string;
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        visible?: boolean;
        polygon?: Array<{ x?: number; y?: number }>;
        properties?: Array<{ name?: string; value?: unknown }>;
      }>;
    }>;
  };

  const doorLayer = raw.layers?.find((l) => l.name === 'doors' && l.type === 'objectgroup');
  const doorByName = new Map<string, DoorCollider>();
  for (const d of doorLayer?.objects ?? []) {
    if (
      d.visible === false ||
      typeof d.id !== 'number' ||
      typeof d.name !== 'string' ||
      typeof d.x !== 'number' ||
      typeof d.y !== 'number' ||
      typeof d.width !== 'number' ||
      typeof d.height !== 'number'
    ) {
      continue;
    }
    doorByName.set(d.name, {
      id: d.id,
      name: d.name,
      x: d.x,
      y: d.y,
      width: d.width,
      height: d.height,
    });
  }

  const triggerLayer = raw.layers?.find(
    (l) => (l.name === 'gate_triggers' || l.name === 'gateTrigger') && l.type === 'objectgroup',
  );
  const triggerByName = new Map<string, GateTrigger>();
  const triggerByZoneId = new Map<string, GateTrigger>();
  for (const t of triggerLayer?.objects ?? []) {
    if (
      t.visible === false ||
      typeof t.id !== 'number' ||
      typeof t.name !== 'string' ||
      typeof t.x !== 'number' ||
      typeof t.y !== 'number' ||
      typeof t.width !== 'number' ||
      typeof t.height !== 'number'
    ) {
      continue;
    }
    const rawZ = t.properties?.find((p) => p.name === 'zoneId')?.value;
    const zId = normalizeZoneId(typeof rawZ === 'string' ? rawZ : t.name);
    const trigger: GateTrigger = {
      id: t.id,
      name: t.name,
      zoneId: zId,
      x: t.x,
      y: t.y,
      width: t.width,
      height: t.height,
    };
    triggerByName.set(trigger.name, trigger);
    triggerByZoneId.set(trigger.zoneId, trigger);
  }

  const zoneLayer = raw.layers?.find(
    (l) => (l.name === 'private_zones' || l.name === 'zones') && l.type === 'objectgroup',
  );
  const zones: ServerZoneDefinition[] = [];
  for (const obj of zoneLayer?.objects ?? []) {
    if (obj.visible === false || typeof obj.x !== 'number' || typeof obj.y !== 'number') {
      continue;
    }
    const getProp = (key: string) => obj.properties?.find((p) => p.name === key)?.value;
    const rawZoneId =
      (typeof getProp('zoneId') === 'string' ? (getProp('zoneId') as string) : obj.name) ?? '';
    if (!rawZoneId) continue;
    const zoneId = normalizeZoneId(rawZoneId);
    const label =
      typeof getProp('label') === 'string' ? (getProp('label') as string) : zoneId;
    const rawKind = typeof getProp('kind') === 'string' ? (getProp('kind') as string) : obj.type;
    const kind: ServerZoneDefinition['kind'] =
      rawKind === 'open' || rawKind === 'video_call' ? rawKind : 'private_invite';
    const capacity =
      typeof getProp('capacity') === 'number' ? (getProp('capacity') as number) : 4;
    const doorName =
      typeof getProp('doorCollider') === 'string' ? (getProp('doorCollider') as string) : undefined;
    const doorCollider = doorName ? doorByName.get(doorName) : undefined;
    const triggerName =
      typeof getProp('gateTrigger') === 'string' ? (getProp('gateTrigger') as string) : undefined;
    const gateTrigger =
      (triggerName ? triggerByName.get(triggerName) : undefined) ?? triggerByZoneId.get(zoneId);

    const polygon: Array<{ x: number; y: number }> = [];
    if (Array.isArray(obj.polygon) && obj.polygon.length >= 3) {
      for (const v of obj.polygon) {
        if (typeof v.x === 'number' && typeof v.y === 'number') {
          polygon.push({ x: obj.x + v.x, y: obj.y + v.y });
        }
      }
    } else if (typeof obj.width === 'number' && typeof obj.height === 'number') {
      polygon.push(
        { x: obj.x, y: obj.y },
        { x: obj.x + obj.width, y: obj.y },
        { x: obj.x + obj.width, y: obj.y + obj.height },
        { x: obj.x, y: obj.y + obj.height },
      );
    }

    if (polygon.length >= 3) {
      zones.push({
        zoneId,
        label,
        kind,
        capacity,
        polygon,
        ...(doorCollider ? { doorCollider } : {}),
        ...(gateTrigger ? { gateTrigger } : {}),
      });
    }
  }
  return zones;
}

/** Public interface exposed to `room.socket.ts`, `chat.socket.ts`, and `invite.route.ts`. */
export interface PrivateRoomRelay {
  readonly registerSocket: (socket: Socket) => void;
  readonly onUserJoin: (socket: Socket, roomId: string, userId: string, pos: { x: number; y: number }) => void;
  readonly onUserLeave: (roomId: string, userId: string, isReconnectSwap: boolean) => void;
  readonly enforceMovement: (
    roomId: string,
    userId: string,
    pos: { x: number; y: number },
  ) => {
    readonly allowed: boolean;
    readonly position: { readonly x: number; readonly y: number };
    readonly rejectedZoneId?: string;
    readonly previousZoneId?: string | null;
    readonly currentZoneId?: string | null;
  };
  readonly isAuthorizedForZone: (roomId: string, zoneId: string, userId: string) => boolean;
  readonly isZoneLocked: (roomId: string, zoneId: string) => boolean;
  readonly isDynamicRoomMember: (roomId: string, privateRoomId: string, userId: string) => boolean;
  readonly getPrivateZoneOfUser: (roomId: string, userId: string) => string | null;
  readonly getAuthorizedOccupants: (roomId: string, zoneId: string) => readonly string[];
  readonly grantInviteAccess: (roomId: string, zoneId: string, userId: string) => void;
  readonly syncIsolation: (roomId: string) => void;
  readonly isolation: LiveKitIsolationService;
  readonly store: PrivateRoomStore;
  readonly dispose: () => void;
}

/**
 * Creates the server-authoritative private-room ACL relay.
 */
export function createPrivateRoomRelay(
  io: SocketIOServer,
  rooms: Map<string, Map<string, RoomMember>>,
  memberships: Map<string, ActiveSocketMembership>,
  options: PrivateRoomRelayOptions = {},
): PrivateRoomRelay {
  const allZones = options.zones ?? loadServerFloorplanZones();
  const privateZones = allZones.filter((z) => z.kind === 'private_invite');
  const zoneMap = new Map<string, ServerZoneDefinition>();
  for (const z of privateZones) {
    zoneMap.set(z.zoneId, z);
  }

  const knockCooldownMs = options.knockCooldownMs ?? KNOCK_COOLDOWN_MS;
  const ownerGraceMs = options.ownerGraceMs ?? OWNER_RECONNECT_GRACE_MS;
  const now = options.now ?? (() => Date.now());
  const isolation = new LiveKitIsolationService(
    options.livekit?.url,
    options.livekit?.apiKey,
    options.livekit?.apiSecret,
  );

  const knockTimestamps = new Map<string, number>();
  const dynamicRooms = new Map<
    string,
    {
      readonly privateRoomId: string;
      readonly roomId: string;
      readonly title: string;
      readonly hostId: string;
      readonly mode: 'audio_chat' | 'chat_only';
      readonly inviteOnly: boolean;
      readonly passcode?: string | undefined;
      readonly capacity: number;
      readonly memberIds: Set<string>;
      readonly invitedUserIds: Set<string>;
      readonly pendingKnocks: Map<string, KnockRequest>;
      readonly createdAt: number;
      cleanupTimer: ReturnType<typeof setTimeout> | null;
    }
  >();
  const emptyDynamicGraceMs = options.emptyDynamicGraceMs ?? 15_000;

  let broadcastAclRef: (acl: PodRecord) => void = () => undefined;

  const store = new PrivateRoomStore({
    now,
    ownerGraceMs,
    emptyResetGraceMs: options.emptyResetGraceMs ?? EMPTY_POD_RESET_GRACE_MS,
    onAutoReset: (record) => {
      broadcastAclRef(record);
    },
    onOwnerGraceExpired: (record) => {
      const nextOwner = record.invitedOrder.find(
        (candidate) => candidate !== record.ownerId && record.occupants.has(candidate),
      );
      if (nextOwner) {
        record.ownerId = nextOwner;
      } else if (record.occupants.size === 0) {
        store.scheduleEmptyResetIfNeeded(record);
      } else {
        const firstOccupant = Array.from(record.occupants)[0] ?? null;
        record.ownerId = firstOccupant;
        if (firstOccupant) {
          store.addInvited(record, firstOccupant);
        }
      }
      broadcastAclRef(record);
    },
  });

  const getOrCreateAcl = (roomId: string, zoneId: string): PodRecord =>
    store.getOrCreateRecord(roomId, zoneId);

  const addInvited = (acl: PodRecord, userId: string): void => {
    store.addInvited(acl, userId);
  };

  const isAuthorized = (acl: PodRecord, userId: string): boolean =>
    store.canEnter(acl, userId);

  const resolveDisplayName = (roomId: string, userId: string): string | undefined =>
    rooms.get(roomId)?.get(userId)?.displayName;

  const serializeForViewer = (acl: PodRecord, viewerId: string) =>
    store.serializeForViewer(acl, viewerId, (uid) => resolveDisplayName(acl.roomId, uid));

  const findSocketForUser = (roomId: string, userId: string): string | null => {
    for (const [socketId, m] of memberships) {
      if (m.roomId === roomId && m.userId === userId) {
        return socketId;
      }
    }
    return null;
  };

  const getDynamicRoomOfUser = (roomId: string, userId: string): string | null => {
    for (const dr of dynamicRooms.values()) {
      if (dr.roomId === roomId && dr.mode === 'audio_chat' && dr.memberIds.has(userId)) {
        return `dyn:${dr.privateRoomId}`;
      }
    }
    return null;
  };

  const syncIsolation = (roomId: string): void => {
    void isolation.syncRoomIsolation(
      roomId,
      (uid) => {
        const dynId = getDynamicRoomOfUser(roomId, uid);
        if (dynId) return { privateZoneId: dynId, authorized: true };
        const zoneId = getPrivateZoneOfUser(roomId, uid);
        if (!zoneId) return { privateZoneId: null, authorized: true };
        const zoneAcl = getOrCreateAcl(roomId, zoneId);
        return { privateZoneId: zoneAcl.isLocked ? zoneId : null, authorized: isAuthorized(zoneAcl, uid) };
      },
      options.isMutuallyBlocked ? (a, b) => options.isMutuallyBlocked!(roomId, a, b) : undefined,
    );
  };

  const broadcastDynamicRooms = (roomId: string): void => {
    const roomsInSpace = Array.from(dynamicRooms.values()).filter((d) => d.roomId === roomId);
    for (const [socketId, m] of memberships) {
      if (m.roomId !== roomId) continue;
      const view: DynamicPrivateRoom[] = roomsInSpace.map((dr) => {
        const canSee = dr.hostId === m.userId || dr.memberIds.has(m.userId) || dr.invitedUserIds.has(m.userId);
        return {
          privateRoomId: dr.privateRoomId,
          roomId: dr.roomId,
          title: dr.title,
          hostId: dr.hostId,
          mode: dr.mode,
          inviteOnly: dr.inviteOnly,
          hasPasscode: Boolean(dr.passcode),
          capacity: dr.capacity,
          memberIds: canSee ? Array.from(dr.memberIds) : [],
          invitedUserIds: canSee ? Array.from(dr.invitedUserIds) : [],
          pendingKnocks: dr.hostId === m.userId ? Array.from(dr.pendingKnocks.values()) : [],
          occupantCount: dr.memberIds.size,
          createdAt: dr.createdAt,
        };
      });
      io.to(socketId).emit('private:dynamic_state', view);
    }
    syncIsolation(roomId);
  };

  const broadcastAcl = (acl: PodRecord): void => {
    for (const [socketId, m] of memberships) {
      if (m.roomId !== acl.roomId) continue;
      io.to(socketId).emit('private:state', serializeForViewer(acl, m.userId));
    }
    if (store.isClosedForOutsiders(acl)) {
      options.onVisibilityChanged?.(acl.roomId, acl.zoneId, Array.from(acl.occupants));
    }
    syncIsolation(acl.roomId);
  };
  broadcastAclRef = broadcastAcl;

  const getOutsideDoorPoint = (zone: ServerZoneDefinition): { x: number; y: number } => {
    if (zone.doorCollider) {
      return {
        x: zone.doorCollider.x + zone.doorCollider.width / 2,
        y: zone.doorCollider.y + zone.doorCollider.height + EJECTION_CLEARANCE_PX,
      };
    }
    const first = zone.polygon[0] ?? { x: 1280, y: 896 };
    return { x: first.x, y: first.y + EJECTION_CLEARANCE_PX };
  };

  const ejectUserOutside = (roomId: string, zone: ServerZoneDefinition, userId: string): void => {
    const safePos = getOutsideDoorPoint(zone);
    const acl = getOrCreateAcl(roomId, zone.zoneId);
    acl.occupants.delete(userId);
    acl.gateGrants.delete(userId);
    store.scheduleEmptyResetIfNeeded(acl);

    const member = rooms.get(roomId)?.get(userId);
    if (member) {
      rooms.get(roomId)?.set(userId, {
        ...member,
        transform: { ...member.transform, position: safePos },
      });
    }

    const socketId = findSocketForUser(roomId, userId);
    if (socketId) {
      io.to(socketId).emit('private:ejected', {
        zoneId: zone.zoneId,
        position: safePos,
        reason: 'Access revoked or pod is locked.',
      });
    }
    io.to(roomId).emit('room:event', {
      type: 'room:move',
      roomId,
      userId,
      transform: { position: safePos },
      sequence: Number.MAX_SAFE_INTEGER,
      timestamp: now(),
    });
  };

  const getPrivateZoneOfPoint = (pos: { x: number; y: number }): ServerZoneDefinition | null => {
    for (const z of privateZones) {
      if (isPointInsidePoly(pos, z.polygon)) {
        return z;
      }
    }
    return null;
  };

  const getPrivateZoneOfUser = (roomId: string, userId: string): string | null => {
    const member = rooms.get(roomId)?.get(userId);
    if (!member) return null;
    return getPrivateZoneOfPoint(member.transform.position)?.zoneId ?? null;
  };

  const enforceMovement = (
    roomId: string,
    userId: string,
    pos: { x: number; y: number },
  ): {
    readonly allowed: boolean;
    readonly position: { readonly x: number; readonly y: number };
    readonly rejectedZoneId?: string;
    readonly previousZoneId?: string | null;
    readonly currentZoneId?: string | null;
  } => {
    const previousZoneId =
      privateZones.find((z) => getOrCreateAcl(roomId, z.zoneId).occupants.has(userId))?.zoneId ??
      null;
    const targetZone = getPrivateZoneOfPoint(pos);
    const affectedAcls = new Set<PodRecord>();

    if (targetZone) {
      const acl = getOrCreateAcl(roomId, targetZone.zoneId);
      if (store.isClosedForOutsiders(acl) && !isAuthorized(acl, userId)) {
        const clamped = getOutsideDoorPoint(targetZone);
        const socketId = findSocketForUser(roomId, userId);
        if (socketId) {
          io.to(socketId).emit('private:ejected', {
            zoneId: targetZone.zoneId,
            position: clamped,
            reason:
              acl.passcodeHash
                ? 'Locked private pod — enter the access code at the gate.'
                : 'Private pod is occupied — door closed. Knock or wait for an access code.',
          });
        }
        return {
          allowed: false,
          position: clamped,
          rejectedZoneId: targetZone.zoneId,
          previousZoneId,
          currentZoneId: previousZoneId,
        };
      }
    }

    for (const zone of privateZones) {
      const acl = getOrCreateAcl(roomId, zone.zoneId);
      const wasIn = acl.occupants.has(userId);
      const isIn = targetZone?.zoneId === zone.zoneId;
      if (wasIn !== isIn) {
        if (isIn) {
          const wasEmpty = acl.occupants.size === 0;
          acl.occupants.add(userId);
          // First entrant owns the pod immediately so they can set a code or allow walk-ins.
          if (wasEmpty && !acl.ownerId) {
            acl.ownerId = userId;
            acl.allowWalkIns = false;
          }
          store.cancelEmptyReset(acl);
        } else {
          acl.occupants.delete(userId);
          store.scheduleEmptyResetIfNeeded(acl);
        }
        affectedAcls.add(acl);
      }
    }

    for (const acl of affectedAcls) {
      broadcastAcl(acl);
    }

    return {
      allowed: true,
      position: pos,
      previousZoneId,
      currentZoneId: targetZone?.zoneId ?? null,
    };
  };

  const registerSocket = (socket: Socket): void => {
    const getMember = () => {
      const m = memberships.get(socket.id);
      if (!m) return null;
      const member = rooms.get(m.roomId)?.get(m.userId);
      if (!member) return null;
      return { membership: m, member };
    };

    socket.on('private:sync', () => {
      const ctx = getMember();
      if (!ctx) return;
      for (const zone of privateZones) {
        const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
        socket.emit('private:state', serializeForViewer(acl, ctx.membership.userId));
      }
    });

    socket.on('private:claim', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = ZoneIdPayloadSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, code: 'INVALID_PAYLOAD', error: 'Invalid claim request.' });
        return;
      }
      const zoneId = normalizeZoneId(parsed.data.zoneId);
      const zone = zoneMap.get(zoneId);
      if (!zone) {
        ack?.({ ok: false, code: 'UNKNOWN_ZONE', error: 'Unknown private pod.' });
        return;
      }
      if (!isPointInsidePoly(ctx.member.transform.position, zone.polygon)) {
        ack?.({ ok: false, code: 'NOT_INSIDE', error: 'Enter the pod before locking it.' });
        return;
      }

      const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
      if (acl.isLocked && acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, code: 'UNAUTHORIZED', error: 'Pod is already claimed and locked.' });
        return;
      }

      acl.ownerId = ctx.membership.userId;
      acl.accessMode = 'invite_only';
      acl.isLocked = true;
      acl.passcodeHash = null;
      acl.passcodeSalt = null;
      acl.lockGeneration += 1;
      acl.gateGrants.clear();
      acl.occupants.add(ctx.membership.userId);
      acl.gateGrants.set(ctx.membership.userId, acl.lockGeneration);
      addInvited(acl, ctx.membership.userId);
      store.cancelEmptyReset(acl);
      broadcastAcl(acl);
      ack?.({
        ok: true,
        lockGeneration: acl.lockGeneration,
        state: serializeForViewer(acl, ctx.membership.userId),
      });
    });

    // P1.2: Set or rotate pod passcode (scrypt + random salt + monotonic lockGeneration).
    socket.on('private:set_passcode', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      void (async () => {
        const ctx = getMember();
        const parsed = SetPodPasscodePayloadSchema.safeParse(raw);
        if (!ctx || !parsed.success) {
          ack?.({
            ok: false,
            code: 'INVALID_PAYLOAD',
            error: parsed.error?.issues[0]?.message ?? 'Passcode must be 4–8 letters or digits.',
          });
          return;
        }
        const zone = zoneMap.get(normalizeZoneId(parsed.data.zoneId));
        if (!zone) {
          ack?.({ ok: false, code: 'UNKNOWN_ZONE', error: 'Unknown private pod.' });
          return;
        }
        const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
        const inside = isPointInsidePoly(ctx.member.transform.position, zone.polygon);
        if (acl.isLocked) {
          if (acl.ownerId !== ctx.membership.userId) {
            ack?.({ ok: false, code: 'UNAUTHORIZED', error: 'Only the pod owner can change the code.' });
            return;
          }
        } else if (!inside) {
          ack?.({ ok: false, code: 'NOT_INSIDE', error: 'Enter the pod before setting an access code.' });
          return;
        }

        const result = await store.setPasscode(
          acl,
          ctx.membership.userId,
          parsed.data.passcode,
          parsed.data.keepOccupants,
        );
        if (!result.ok) {
          ack?.({ ok: false, ...(result.code ? { code: result.code } : {}), ...(result.error ? { error: result.error } : {}) });
          return;
        }
        for (const ejectedId of result.ejectedUserIds) {
          ejectUserOutside(ctx.membership.roomId, zone, ejectedId);
        }
        options.onAudit?.(
          ctx.membership.roomId,
          ctx.membership.userId,
          ctx.member.displayName,
          'private_pod:passcode_set',
          zone.zoneId,
          `gen=${result.lockGeneration}`,
        );
        broadcastAcl(acl);
        ack?.({
          ok: true,
          ...(result.lockGeneration !== undefined ? { lockGeneration: result.lockGeneration } : {}),
          generatedPasscode: parsed.data.passcode,
          state: serializeForViewer(acl, ctx.membership.userId),
        });
      })();
    });

    // P1.2: Remove passcode & reset pod to `'open'`, invalidating unused grants.
    socket.on('private:remove_passcode', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = RemovePasscodePayloadSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, code: 'INVALID_PAYLOAD', error: 'Invalid remove passcode request.' });
        return;
      }
      const zone = zoneMap.get(normalizeZoneId(parsed.data.zoneId));
      if (!zone) {
        ack?.({ ok: false, code: 'UNKNOWN_ZONE', error: 'Unknown private pod.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
      if (acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, code: 'UNAUTHORIZED', error: 'Only the pod owner can remove the passcode.' });
        return;
      }
      const ejectedIds = store.removePasscode(acl, ctx.membership.userId, Boolean(parsed.data.ejectOthers));
      for (const ejectedId of ejectedIds) {
        ejectUserOutside(ctx.membership.roomId, zone, ejectedId);
      }
      broadcastAcl(acl);
      ack?.({
        ok: true,
        lockGeneration: acl.lockGeneration,
        state: serializeForViewer(acl, ctx.membership.userId),
      });
    });

    // P1.2: Verify passcode at locked gate with scrypt + timingSafeEqual + rate limits.
    socket.on('private:verify_passcode', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      void (async () => {
        const ctx = getMember();
        const parsed = VerifyPodPasscodePayloadSchema.safeParse(raw);
        if (!ctx || !parsed.success) {
          ack?.({
            ok: false,
            code: 'INVALID_PAYLOAD',
            error: parsed.error?.issues[0]?.message ?? 'Passcode must be 4–8 letters or digits.',
          });
          return;
        }
        const zone = zoneMap.get(normalizeZoneId(parsed.data.zoneId));
        if (!zone) {
          ack?.({ ok: false, code: 'UNKNOWN_ZONE', error: 'Unknown private pod.' });
          return;
        }
        const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
        const ip = socket.handshake.address || socket.id;
        const result = await store.verifyPasscode(
          acl,
          ctx.membership.userId,
          parsed.data.passcode,
          `${ctx.membership.roomId}:${ip}`,
          () => memberships.has(socket.id),
        );
        if (!result.ok) {
          ack?.({
            ok: false,
            ...(result.code ? { code: result.code } : {}),
            ...(result.error ? { error: result.error } : {}),
            ...(result.remainingAttempts !== undefined ? { remainingAttempts: result.remainingAttempts } : {}),
            ...(result.retryAfterSec !== undefined ? { retryAfterSec: result.retryAfterSec } : {}),
          });
          return;
        }
        broadcastAcl(acl);
        options.onAccessGranted?.(ctx.membership.roomId, ctx.membership.userId);
        ack?.({
          ok: true,
          ...(result.lockGeneration !== undefined ? { lockGeneration: result.lockGeneration } : {}),
          state: serializeForViewer(acl, ctx.membership.userId),
        });
      })();
    });

    // P1.2 / P1.3: Owner-controlled pod privacy & bypass settings.
    socket.on('private:update_settings', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = UpdatePodSettingsPayloadSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, code: 'INVALID_PAYLOAD', error: 'Invalid pod settings payload.' });
        return;
      }
      const zone = zoneMap.get(normalizeZoneId(parsed.data.zoneId));
      if (!zone) {
        ack?.({ ok: false, code: 'UNKNOWN_ZONE', error: 'Unknown private pod.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
      if (acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, code: 'UNAUTHORIZED', error: 'Only the pod owner can change pod settings.' });
        return;
      }
      if (parsed.data.showNamesToOutsiders !== undefined) {
        acl.showNamesToOutsiders = parsed.data.showNamesToOutsiders;
      }
      if (parsed.data.allowBypassForOwnerOrInvite !== undefined) {
        acl.allowBypassForOwnerOrInvite = parsed.data.allowBypassForOwnerOrInvite;
      }
      if (parsed.data.allowKnocks !== undefined) {
        acl.allowKnocks = parsed.data.allowKnocks;
        if (!acl.allowKnocks) {
          acl.pendingKnocks.clear();
        }
      }
      if (parsed.data.allowWalkIns !== undefined) {
        acl.allowWalkIns = parsed.data.allowWalkIns;
      }
      broadcastAcl(acl);
      ack?.({ ok: true, state: serializeForViewer(acl, ctx.membership.userId) });
    });

    socket.on('private:unlock', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = ZoneIdPayloadSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, code: 'INVALID_PAYLOAD', error: 'Invalid unlock request.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, parsed.data.zoneId);
      if (acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, code: 'UNAUTHORIZED', error: 'Only the pod owner can unlock this pod.' });
        return;
      }

      store.removePasscode(acl, ctx.membership.userId, false);
      broadcastAcl(acl);
      ack?.({
        ok: true,
        lockGeneration: acl.lockGeneration,
        state: serializeForViewer(acl, ctx.membership.userId),
      });
    });

    socket.on('private:invite', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = InvitePayloadSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid invite payload.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, parsed.data.zoneId);
      if (acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, error: 'Only the room owner can invite peers.' });
        return;
      }
      addInvited(acl, parsed.data.targetUserId);
      acl.pendingKnocks.delete(parsed.data.targetUserId);

      // R1.5: Suppress direct invite popups between mutually blocked users.
      if (!options.isMutuallyBlocked?.(ctx.membership.roomId, ctx.membership.userId, parsed.data.targetUserId)) {
        const targetSocketId = findSocketForUser(ctx.membership.roomId, parsed.data.targetUserId);
        if (targetSocketId) {
          io.to(targetSocketId).emit('private:invited', {
            zoneId: acl.zoneId,
            invitedBy: ctx.member.displayName,
          });
        }
      }
      broadcastAcl(acl);
      ack?.({ ok: true, state: serializeForViewer(acl, ctx.membership.userId) });
    });

    socket.on('private:knock', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = ZoneIdPayloadSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, code: 'INVALID_PAYLOAD', error: 'Invalid knock request.' });
        return;
      }
      const zone = zoneMap.get(normalizeZoneId(parsed.data.zoneId));
      if (!zone) {
        ack?.({ ok: false, code: 'UNKNOWN_ZONE', error: 'Unknown private pod.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
      if (!store.isClosedForOutsiders(acl)) {
        ack?.({ ok: false, error: 'Pod is unlocked — walk right in.' });
        return;
      }
      if (!acl.allowKnocks) {
        ack?.({ ok: false, code: 'UNAUTHORIZED', error: 'This pod is Code Only — knocking is disabled.' });
        return;
      }
      if (isAuthorized(acl, ctx.membership.userId)) {
        ack?.({ ok: false, error: 'You already have access to this pod.' });
        return;
      }

      const cooldownKey = `${ctx.membership.roomId}:${zone.zoneId}:${ctx.membership.userId}`;
      const ts = now();
      const lastKnock = knockTimestamps.get(cooldownKey) ?? 0;
      if (ts - lastKnock < knockCooldownMs) {
        ack?.({ ok: false, error: 'Please wait a few seconds before knocking again.' });
        return;
      }
      knockTimestamps.set(cooldownKey, ts);

      if (acl.ownerId && options.isMutuallyBlocked?.(ctx.membership.roomId, ctx.membership.userId, acl.ownerId)) {
        ack?.({ ok: false, error: 'Unable to knock on this room right now.' });
        return;
      }

      const knock: KnockRequest = {
        zoneId: zone.zoneId,
        requesterId: ctx.membership.userId,
        requesterName: ctx.member.displayName,
        requestedAt: ts,
      };
      acl.pendingKnocks.set(ctx.membership.userId, knock);
      broadcastAcl(acl);
      ack?.({ ok: true });
    });

    socket.on('private:knock_respond', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = KnockRespondSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid knock response.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, parsed.data.zoneId);
      if (acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, error: 'Only the room owner can respond to knocks.' });
        return;
      }
      acl.pendingKnocks.delete(parsed.data.requesterId);
      if (parsed.data.approve) {
        addInvited(acl, parsed.data.requesterId);
        // Grant entry for the current lockGeneration when owner explicitly approves a knock.
        acl.gateGrants.set(parsed.data.requesterId, acl.lockGeneration);
        options.onAccessGranted?.(ctx.membership.roomId, parsed.data.requesterId);
        const targetSocketId = findSocketForUser(ctx.membership.roomId, parsed.data.requesterId);
        if (targetSocketId) {
          io.to(targetSocketId).emit('private:invited', {
            zoneId: acl.zoneId,
            invitedBy: ctx.member.displayName,
          });
        }
      }
      broadcastAcl(acl);
      ack?.({ ok: true, state: serializeForViewer(acl, ctx.membership.userId) });
    });

    socket.on('private:kick', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = KickPayloadSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid kick request.' });
        return;
      }
      const zone = zoneMap.get(normalizeZoneId(parsed.data.zoneId));
      if (!zone) {
        ack?.({ ok: false, error: 'Unknown private pod.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
      if (acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, error: 'Only the pod owner can revoke access.' });
        return;
      }
      if (parsed.data.targetUserId === ctx.membership.userId) {
        ack?.({ ok: false, error: 'Transfer ownership or unlock before leaving.' });
        return;
      }

      acl.invitedUserIds.delete(parsed.data.targetUserId);
      acl.gateGrants.delete(parsed.data.targetUserId);
      const idx = acl.invitedOrder.indexOf(parsed.data.targetUserId);
      if (idx !== -1) acl.invitedOrder.splice(idx, 1);
      ejectUserOutside(ctx.membership.roomId, zone, parsed.data.targetUserId);
      broadcastAcl(acl);
      ack?.({ ok: true, state: serializeForViewer(acl, ctx.membership.userId) });
    });

    socket.on('private:transfer', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = TransferPayloadSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid transfer request.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, parsed.data.zoneId);
      if (acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, error: 'Only the room owner can transfer ownership.' });
        return;
      }
      acl.ownerId = parsed.data.newOwnerId;
      addInvited(acl, parsed.data.newOwnerId);
      broadcastAcl(acl);
      ack?.({ ok: true, state: serializeForViewer(acl, ctx.membership.userId) });
    });

    // R1.2: Dynamic temporary isolated private rooms.
    socket.on('private:create_dynamic', (raw: unknown, ack?: (res: { ok: boolean; privateRoomId?: string; error?: string }) => void) => {
      const ctx = getMember();
      const parsed = z
        .object({
          title: z.string().trim().min(1).max(64),
          mode: DynamicPrivateRoomModeSchema.default('audio_chat'),
          inviteOnly: z.boolean().default(true),
          passcode: z.string().max(32).optional(),
          capacity: z.number().int().min(2).max(50).default(8),
        })
        .safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid dynamic private room payload.' });
        return;
      }
      if (options.canCreateDynamicRoom && !options.canCreateDynamicRoom(ctx.membership.roomId, ctx.membership.userId)) {
        ack?.({ ok: false, error: 'Missing create_private_room permission.' });
        return;
      }
      const privateRoomId = `dyn-${randomUUID().slice(0, 8)}`;
      dynamicRooms.set(privateRoomId, {
        privateRoomId,
        roomId: ctx.membership.roomId,
        title: parsed.data.title,
        hostId: ctx.membership.userId,
        mode: parsed.data.mode,
        inviteOnly: parsed.data.inviteOnly,
        ...(parsed.data.passcode ? { passcode: parsed.data.passcode } : {}),
        capacity: parsed.data.capacity,
        memberIds: new Set([ctx.membership.userId]),
        invitedUserIds: new Set([ctx.membership.userId]),
        pendingKnocks: new Map(),
        createdAt: now(),
        cleanupTimer: null,
      });
      options.onAudit?.(ctx.membership.roomId, ctx.membership.userId, ctx.member.displayName, 'private_room:created', privateRoomId, parsed.data.title);
      broadcastDynamicRooms(ctx.membership.roomId);
      ack?.({ ok: true, privateRoomId });
    });

    socket.on('private:join_dynamic', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getMember();
      const parsed = z.object({ privateRoomId: z.string().trim().min(1).max(64), passcode: z.string().max(32).optional() }).safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid join request.' });
        return;
      }
      const dr = dynamicRooms.get(parsed.data.privateRoomId);
      if (!dr || dr.roomId !== ctx.membership.roomId) {
        ack?.({ ok: false, error: 'Private room not found.' });
        return;
      }
      if (dr.memberIds.size >= dr.capacity && !dr.memberIds.has(ctx.membership.userId)) {
        ack?.({ ok: false, error: 'Private room is at capacity.' });
        return;
      }
      const authorized =
        dr.hostId === ctx.membership.userId ||
        dr.invitedUserIds.has(ctx.membership.userId) ||
        (!dr.inviteOnly && (!dr.passcode || dr.passcode === parsed.data.passcode));
      if (!authorized) {
        ack?.({ ok: false, error: 'Invite or valid passcode required.' });
        return;
      }
      if (dr.cleanupTimer) {
        clearTimeout(dr.cleanupTimer);
        dr.cleanupTimer = null;
      }
      dr.memberIds.add(ctx.membership.userId);
      broadcastDynamicRooms(dr.roomId);
      ack?.({ ok: true });
    });

    socket.on('private:leave_dynamic', (raw: unknown) => {
      const ctx = getMember();
      const parsed = z.object({ privateRoomId: z.string().trim().min(1).max(64) }).safeParse(raw);
      if (!ctx || !parsed.success) return;
      const dr = dynamicRooms.get(parsed.data.privateRoomId);
      if (!dr || dr.roomId !== ctx.membership.roomId) return;
      dr.memberIds.delete(ctx.membership.userId);
      if (dr.memberIds.size === 0 && !dr.cleanupTimer) {
        dr.cleanupTimer = setTimeout(() => {
          if (dr.memberIds.size === 0) {
            dynamicRooms.delete(dr.privateRoomId);
            broadcastDynamicRooms(dr.roomId);
          }
        }, emptyDynamicGraceMs);
        dr.cleanupTimer.unref?.();
      }
      broadcastDynamicRooms(dr.roomId);
    });

    socket.on('private:invite_dynamic', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getMember();
      const parsed = z.object({ privateRoomId: z.string().trim().min(1).max(64), targetUserId: z.string().trim().min(1).max(64) }).safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid dynamic invite payload.' });
        return;
      }
      const dr = dynamicRooms.get(parsed.data.privateRoomId);
      if (!dr || dr.roomId !== ctx.membership.roomId || dr.hostId !== ctx.membership.userId) {
        ack?.({ ok: false, error: 'Only the private room host can invite users.' });
        return;
      }
      if (options.isMutuallyBlocked?.(dr.roomId, ctx.membership.userId, parsed.data.targetUserId)) {
        ack?.({ ok: false, error: 'Cannot invite this user.' });
        return;
      }
      dr.invitedUserIds.add(parsed.data.targetUserId);
      broadcastDynamicRooms(dr.roomId);
      ack?.({ ok: true });
    });

    socket.on('private:dissolve_dynamic', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getMember();
      const parsed = z.object({ privateRoomId: z.string().trim().min(1).max(64) }).safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid dissolve payload.' });
        return;
      }
      const dr = dynamicRooms.get(parsed.data.privateRoomId);
      if (!dr || dr.roomId !== ctx.membership.roomId) {
        ack?.({ ok: false, error: 'Private room not found.' });
        return;
      }
      if (dr.hostId !== ctx.membership.userId && !(options.canCreateDynamicRoom?.(dr.roomId, ctx.membership.userId) ?? false)) {
        ack?.({ ok: false, error: 'Only the host can dissolve this private room.' });
        return;
      }
      if (dr.cleanupTimer) clearTimeout(dr.cleanupTimer);
      dynamicRooms.delete(dr.privateRoomId);
      options.onAudit?.(ctx.membership.roomId, ctx.membership.userId, ctx.member.displayName, 'private_room:dissolved', dr.privateRoomId, dr.title);
      broadcastDynamicRooms(dr.roomId);
      ack?.({ ok: true });
    });
  };

  return {
    registerSocket,
    onUserJoin: (socket, roomId, userId, pos) => {
      // Cancel pending owner grace / empty-pod reset timer if returning inside.
      for (const zone of privateZones) {
        const acl = getOrCreateAcl(roomId, zone.zoneId);
        if (acl.ownerId === userId) {
          store.cancelOwnerGrace(acl);
        }
        if (isPointInsidePoly(pos, zone.polygon) && isAuthorized(acl, userId)) {
          const wasEmpty = acl.occupants.size === 0;
          acl.occupants.add(userId);
          if (wasEmpty && !acl.ownerId) {
            acl.ownerId = userId;
            acl.allowWalkIns = false;
          }
          store.cancelEmptyReset(acl);
        }
        socket.emit('private:state', serializeForViewer(acl, userId));
      }
    },
    onUserLeave: (roomId, userId, isReconnectSwap) => {
      if (isReconnectSwap) {
        return;
      }
      for (const zone of privateZones) {
        const acl = getOrCreateAcl(roomId, zone.zoneId);
        const wasOccupant = acl.occupants.delete(userId);
        if (acl.ownerId === userId) {
          store.scheduleOwnerGrace(acl);
        }
        if (wasOccupant) {
          store.scheduleEmptyResetIfNeeded(acl);
        }
        broadcastAcl(acl);
      }
    },
    enforceMovement,
    isAuthorizedForZone: (roomId, zoneId, userId) => {
      const acl = store.getRecord(roomId, zoneId);
      return acl ? isAuthorized(acl, userId) : true;
    },
    isZoneLocked: (roomId, zoneId) => {
      const acl = store.getRecord(roomId, zoneId);
      return acl ? store.isClosedForOutsiders(acl) : false;
    },
    isDynamicRoomMember: (roomId, privateRoomId, userId) => {
      const dr = dynamicRooms.get(privateRoomId);
      return Boolean(dr && dr.roomId === roomId && dr.memberIds.has(userId));
    },
    getPrivateZoneOfUser,
    getAuthorizedOccupants: (roomId, zoneId) => {
      const acl = getOrCreateAcl(roomId, zoneId);
      return Array.from(acl.occupants).filter((uid) => isAuthorized(acl, uid));
    },
    grantInviteAccess: (roomId, zoneId, userId) => {
      const acl = getOrCreateAcl(roomId, zoneId);
      addInvited(acl, userId);
      acl.gateGrants.set(userId, acl.lockGeneration);
      acl.pendingKnocks.delete(userId);
      options.onAccessGranted?.(roomId, userId);
      broadcastAcl(acl);
    },
    syncIsolation,
    isolation,
    store,
    dispose: () => {
      store.dispose();
      for (const dr of dynamicRooms.values()) {
        if (dr.cleanupTimer) clearTimeout(dr.cleanupTimer);
      }
    },
  };
}
