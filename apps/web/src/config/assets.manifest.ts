/**
 * @fileoverview Typed asset manifest declaring keys and public URLs for sprites,
 * tilemaps, and sound effects (SFX) used by the web client.
 * @module @collab/web/config/assets
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 */

/**
 * Descriptor for a single static asset entry in the manifest.
 */
export interface AssetEntry {
  readonly path: string;
  readonly description: string;
}

/**
 * Typed sprite asset registry.
 */
export const SPRITE_ASSETS = {
  avatarLocalIdle: {
    path: '/assets/sprites/avatar-local-idle.png',
    description: 'Idle sprite sheet for the local participant avatar',
  },
  avatarRemoteIdle: {
    path: '/assets/sprites/avatar-remote-idle.png',
    description: 'Idle sprite sheet for remote participant avatars',
  },
  avatarWalkCycle: {
    path: '/assets/sprites/avatar-walk-cycle.png',
    description: 'Directional walk cycle sprite sheet for avatars',
  },
  furnitureDesk: {
    path: '/assets/sprites/furniture-desk.png',
    description: 'Collaborative desk prop sprite',
  },
} as const satisfies Record<string, AssetEntry>;

/**
 * Typed tilemap asset registry.
 */
export const TILEMAP_ASSETS = {
  officeFloor: {
    path: '/assets/maps/office-floorplan.json',
    description: 'Primary collaborative office floorplan (Tiled JSON v1.10+)',
  },
  meetingRoom: {
    path: '/assets/tilemaps/meeting-room.json',
    description: 'Enclosed meeting room zone tilemap',
  },
  loungeZone: {
    path: '/assets/tilemaps/lounge-zone.json',
    description: 'Casual lounge proximity zone tilemap',
  },
} as const satisfies Record<string, AssetEntry>;

/**
 * Typed sound effects (SFX) asset registry.
 */
export const SFX_ASSETS = {
  userJoin: {
    path: '/assets/sfx/user-join.ogg',
    description: 'Played when a participant enters the room',
  },
  userLeave: {
    path: '/assets/sfx/user-leave.ogg',
    description: 'Played when a participant leaves the room',
  },
  chatMessage: {
    path: '/assets/sfx/chat-message.ogg',
    description: 'Played on incoming chat message notification',
  },
  zoneEnter: {
    path: '/assets/sfx/zone-enter.ogg',
    description: 'Played when entering a highlighted collaboration zone',
  },
} as const satisfies Record<string, AssetEntry>;

/**
 * Consolidated typed asset manifest grouped by asset category.
 */
export const ASSETS_MANIFEST = {
  sprites: SPRITE_ASSETS,
  tilemaps: TILEMAP_ASSETS,
  sfx: SFX_ASSETS,
} as const;

/** Valid sprite manifest key. */
export type SpriteAssetKey = keyof typeof SPRITE_ASSETS;

/** Valid tilemap manifest key. */
export type TilemapAssetKey = keyof typeof TILEMAP_ASSETS;

/** Valid SFX manifest key. */
export type SfxAssetKey = keyof typeof SFX_ASSETS;

/** Complete asset manifest type. */
export type AssetsManifest = typeof ASSETS_MANIFEST;
