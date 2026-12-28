/**
 * @fileoverview Entrypoint stub for the `@collab/server` workspace verifying
 * shared Zod schema imports and strict TypeScript compilation.
 * @module @collab/server
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 */

import { RoomEventSchema, type RoomEvent } from '@collab/shared';

/** Default HTTP/WebSocket listen port for local development (unit: TCP port number). */
export const DEFAULT_SERVER_PORT = 3001;

/**
 * Validates an incoming raw payload against the shared `RoomEventSchema`.
 */
export function parseRoomEvent(payload: unknown): RoomEvent {
  return RoomEventSchema.parse(payload);
}
