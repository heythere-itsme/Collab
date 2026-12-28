/**
 * @fileoverview Shared Zod schemas and inferred TypeScript types for coordinates,
 * room events, and chat payloads across web and server workspaces.
 * @module @collab/shared/types
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 */

import { z } from 'zod';

/* -------------------------------------------------------------------------- */
/*                                Coordinates                                 */
/* -------------------------------------------------------------------------- */

/**
 * Schema for a 2D world-space coordinate point (units: pixels).
 */
export const CoordinatesSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});

/** Inferred 2D world-space coordinate type (units: pixels). */
export type Coordinates = z.infer<typeof CoordinatesSchema>;

/**
 * Schema for a 2D velocity vector (units: pixels per second).
 */
export const VelocitySchema = z.object({
  vx: z.number().finite(),
  vy: z.number().finite(),
});

/** Inferred 2D velocity vector type (units: pixels per second). */
export type Velocity = z.infer<typeof VelocitySchema>;

/**
 * Schema for a participant's directional facing state.
 */
export const FacingDirectionSchema = z.enum(['up', 'down', 'left', 'right']);

/** Inferred facing direction union type. */
export type FacingDirection = z.infer<typeof FacingDirectionSchema>;

/**
 * Schema for a participant's spatial transform snapshot.
 */
export const ParticipantTransformSchema = z.object({
  position: CoordinatesSchema,
  velocity: VelocitySchema.optional(),
  facing: FacingDirectionSchema.optional(),
});

/** Inferred participant spatial transform type. */
export type ParticipantTransform = z.infer<typeof ParticipantTransformSchema>;

/* -------------------------------------------------------------------------- */
/*                               Chat Payloads                                */
/* -------------------------------------------------------------------------- */

/**
 * Schema for the scope/channel of a chat message.
 */
export const ChatScopeSchema = z.enum(['room', 'proximity', 'direct']);

/** Inferred chat scope union type. */
export type ChatScope = z.infer<typeof ChatScopeSchema>;

/**
 * Schema for an outbound client chat payload.
 */
export const ChatPayloadSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  senderId: z.string().min(1),
  scope: ChatScopeSchema.default('room'),
  body: z.string().trim().min(1).max(1000),
  recipientId: z.string().min(1).optional(),
  coordinates: CoordinatesSchema.optional(),
  sentAt: z.number().int().nonnegative(),
});

/** Inferred outbound/inbound chat payload type. */
export type ChatPayload = z.infer<typeof ChatPayloadSchema>;

/**
 * Schema for a persisted/broadcast chat message with sender display metadata.
 */
export const ChatMessageSchema = ChatPayloadSchema.extend({
  senderName: z.string().min(1).max(64),
});

/** Inferred broadcast chat message type. */
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/* -------------------------------------------------------------------------- */
/*                                Room Events                                 */
/* -------------------------------------------------------------------------- */

/**
 * Schema for a participant record within a room snapshot.
 */
export const RoomMemberSchema = z.object({
  userId: z.string().min(1),
  displayName: z.string().min(1).max(64),
  colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  transform: ParticipantTransformSchema,
  joinedAt: z.number().int().nonnegative(),
});

/** Inferred room member type. */
export type RoomMember = z.infer<typeof RoomMemberSchema>;

/**
 * Schema for a participant joining a room.
 */
export const RoomJoinEventSchema = z.object({
  type: z.literal('room:join'),
  roomId: z.string().min(1),
  member: RoomMemberSchema,
  timestamp: z.number().int().nonnegative(),
});

/** Inferred room join event type. */
export type RoomJoinEvent = z.infer<typeof RoomJoinEventSchema>;

/**
 * Schema for a participant leaving a room.
 */
export const RoomLeaveEventSchema = z.object({
  type: z.literal('room:leave'),
  roomId: z.string().min(1),
  userId: z.string().min(1),
  timestamp: z.number().int().nonnegative(),
});

/** Inferred room leave event type. */
export type RoomLeaveEvent = z.infer<typeof RoomLeaveEventSchema>;

/**
 * Schema for a participant movement update event.
 */
export const RoomMoveEventSchema = z.object({
  type: z.literal('room:move'),
  roomId: z.string().min(1),
  userId: z.string().min(1),
  transform: ParticipantTransformSchema,
  sequence: z.number().int().nonnegative(),
  timestamp: z.number().int().nonnegative(),
});

/** Inferred room move event type. */
export type RoomMoveEvent = z.infer<typeof RoomMoveEventSchema>;

/**
 * Schema for a chat message broadcast within a room.
 */
export const RoomChatEventSchema = z.object({
  type: z.literal('room:chat'),
  roomId: z.string().min(1),
  message: ChatMessageSchema,
  timestamp: z.number().int().nonnegative(),
});

/** Inferred room chat event type. */
export type RoomChatEvent = z.infer<typeof RoomChatEventSchema>;

/**
 * Schema for a full room state synchronization snapshot.
 */
export const RoomSnapshotEventSchema = z.object({
  type: z.literal('room:snapshot'),
  roomId: z.string().min(1),
  members: z.array(RoomMemberSchema),
  timestamp: z.number().int().nonnegative(),
});

/** Inferred room snapshot event type. */
export type RoomSnapshotEvent = z.infer<typeof RoomSnapshotEventSchema>;

/**
 * Discriminated union schema covering all supported room events.
 */
export const RoomEventSchema = z.discriminatedUnion('type', [
  RoomJoinEventSchema,
  RoomLeaveEventSchema,
  RoomMoveEventSchema,
  RoomChatEventSchema,
  RoomSnapshotEventSchema,
]);

/** Inferred discriminated union of all room events. */
export type RoomEvent = z.infer<typeof RoomEventSchema>;
