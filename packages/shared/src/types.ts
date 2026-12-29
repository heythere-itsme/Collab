/**
 * @fileoverview Shared Zod schemas and inferred TypeScript types for coordinates,
 * room events, multi-room zone metadata (F1.1, P1.1), passcode-gated private
 * pods & ACLs (F1.2, P1.2), anti-peek redacted pod summaries (P1.3),
 * global/tagged chat channels (F1.3), signed deep-link invites (F1.4), and
 * video-call room states (F1.5).
 * @module @collab/shared/types
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 * @see F1.1–F1.5 — Milestone v1.2 features expansion
 * @see P1.1–P1.3 — Milestone v1.5 compact passcode-gated private pods & fog
 * @see P1.5 — Avatar profile card, hierarchy rank, active duration & activity status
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
 * Canonical mapping migrating legacy oversized vault IDs (v1.2–v1.4) to the
 * compact 2x2 private pod IDs introduced in Milestone v1.5 (P1.1).
 */
export const LEGACY_ZONE_ID_MAP: Readonly<Record<string, string>> = {
  'private-vault-a': 'private-pod-1',
  'private-vault-b': 'private-pod-2',
} as const;

/**
 * Normalizes a zone ID, mapping deprecated vault IDs to their compact pod IDs.
 */
export function normalizeZoneId(zoneId: string): string {
  return LEGACY_ZONE_ID_MAP[zoneId] ?? zoneId;
}

/**
 * Schema for a rectangular proximity trigger sensor placed outside a pod gate (P1.1/P1.2).
 */
export const GateTriggerSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string().min(1),
  zoneId: z.string().min(1),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive(),
  height: z.number().positive(),
});

/** Inferred gate proximity trigger sensor rectangle type. */
export type GateTrigger = z.infer<typeof GateTriggerSchema>;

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
  gateTrigger: GateTriggerSchema.optional(),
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
/*              F1.2 / P1.2 / P1.3 — Passcode-Gated Private Pods              */
/* -------------------------------------------------------------------------- */

/**
 * Access mode for a compact private pod (P1.2).
 */
export const PodAccessModeSchema = z.enum(['open', 'code_locked', 'invite_only']);

/** Inferred private pod access mode union type. */
export type PodAccessMode = z.infer<typeof PodAccessModeSchema>;

/**
 * Regex validating 4–8 character alphanumeric passcodes (which also covers
 * 4–6 digit PINs). Applied after `.trim()`.
 */
export const POD_PASSCODE_REGEX = /^[A-Za-z0-9]{4,8}$/;

/**
 * Zod schema validating a normalized pod passcode or PIN (P1.2).
 */
export const PodPasscodeSchema = z
  .string()
  .trim()
  .regex(POD_PASSCODE_REGEX, 'Passcode must be 4–8 letters or digits (or a 4–6 digit PIN).');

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
 * Schema for setting or rotating a private pod passcode (P1.2).
 */
export const SetPodPasscodePayloadSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
  passcode: PodPasscodeSchema,
  keepOccupants: z.boolean().default(true),
});

/** Inferred set-passcode request payload type. */
export type SetPodPasscodePayload = z.infer<typeof SetPodPasscodePayloadSchema>;

/**
 * Schema for verifying a passcode at a locked pod gate (P1.2).
 */
export const VerifyPodPasscodePayloadSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
  passcode: PodPasscodeSchema,
});

/** Inferred verify-passcode request payload type. */
export type VerifyPodPasscodePayload = z.infer<typeof VerifyPodPasscodePayloadSchema>;

/**
 * Schema for owner-controlled pod privacy & access settings (P1.2 / P1.3).
 */
export const UpdatePodSettingsPayloadSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
  showNamesToOutsiders: z.boolean().optional(),
  allowBypassForOwnerOrInvite: z.boolean().optional(),
  allowKnocks: z.boolean().optional(),
  allowWalkIns: z.boolean().optional(),
});

/** Inferred update-pod-settings payload type. */
export type UpdatePodSettingsPayload = z.infer<typeof UpdatePodSettingsPayloadSchema>;

/**
 * Minimal redacted pod summary sent to outsiders when `showNamesToOutsiders`
 * is `false` (P1.3 anti-peek invariant).
 */
export const RedactedPodSummarySchema = z.object({
  zoneId: z.string().min(1),
  occupantCount: z.number().int().nonnegative(),
  isLocked: z.boolean(),
  accessMode: PodAccessModeSchema,
  hasPasscode: z.boolean(),
});

/** Inferred redacted pod summary type. */
export type RedactedPodSummary = z.infer<typeof RedactedPodSummarySchema>;

/**
 * Schema representing authoritative ACL & passcode-lock state for a private pod.
 * WHY (P1.2 / P1.3): Server-only `passcodeHash` and `passcodeSalt` are NEVER
 * included here or serialized to any client. Sensitive lists (`occupants`,
 * `invitedUserIds`, `pendingKnocks`) are redacted per recipient on the server
 * so unauthorized outsiders only receive lock/count metadata.
 */
export const PrivateRoomStateSchema = z.object({
  zoneId: z.string().min(1),
  ownerId: z.string().min(1).nullable(),
  isLocked: z.boolean(),
  accessMode: PodAccessModeSchema.default('open'),
  hasPasscode: z.boolean().default(false),
  lockGeneration: z.number().int().nonnegative().default(0),
  showNamesToOutsiders: z.boolean().default(false),
  allowBypassForOwnerOrInvite: z.boolean().default(false),
  allowKnocks: z.boolean().default(true),
  allowWalkIns: z.boolean().default(false),
  occupantCount: z.number().int().nonnegative(),
  occupants: z.array(z.string().min(1)),
  occupantNames: z.array(z.string().min(1).max(64)).optional(),
  invitedUserIds: z.array(z.string().min(1)),
  pendingKnocks: z.array(KnockRequestSchema),
  hasPendingKnocks: z.boolean().optional(),
  hasActiveGrant: z.boolean().optional(),
  canEnter: z.boolean().optional(),
});

/** Inferred authoritative private-room ACL snapshot type. */
export type PrivateRoomState = z.infer<typeof PrivateRoomStateSchema>;

/** Machine-readable error code for private pod actions & passcode verification. */
export const PrivateRoomErrorCodeSchema = z.enum([
  'INVALID_CODE',
  'RATE_LIMITED',
  'UNAUTHORIZED',
  'NOT_INSIDE',
  'UNKNOWN_ZONE',
  'CONFLICT',
  'INVALID_PAYLOAD',
]);

/** Inferred private-room error code union type. */
export type PrivateRoomErrorCode = z.infer<typeof PrivateRoomErrorCodeSchema>;

/**
 * Schema for standard acknowledgements returned by private-room socket actions.
 */
export const PrivateRoomActionAckSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  code: PrivateRoomErrorCodeSchema.optional(),
  remainingAttempts: z.number().int().nonnegative().optional(),
  retryAfterSec: z.number().int().nonnegative().optional(),
  lockGeneration: z.number().int().nonnegative().optional(),
  generatedPasscode: z.string().optional(),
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
  deletedByMod: z.boolean().optional(),
  privateRoomId: z.string().min(1).nullable().optional(),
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
 * Schema representing a participant's live activity status displayed on their
 * avatar profile card (P1.5).
 */
export const ActivityStatusSchema = z.enum(['working', 'idle', 'afk', 'dnd']);

/** Inferred participant activity status union type. */
export type ActivityStatus = z.infer<typeof ActivityStatusSchema>;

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
  activityStatus: ActivityStatusSchema.optional(),
  lastActiveAt: z.number().int().nonnegative().optional(),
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

/* -------------------------------------------------------------------------- */
/*                 R1.1 — Creator-Only RBAC, Roles & Audit Log                */
/* -------------------------------------------------------------------------- */

/**
 * Complete union of delegated room abilities enforced authoritatively server-side.
 */
export const PermissionSchema = z.enum([
  'create_private_room',
  'manage_posters',
  'kick_member',
  'server_mute_member',
  'moderate_chat',
  'manage_announcements',
  'host_stage_events',
  'manage_invites',
  'remove_any_poster',
  'view_reports_and_modlog',
  'broadcast_megaphone',
  'ban_member',
]);

/** Inferred permission union type. */
export type Permission = z.infer<typeof PermissionSchema>;

/** Ordered list of every supported permission for UI checkboxes & validation. */
export const ALL_PERMISSIONS: readonly Permission[] = PermissionSchema.options;

/** Schema for a customizable room role backed by `colors.config.ts` badge tokens. */
export const RoleDefinitionSchema = z.object({
  roleId: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(32),
  badgeColorToken: z.string().trim().min(1).max(32),
  permissions: z.array(PermissionSchema),
  priority: z.number().int().min(0).max(1000),
  isSystem: z.boolean().optional(),
});

/** Inferred role definition type. */
export type RoleDefinition = z.infer<typeof RoleDefinitionSchema>;

/** Per-member role assignments, custom tags, status tag, and Creator-managed overrides. */
export const MemberAccessStateSchema = z.object({
  userId: z.string().min(1),
  roleIds: z.array(z.string().min(1)),
  allowOverrides: z.array(PermissionSchema),
  denyOverrides: z.array(PermissionSchema),
  effectivePermissions: z.array(PermissionSchema),
  highestPriority: z.number().int().min(0),
  isCreator: z.boolean(),
  customTags: z.array(z.string().trim().min(1).max(20)).max(4).optional(),
  statusTag: z.string().trim().min(1).max(20).nullable().optional(),
});

/** Inferred member access state type. */
export type MemberAccessState = z.infer<typeof MemberAccessStateSchema>;

/** Append-only audit trail entry recording privileged room actions. */
export const AuditLogEntrySchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  actorId: z.string().min(1),
  actorName: z.string().min(1),
  action: z.string().min(1),
  targetId: z.string().optional(),
  details: z.string().max(400).optional(),
  timestamp: z.number().int().nonnegative(),
});

/** Inferred audit trail entry type. */
export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

/** Snapshot of room Creator, role definitions, member access, and server mute flags. */
export const RoomAccessSnapshotSchema = z.object({
  roomId: z.string().min(1),
  creatorId: z.string().min(1).nullable(),
  roles: z.array(RoleDefinitionSchema),
  members: z.record(z.string(), MemberAccessStateSchema),
  serverMuted: z.record(
    z.string(),
    z.object({
      mutedBy: z.string(),
      mutedAt: z.number().int().nonnegative(),
      expiresAt: z.number().int().nonnegative().nullable(),
      reason: z.string().max(200).optional(),
    }),
  ),
  bans: z
    .array(
      z.object({
        userId: z.string(),
        bannedBy: z.string(),
        reason: z.string().max(200).optional(),
        bannedAt: z.number().int().nonnegative(),
        expiresAt: z.number().int().nonnegative().nullable(),
      }),
    )
    .optional(),
  chatSlowModeSeconds: z.number().int().min(0).max(120).optional(),
  megaphoneActiveUserId: z.string().nullable().optional(),
});

/** Inferred room access snapshot type. */
export type RoomAccessSnapshot = z.infer<typeof RoomAccessSnapshotSchema>;

/* -------------------------------------------------------------------------- */
/*              R1.2 — Dynamic Isolated Private Chat & Audio Rooms            */
/* -------------------------------------------------------------------------- */

export const DynamicPrivateRoomModeSchema = z.enum(['audio_chat', 'chat_only']);
export type DynamicPrivateRoomMode = z.infer<typeof DynamicPrivateRoomModeSchema>;

export const DynamicPrivateRoomSchema = z.object({
  privateRoomId: z.string().min(1).max(64),
  roomId: z.string().min(1),
  title: z.string().trim().min(1).max(64),
  hostId: z.string().min(1),
  mode: DynamicPrivateRoomModeSchema,
  inviteOnly: z.boolean(),
  hasPasscode: z.boolean(),
  capacity: z.number().int().min(2).max(50),
  memberIds: z.array(z.string()),
  invitedUserIds: z.array(z.string()),
  pendingKnocks: z.array(KnockRequestSchema),
  occupantCount: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
});

export type DynamicPrivateRoom = z.infer<typeof DynamicPrivateRoomSchema>;

/* -------------------------------------------------------------------------- */
/*          R1.3 — Designated Wall Posters & Information Billboards           */
/* -------------------------------------------------------------------------- */

export const BillboardSurfaceSchema = z.enum(['wall', 'easel', 'digital_screen']);
export type BillboardSurface = z.infer<typeof BillboardSurfaceSchema>;

export const BillboardSlotSchema = z.object({
  slotId: z.string().min(1).max(64),
  label: z.string().min(1).max(64),
  worldX: z.number().finite(),
  worldY: z.number().finite(),
  width: z.number().positive(),
  height: z.number().positive(),
  surface: BillboardSurfaceSchema,
  maxPosters: z.number().int().min(1).max(10).default(4),
  orientation: z.enum(['south', 'east', 'west', 'north']).default('south'),
});

export type BillboardSlot = z.infer<typeof BillboardSlotSchema>;

export const PosterCategorySchema = z.enum(['info', 'event', 'rules', 'menu', 'urgent']);
export type PosterCategory = z.infer<typeof PosterCategorySchema>;

export const PosterItemSchema = z.object({
  posterId: z.string().min(1),
  roomId: z.string().min(1),
  slotId: z.string().min(1).max(64),
  authorId: z.string().min(1),
  authorName: z.string().min(1).max(64),
  title: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(1500),
  category: PosterCategorySchema,
  accentColorToken: z.string().min(1).max(32),
  imageUrl: z.string().max(300).optional(),
  isPinned: z.boolean().default(false),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative().nullable().default(null),
});

export type PosterItem = z.infer<typeof PosterItemSchema>;

/* -------------------------------------------------------------------------- */
/*            R1.4 — Video Stage Moderation & Raise-Hand Controls             */
/* -------------------------------------------------------------------------- */

export const StageModStateSchema = z.object({
  zoneId: z.string().min(1),
  spotlightPeerId: z.string().nullable(),
  isEntryLocked: z.boolean(),
  audienceMicLocked: z.boolean(),
  raisedHands: z.array(
    z.object({
      userId: z.string().min(1),
      displayName: z.string().min(1),
      requestedAt: z.number().int().nonnegative(),
    }),
  ),
  approvedSpeakers: z.array(z.string().min(1)),
});

export type StageModState = z.infer<typeof StageModStateSchema>;

/* -------------------------------------------------------------------------- */
/*                 R1.6 — Universal Reporting & Moderation Queue              */
/* -------------------------------------------------------------------------- */

export const ReportTargetTypeSchema = z.enum(['user', 'chat_message', 'poster']);
export type ReportTargetType = z.infer<typeof ReportTargetTypeSchema>;

export const ReportCategorySchema = z.enum([
  'harassment',
  'spam',
  'inappropriate_content',
  'audio_disruption',
  'impersonation',
  'other',
]);
export type ReportCategory = z.infer<typeof ReportCategorySchema>;

export const ReportStatusSchema = z.enum(['open', 'reviewing', 'resolved', 'dismissed']);
export type ReportStatus = z.infer<typeof ReportStatusSchema>;

export const ReportEntrySchema = z.object({
  reportId: z.string().min(1),
  roomId: z.string().min(1),
  reporterId: z.string().min(1),
  reporterName: z.string().min(1),
  targetType: ReportTargetTypeSchema,
  targetId: z.string().min(1),
  targetOwnerId: z.string().optional(),
  category: ReportCategorySchema,
  description: z.string().max(500).optional(),
  zoneId: z.string().nullable(),
  evidenceSnapshot: z.object({
    title: z.string().optional(),
    body: z.string().optional(),
    authorName: z.string().optional(),
    channel: ChatChannelSchema.optional(),
    imageUrl: z.string().optional(),
    capturedAt: z.number().int().nonnegative(),
  }),
  status: ReportStatusSchema,
  modNote: z.string().max(400).optional(),
  resolvedBy: z.string().optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export type ReportEntry = z.infer<typeof ReportEntrySchema>;

/* -------------------------------------------------------------------------- */
/*           DB1.2 / DB1.5 — Supabase Profiles, Preferences & Avatars         */
/* -------------------------------------------------------------------------- */

/** Maximum allowed size for uploaded profile avatar photos (2 MiB). */
export const MAX_AVATAR_PHOTO_BYTES = 2 * 1024 * 1024;

/** Allowed raster MIME types for avatar uploads (SVG explicitly prohibited). */
export const ALLOWED_AVATAR_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
] as const;

export const AllowedAvatarMimeSchema = z.enum(ALLOWED_AVATAR_MIME_TYPES);
export type AllowedAvatarMime = z.infer<typeof AllowedAvatarMimeSchema>;

/** Six-digit hex color string used for palette-swapped blocky avatar parts. */
export const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Expected a #RRGGBB hex color');

/** Hair style variants supported by `BlockyAvatarFactory`. */
export const AvatarHairStyleSchema = z.enum(['short', 'parted', 'curly', 'bun', 'spiky']);
export type AvatarHairStyle = z.infer<typeof AvatarHairStyleSchema>;

/** Head/face accessory variants supported by `BlockyAvatarFactory`. */
export const AvatarAccessorySchema = z.enum(['none', 'cap', 'headphones', 'glasses', 'beanie']);
export type AvatarAccessory = z.infer<typeof AvatarAccessorySchema>;

/**
 * Validated blocky pixel avatar appearance stored in `public.profiles.avatar_appearance`.
 * Uses `.strict()` so unexpected keys cannot pollute the persisted JSONB column.
 */
export const AvatarAppearanceSchema = z
  .object({
    skinTone: HexColorSchema,
    shirtColor: HexColorSchema,
    pantsColor: HexColorSchema,
    hairColor: HexColorSchema,
    hairStyle: AvatarHairStyleSchema,
    accessory: AvatarAccessorySchema,
  })
  .strict();

export type AvatarAppearanceConfig = z.infer<typeof AvatarAppearanceSchema>;

/** Regex enforcing lowercase alphanumeric/underscore usernames (3–24 chars). */
export const USERNAME_REGEX = /^[a-z0-9_]{3,24}$/;

/** Normalized username schema matching `public.profiles.username` DB constraint. */
export const UsernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(USERNAME_REGEX, 'Username must be 3–24 lowercase letters, digits, or underscores.');

/** Public presence status stored in `public.profiles.status`. */
export const ProfileStatusSchema = z.enum(['available', 'focus', 'in_call', 'brb', 'away']);
export type ProfileStatus = z.infer<typeof ProfileStatusSchema>;

/**
 * Validates that a string is a recognized IANA timezone identifier
 * (e.g. `UTC`, `America/New_York`, `Asia/Kolkata`) using `Intl.DateTimeFormat`.
 */
export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const IanaTimezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidIanaTimezone, 'Must be a valid IANA timezone (e.g. UTC, America/New_York).');

const STORAGE_AVATAR_PATH_REGEX = /^[0-9a-f-]{36}\/avatar\.(png|jpg|jpeg|webp)$/i;
const HTTPS_URL_REGEX = /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:\/([^?#\s]*))?(?:[?#][^\s]*)?$/i;

/**
 * Validates profile avatar photo URLs, permitting only `https://` URLs without
 * `.svg` extensions or canonical Supabase Storage `{user_id}/avatar.<ext>` paths.
 * WHY (DB1.3): Prevents `javascript:`, `data:`, and stored-XSS SVG payloads.
 */
export const AvatarPhotoUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((val) => {
    if (STORAGE_AVATAR_PATH_REGEX.test(val)) return true;
    const match = HTTPS_URL_REGEX.exec(val);
    if (!match) return false;
    const pathname = (match[1] ?? '').toLowerCase();
    if (pathname.endsWith('.svg') || pathname.endsWith('.svgz')) return false;
    return true;
  }, 'Avatar photo must be an HTTPS raster image URL or valid storage path (no SVG).');

/** Public user profile aligned with `public.profiles`. */
export const UserProfileSchema = z.object({
  id: z.string().uuid(),
  username: UsernameSchema,
  display_name: z.string().trim().min(1).max(40),
  status: ProfileStatusSchema,
  status_note: z.string().max(80),
  avatar_appearance: AvatarAppearanceSchema,
  avatar_photo_url: AvatarPhotoUrlSchema.nullable(),
  timezone: IanaTimezoneSchema,
  home_room_slug: z.string().trim().min(1).max(64).nullable(),
  home_desk_id: z.string().trim().min(1).max(64).nullable(),
  last_zone_id: z.string().trim().min(1).max(64).nullable(),
  last_x: z.number().int().min(0).max(10000).nullable(),
  last_y: z.number().int().min(0).max(10000).nullable(),
  is_guest: z.boolean(),
  last_seen_at: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type UserProfile = z.infer<typeof UserProfileSchema>;

/** Partial client-editable profile patch schema (excludes server-owned columns). */
export const UpdateUserProfileSchema = z
  .object({
    username: UsernameSchema.optional(),
    display_name: z.string().trim().min(1).max(40).optional(),
    status: ProfileStatusSchema.optional(),
    status_note: z.string().trim().max(80).optional(),
    avatar_appearance: AvatarAppearanceSchema.optional(),
    avatar_photo_url: AvatarPhotoUrlSchema.nullable().optional(),
    timezone: IanaTimezoneSchema.optional(),
    home_room_slug: z.string().trim().min(1).max(64).nullable().optional(),
    home_desk_id: z.string().trim().min(1).max(64).nullable().optional(),
  })
  .strict();

export type UpdateUserProfile = z.infer<typeof UpdateUserProfileSchema>;

/** Per-user preferences aligned with `public.user_preferences`. */
export const UserPreferencesSchema = z.object({
  user_id: z.string().uuid(),
  audio_input_device_id: z.string().max(256).nullable(),
  audio_output_device_id: z.string().max(256).nullable(),
  noise_suppression: z.boolean(),
  push_to_talk_enabled: z.boolean(),
  push_to_talk_key: z.string().trim().min(1).max(32),
  master_volume: z.number().min(0).max(1),
  eco_mode_enabled: z.boolean(),
  chime_enabled: z.boolean(),
  reduced_motion: z.boolean(),
  show_timezone_on_hover: z.boolean(),
  updated_at: z.string(),
});

export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

/** Partial client-editable preferences patch schema. */
export const UpdateUserPreferencesSchema = z
  .object({
    audio_input_device_id: z.string().max(256).nullable().optional(),
    audio_output_device_id: z.string().max(256).nullable().optional(),
    noise_suppression: z.boolean().optional(),
    push_to_talk_enabled: z.boolean().optional(),
    push_to_talk_key: z.string().trim().min(1).max(32).optional(),
    master_volume: z.number().min(0).max(1).optional(),
    eco_mode_enabled: z.boolean().optional(),
    chime_enabled: z.boolean().optional(),
    reduced_motion: z.boolean().optional(),
    show_timezone_on_hover: z.boolean().optional(),
  })
  .strict();

export type UpdateUserPreferences = z.infer<typeof UpdateUserPreferencesSchema>;

/** Serialized block entry returned to the initiating blocker (`public.user_blocks`). */
export const UserBlockEntrySchema = z.object({
  blocked_id: z.string().uuid(),
  reason: z.string().max(200),
  created_at: z.string(),
  display_name: z.string().optional(),
  username: z.string().optional(),
});

export type UserBlockEntry = z.infer<typeof UserBlockEntrySchema>;
