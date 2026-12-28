/**
 * @fileoverview Public entrypoint for `@collab/shared` re-exporting all schemas
 * and inferred TypeScript types with zero circular dependencies.
 * @module @collab/shared
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 */

export {
  CoordinatesSchema,
  VelocitySchema,
  FacingDirectionSchema,
  ParticipantTransformSchema,
  ChatScopeSchema,
  ChatPayloadSchema,
  ChatMessageSchema,
  RoomMemberSchema,
  RoomJoinEventSchema,
  RoomLeaveEventSchema,
  RoomMoveEventSchema,
  RoomChatEventSchema,
  RoomSnapshotEventSchema,
  RoomEventSchema,
} from './types.js';

export type {
  Coordinates,
  Velocity,
  FacingDirection,
  ParticipantTransform,
  ChatScope,
  ChatPayload,
  ChatMessage,
  RoomMember,
  RoomJoinEvent,
  RoomLeaveEvent,
  RoomMoveEvent,
  RoomChatEvent,
  RoomSnapshotEvent,
  RoomEvent,
} from './types.js';
