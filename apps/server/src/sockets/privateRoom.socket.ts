/**
 * @fileoverview Server-authoritative ACL manager and Socket.IO handlers for
 * invite-only private rooms (`private-vault-a`, `private-vault-b`). Enforces
 * physical anti-spoof coordinate clamping outside locked `doorCollider`s,
 * knock cooldowns, ownership transfer/grace windows, privacy-filtered ACL
 * broadcasts, and LiveKit SFU track-subscription isolation.
 * @module @collab/server/sockets/privateRoom
 * @see F1.2 — Invite-only private rooms with strict access & acoustic isolation
 */

import {
  InvitePayloadSchema,
  type DoorCollider,
  type KnockRequest,
  type PrivateRoomActionAck,
  type PrivateRoomState,
  type RoomMember,
} from '@collab/shared';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import { z } from 'zod';
import { LiveKitIsolationService } from '../services/livekitIsolation.js';
import type { ActiveSocketMembership } from './chat.socket.js';

/** Cooldown between knock requests from the same user to one room (unit: milliseconds). */
export const KNOCK_COOLDOWN_MS = 5_000;

/** Grace window before reassigning ownership when a room owner drops abruptly (unit: milliseconds). */
export const OWNER_RECONNECT_GRACE_MS = 10_000;

/** Distance outside a locked door where rejected/kicked peers are clamped (unit: pixels). */
const EJECTION_CLEARANCE_PX = 36;

export interface ServerZoneDefinition {
  readonly zoneId: string;
  readonly label: string;
  readonly kind: 'open' | 'private_invite' | 'video_call';
  readonly capacity: number;
  readonly polygon: readonly { readonly x: number; readonly y: number }[];
  readonly doorCollider?: DoorCollider;
}

interface InternalPrivateRoomAcl {
  readonly roomId: string;
  readonly zoneId: string;
  ownerId: string | null;
  isLocked: boolean;
  readonly invitedOrder: string[];
  readonly invitedUserIds: Set<string>;
  readonly pendingKnocks: Map<string, KnockRequest>;
  readonly occupants: Set<string>;
  ownerGraceTimer: ReturnType<typeof setTimeout> | null;
}

const ZoneIdPayloadSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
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
  readonly now?: () => number;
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

  const zoneLayer = raw.layers?.find(
    (l) => (l.name === 'private_zones' || l.name === 'zones') && l.type === 'objectgroup',
  );
  const zones: ServerZoneDefinition[] = [];
  for (const obj of zoneLayer?.objects ?? []) {
    if (obj.visible === false || typeof obj.x !== 'number' || typeof obj.y !== 'number') {
      continue;
    }
    const getProp = (key: string) => obj.properties?.find((p) => p.name === key)?.value;
    const zoneId =
      (typeof getProp('zoneId') === 'string' ? (getProp('zoneId') as string) : obj.name) ?? '';
    if (!zoneId) continue;
    const label =
      typeof getProp('label') === 'string' ? (getProp('label') as string) : zoneId;
    const rawKind = typeof getProp('kind') === 'string' ? (getProp('kind') as string) : obj.type;
    const kind: ServerZoneDefinition['kind'] =
      rawKind === 'open' || rawKind === 'video_call' ? rawKind : 'private_invite';
    const capacity =
      typeof getProp('capacity') === 'number' ? (getProp('capacity') as number) : 16;
    const doorName =
      typeof getProp('doorCollider') === 'string' ? (getProp('doorCollider') as string) : undefined;
    const doorCollider = doorName ? doorByName.get(doorName) : undefined;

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
  ) => { readonly allowed: boolean; readonly position: { readonly x: number; readonly y: number }; readonly rejectedZoneId?: string };
  readonly isAuthorizedForZone: (roomId: string, zoneId: string, userId: string) => boolean;
  readonly getPrivateZoneOfUser: (roomId: string, userId: string) => string | null;
  readonly getAuthorizedOccupants: (roomId: string, zoneId: string) => readonly string[];
  readonly grantInviteAccess: (roomId: string, zoneId: string, userId: string) => void;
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

  const acls = new Map<string, InternalPrivateRoomAcl>();
  const knockTimestamps = new Map<string, number>();

  const aclKey = (roomId: string, zoneId: string): string => `${roomId}::${zoneId}`;

  const getOrCreateAcl = (roomId: string, zoneId: string): InternalPrivateRoomAcl => {
    const key = aclKey(roomId, zoneId);
    let acl = acls.get(key);
    if (!acl) {
      acl = {
        roomId,
        zoneId,
        ownerId: null,
        isLocked: false,
        invitedOrder: [],
        invitedUserIds: new Set(),
        pendingKnocks: new Map(),
        occupants: new Set(),
        ownerGraceTimer: null,
      };
      acls.set(key, acl);
    }
    return acl;
  };

  const addInvited = (acl: InternalPrivateRoomAcl, userId: string): void => {
    if (!acl.invitedUserIds.has(userId)) {
      acl.invitedUserIds.add(userId);
      acl.invitedOrder.push(userId);
    }
  };

  const isAuthorized = (acl: InternalPrivateRoomAcl, userId: string): boolean =>
    !acl.isLocked || acl.ownerId === userId || acl.invitedUserIds.has(userId);

  const serializeForViewer = (
    acl: InternalPrivateRoomAcl,
    viewerId: string,
  ): PrivateRoomState => {
    const isOwner = acl.ownerId === viewerId;
    const canSeeInside = isOwner || !acl.isLocked || acl.invitedUserIds.has(viewerId);
    // WHY: Never leak occupant identities, invite lists, or knock requests to
    // unauthorized outsiders inspecting locked room state over WebSockets.
    return {
      zoneId: acl.zoneId,
      ownerId: isOwner || canSeeInside ? acl.ownerId : null,
      isLocked: acl.isLocked,
      occupantCount: acl.occupants.size,
      occupants: canSeeInside ? Array.from(acl.occupants) : [],
      invitedUserIds: canSeeInside ? Array.from(acl.invitedUserIds) : [],
      pendingKnocks: isOwner ? Array.from(acl.pendingKnocks.values()) : [],
    };
  };

  const findSocketForUser = (roomId: string, userId: string): string | null => {
    for (const [socketId, m] of memberships) {
      if (m.roomId === roomId && m.userId === userId) {
        return socketId;
      }
    }
    return null;
  };

  const broadcastAcl = (acl: InternalPrivateRoomAcl): void => {
    for (const [socketId, m] of memberships) {
      if (m.roomId !== acl.roomId) continue;
      io.to(socketId).emit('private:state', serializeForViewer(acl, m.userId));
    }

    void isolation.syncRoomIsolation(acl.roomId, (uid) => {
      const zoneId = getPrivateZoneOfUser(acl.roomId, uid);
      if (!zoneId) {
        return { privateZoneId: null, authorized: true };
      }
      const zoneAcl = getOrCreateAcl(acl.roomId, zoneId);
      return {
        privateZoneId: zoneAcl.isLocked ? zoneId : null,
        authorized: isAuthorized(zoneAcl, uid),
      };
    });
  };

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
        reason: 'Access revoked or room is locked.',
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

  const handleOwnerGraceExpiry = (acl: InternalPrivateRoomAcl): void => {
    acl.ownerGraceTimer = null;
    // Transfer ownership to earliest remaining invited occupant if any exist.
    const nextOwner = acl.invitedOrder.find(
      (candidate) => candidate !== acl.ownerId && acl.occupants.has(candidate),
    );
    if (nextOwner) {
      acl.ownerId = nextOwner;
    } else if (acl.occupants.size === 0) {
      acl.ownerId = null;
      acl.isLocked = false;
      acl.invitedUserIds.clear();
      acl.invitedOrder.length = 0;
      acl.pendingKnocks.clear();
    } else {
      const firstOccupant = Array.from(acl.occupants)[0] ?? null;
      acl.ownerId = firstOccupant;
      if (firstOccupant) {
        addInvited(acl, firstOccupant);
      }
    }
    broadcastAcl(acl);
  };

  const enforceMovement = (
    roomId: string,
    userId: string,
    pos: { x: number; y: number },
  ): {
    readonly allowed: boolean;
    readonly position: { readonly x: number; readonly y: number };
    readonly rejectedZoneId?: string;
  } => {
    const targetZone = getPrivateZoneOfPoint(pos);
    const affectedAcls = new Set<InternalPrivateRoomAcl>();

    if (targetZone) {
      const acl = getOrCreateAcl(roomId, targetZone.zoneId);
      if (acl.isLocked && !isAuthorized(acl, userId)) {
        const clamped = getOutsideDoorPoint(targetZone);
        const socketId = findSocketForUser(roomId, userId);
        if (socketId) {
          io.to(socketId).emit('private:ejected', {
            zoneId: targetZone.zoneId,
            position: clamped,
            reason: 'Locked private room — ask the owner for an invite.',
          });
        }
        return { allowed: false, position: clamped, rejectedZoneId: targetZone.zoneId };
      }
    }

    for (const zone of privateZones) {
      const acl = getOrCreateAcl(roomId, zone.zoneId);
      const wasIn = acl.occupants.has(userId);
      const isIn = targetZone?.zoneId === zone.zoneId;
      if (wasIn !== isIn) {
        if (isIn) {
          acl.occupants.add(userId);
        } else {
          acl.occupants.delete(userId);
        }
        affectedAcls.add(acl);
      }
    }

    for (const acl of affectedAcls) {
      broadcastAcl(acl);
    }

    return { allowed: true, position: pos };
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
        ack?.({ ok: false, error: 'Invalid claim request.' });
        return;
      }
      const zone = zoneMap.get(parsed.data.zoneId);
      if (!zone) {
        ack?.({ ok: false, error: 'Unknown private room.' });
        return;
      }
      if (!isPointInsidePoly(ctx.member.transform.position, zone.polygon)) {
        ack?.({ ok: false, error: 'Enter the room before claiming it.' });
        return;
      }

      const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
      if (acl.isLocked && acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, error: 'Room is already claimed and locked.' });
        return;
      }

      acl.ownerId = ctx.membership.userId;
      acl.isLocked = true;
      acl.occupants.add(ctx.membership.userId);
      addInvited(acl, ctx.membership.userId);
      broadcastAcl(acl);
      ack?.({ ok: true, state: serializeForViewer(acl, ctx.membership.userId) });
    });

    socket.on('private:unlock', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = ZoneIdPayloadSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid unlock request.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, parsed.data.zoneId);
      if (acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, error: 'Only the room owner can unlock this room.' });
        return;
      }

      acl.isLocked = false;
      acl.ownerId = null;
      acl.pendingKnocks.clear();
      broadcastAcl(acl);
      ack?.({ ok: true, state: serializeForViewer(acl, ctx.membership.userId) });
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

      const targetSocketId = findSocketForUser(ctx.membership.roomId, parsed.data.targetUserId);
      if (targetSocketId) {
        io.to(targetSocketId).emit('private:invited', {
          zoneId: acl.zoneId,
          invitedBy: ctx.member.displayName,
        });
      }
      broadcastAcl(acl);
      ack?.({ ok: true, state: serializeForViewer(acl, ctx.membership.userId) });
    });

    socket.on('private:knock', (raw: unknown, ack?: (res: PrivateRoomActionAck) => void) => {
      const ctx = getMember();
      const parsed = ZoneIdPayloadSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid knock request.' });
        return;
      }
      const zone = zoneMap.get(parsed.data.zoneId);
      if (!zone) {
        ack?.({ ok: false, error: 'Unknown private room.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
      if (!acl.isLocked) {
        ack?.({ ok: false, error: 'Room is unlocked — walk right in.' });
        return;
      }
      if (isAuthorized(acl, ctx.membership.userId)) {
        ack?.({ ok: false, error: 'You already have access to this room.' });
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
      const zone = zoneMap.get(parsed.data.zoneId);
      if (!zone) {
        ack?.({ ok: false, error: 'Unknown private room.' });
        return;
      }
      const acl = getOrCreateAcl(ctx.membership.roomId, zone.zoneId);
      if (acl.ownerId !== ctx.membership.userId) {
        ack?.({ ok: false, error: 'Only the room owner can revoke access.' });
        return;
      }
      if (parsed.data.targetUserId === ctx.membership.userId) {
        ack?.({ ok: false, error: 'Transfer ownership or unlock before leaving.' });
        return;
      }

      acl.invitedUserIds.delete(parsed.data.targetUserId);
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
  };

  return {
    registerSocket,
    onUserJoin: (socket, roomId, userId, pos) => {
      // Cancel pending owner grace timer if owner reconnected cleanly.
      for (const zone of privateZones) {
        const acl = getOrCreateAcl(roomId, zone.zoneId);
        if (acl.ownerId === userId && acl.ownerGraceTimer) {
          clearTimeout(acl.ownerGraceTimer);
          acl.ownerGraceTimer = null;
        }
        if (isPointInsidePoly(pos, zone.polygon) && isAuthorized(acl, userId)) {
          acl.occupants.add(userId);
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
        acl.occupants.delete(userId);
        if (acl.ownerId === userId) {
          // Preserve invite/ownership across brief Wi-Fi drops before reassigning.
          if (acl.ownerGraceTimer) {
            clearTimeout(acl.ownerGraceTimer);
          }
          acl.ownerGraceTimer = setTimeout(() => {
            handleOwnerGraceExpiry(acl);
          }, ownerGraceMs);
          acl.ownerGraceTimer.unref?.();
        }
        broadcastAcl(acl);
      }
    },
    enforceMovement,
    isAuthorizedForZone: (roomId, zoneId, userId) => {
      const acl = acls.get(aclKey(roomId, zoneId));
      return acl ? isAuthorized(acl, userId) : true;
    },
    getPrivateZoneOfUser,
    getAuthorizedOccupants: (roomId, zoneId) => {
      const acl = getOrCreateAcl(roomId, zoneId);
      return Array.from(acl.occupants).filter((uid) => isAuthorized(acl, uid));
    },
    grantInviteAccess: (roomId, zoneId, userId) => {
      const acl = getOrCreateAcl(roomId, zoneId);
      addInvited(acl, userId);
      acl.pendingKnocks.delete(userId);
      broadcastAcl(acl);
    },
    dispose: () => {
      for (const acl of acls.values()) {
        if (acl.ownerGraceTimer) {
          clearTimeout(acl.ownerGraceTimer);
          acl.ownerGraceTimer = null;
        }
      }
    },
  };
}
