/**
 * @fileoverview Shared Zod schemas and inferred TypeScript types for coordinates,
 * room events, multi-room zone metadata (F1.1), private-room ACLs (F1.2),
 * global/tagged chat channels (F1.3), signed deep-link invites (F1.4), and
 * video-call room states (F1.5).
 * @module @collab/shared/types
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 * @see F1.1–F1.5 — Milestone v1.2 features expansion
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
/*                       F1.1 — Zone Metadata & Seats                         */
/* -------------------------------------------------------------------------- */

/**
 * Schema categorizing rooms across the expanded 80x56 office floorplan.
 */
export const ZoneKindSchema = z.enum(['open', 'private_invite', 'video_call']);

/** Inferred zone category union type. */
export type ZoneKind = z.infer<typeof ZoneKindSchema>;

/**
 * Schema for a rectangular axis-aligned collider (e.g. doorCollider).
 */
export const DoorColliderSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string().min(1),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive(),
  height: z.number().positive(),
});

/** Inferred door collider rectangle type. */
export type DoorCollider = z.infer<typeof DoorColliderSchema>;

/**
 * Schema describing typed metadata for a named floorplan zone.
 */
export const ZoneMetadataSchema = z.object({
  zoneId: z.string().min(1),
  label: z.string().min(1).max(64),
  kind: ZoneKindSchema,
  capacity: z.number().int().positive(),
  polygon: z.array(CoordinatesSchema).min(3),
  doorCollider: DoorColliderSchema.optional(),
  themeKey: z.string().min(1),
});

/** Inferred typed zone metadata record. */
export type ZoneMetadata = z.infer<typeof ZoneMetadataSchema>;

/**
 * Schema for sittable interactable furniture objects (chairs, sofas, benches).
 */
export const InteractableSeatKindSchema = z.enum(['chair', 'sofa', 'bench']);

/** Inferred interactable seat kind union type. */
export type InteractableSeatKind = z.infer<typeof InteractableSeatKindSchema>;

export const InteractableSeatSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).max(64),
  kind: InteractableSeatKindSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  facing: FacingDirectionSchema.default('down'),
});

/** Inferred sittable seat object type. */
export type InteractableSeat = z.infer<typeof InteractableSeatSchema>;

/* -------------------------------------------------------------------------- */
/*                     F1.2 — Invite-Only Private Rooms                       */
/* -------------------------------------------------------------------------- */

/**
 * Schema for a knock request submitted outside a locked private room.
 */
export const KnockRequestSchema = z.object({
  zoneId: z.string().min(1),
  requesterId: z.string().min(1),
  requesterName: z.string().min(1).max(64),
  requestedAt: z.number().int().nonnegative(),
});

/** Inferred knock request payload type. */
export type KnockRequest = z.infer<typeof KnockRequestSchema>;

/**
 * Schema for inviting a peer into an owned private room.
 */
export const InvitePayloadSchema = z.object({
  zoneId: z.string().min(1),
  targetUserId: z.string().min(1),
});

/** Inferred private-room invite payload type. */
export type InvitePayload = z.infer<typeof InvitePayloadSchema>;

/**
 * Schema representing authoritative ACL state for an invite-only private room.
 * WHY: Sensitive lists (`invitedUserIds`, `pendingKnocks`) are filtered per
 * recipient on the server so unauthorized outsiders only see lock/count metadata.
 */
export const PrivateRoomStateSchema = z.object({
  zoneId: z.string().min(1),
  ownerId: z.string().min(1).nullable(),
  isLocked: z.boolean(),
  occupantCount: z.number().int().nonnegative(),
  occupants: z.array(z.string().min(1)),
  invitedUserIds: z.array(z.string().min(1)),
  pendingKnocks: z.array(KnockRequestSchema),
});

/** Inferred authoritative private-room ACL snapshot type. */
export type PrivateRoomState = z.infer<typeof PrivateRoomStateSchema>;

/**
 * Schema for standard acknowledgements returned by private-room socket actions.
 */
export const PrivateRoomActionAckSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  state: PrivateRoomStateSchema.optional(),
});

/** Inferred private-room action ack type. */
export type PrivateRoomActionAck = z.infer<typeof PrivateRoomActionAckSchema>;

/* -------------------------------------------------------------------------- */
/*                    F1.3 — Chat Channels, Filters & Tags                    */
/* -------------------------------------------------------------------------- */

/**
 * Supported chat channels for the upgraded tabbed `ChatHub`.
 */
export const ChatChannelSchema = z.enum(['global', 'proximity', 'private_room', 'announcements']);

/** Inferred chat channel union type. */
export type ChatChannel = z.infer<typeof ChatChannelSchema>;

/**
 * Schema for the legacy scope/channel field maintained for backwards compatibility.
 */
export const ChatScopeSchema = z.enum(['room', 'proximity', 'direct', 'global', 'private_room', 'announcements']);

/** Inferred chat scope union type. */
export type ChatScope = z.infer<typeof ChatScopeSchema>;

/** Quick-pick canonical hashtag list surfaced in the ChatHub chip bar. */
export const QUICK_CHAT_TAGS = [
  'general',
  'help',
  'design',
  'eng',
  'cafeteria',
  'meeting',
  'urgent',
] as const;

/**
 * Schema for an outbound client chat payload.
 */
export const ChatPayloadSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  senderId: z.string().min(1),
  scope: ChatScopeSchema.default('room'),
  channel: ChatChannelSchema.default('proximity'),
  body: z.string().trim().min(1).max(1000),
  recipientId: z.string().min(1).optional(),
  zoneId: z.string().min(1).nullable().optional(),
  tags: z.array(z.string().min(1).max(32)).default([]),
  mentions: z.array(z.string().min(1).max(64)).default([]),
  mentionAll: z.boolean().optional(),
  pinned: z.boolean().optional(),
  replyToId: z.string().min(1).optional(),
  replyPreview: z.string().max(120).optional(),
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

/**
 * Schema for cursor-paginated chat history responses.
 */
export const ChatHistoryPageSchema = z.object({
  channel: ChatChannelSchema,
  zoneId: z.string().min(1).nullable().optional(),
  messages: z.array(ChatMessageSchema),
  nextCursor: z.string().nullable(),
});

/** Inferred chat history page type. */
export type ChatHistoryPage = z.infer<typeof ChatHistoryPageSchema>;

/* -------------------------------------------------------------------------- */
/*                    F1.4 — Signed Deep-Link Invite Tokens                   */
/* -------------------------------------------------------------------------- */

/**
 * Request body schema for `POST /api/invites`.
 */
export const CreateInviteLinkRequestSchema = z.object({
  roomName: z.string().trim().min(1).max(64),
  zoneId: z.string().trim().min(1).max(64),
  createdBy: z.string().trim().min(1).max(64),
  expiresInSeconds: z.number().int().min(60).max(86_400).default(3600),
  maxUses: z.number().int().min(1).max(100).optional(),
});

/** Inferred create-invite request payload type. */
export type CreateInviteLinkRequest = z.infer<typeof CreateInviteLinkRequestSchema>;

/**
 * Response body schema for `POST /api/invites`.
 */
export const CreateInviteLinkResponseSchema = z.object({
  token: z.string().min(1),
  roomName: z.string().min(1),
  zoneId: z.string().min(1),
  invitePath: z.string().min(1),
  expiresAt: z.number().int().nonnegative(),
  maxUses: z.number().int().positive().nullable(),
});

/** Inferred create-invite response payload type. */
export type CreateInviteLinkResponse = z.infer<typeof CreateInviteLinkResponseSchema>;

/**
 * Response schema for `GET /api/invites/:token/validate`.
 */
export const ValidateInviteResponseSchema = z.object({
  valid: z.boolean(),
  roomName: z.string().min(1).optional(),
  zoneId: z.string().min(1).optional(),
  expiresAt: z.number().int().nonnegative().optional(),
  remainingUses: z.number().int().nonnegative().nullable().optional(),
  reason: z.string().optional(),
});

/** Inferred invite validation response payload type. */
export type ValidateInviteResponse = z.infer<typeof ValidateInviteResponseSchema>;

/* -------------------------------------------------------------------------- */
/*                     F1.5 — Video Call Room Metadata                        */
/* -------------------------------------------------------------------------- */

/**
 * Layout mode for Discord-style video call rooms.
 */
export const VideoLayoutModeSchema = z.enum(['grid', 'spotlight']);

/** Inferred video layout mode union type. */
export type VideoLayoutMode = z.infer<typeof VideoLayoutModeSchema>;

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
  seatId: z.string().min(1).nullable().optional(),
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
