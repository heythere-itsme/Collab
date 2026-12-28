/**
 * @fileoverview Typed asset manifest declaring keys and public URLs for pixel
 * character sprites, 2.5D office props, tilemaps, and sound effects (SFX).
 * @module @collab/web/config/assets
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 * @see D2.3 — Original blocky Roblox-inspired pixel character sprites
 * @see D2.4 — Detailed room-by-room pixel office environments & props
 */

/**
 * Descriptor for a single static asset entry in the manifest.
 */
export interface AssetEntry {
  readonly path: string;
  readonly description: string;
}

/**
 * Typed sprite asset registry (all textures enforce `scaleMode = 'nearest'`).
 */
export const SPRITE_ASSETS = {
  avatarLocalIdle: {
    path: '/assets/sprites/avatar-local-idle.png',
    description: 'Blocky pixel idle sprite for the local participant avatar',
  },
  avatarRemoteIdle: {
    path: '/assets/sprites/avatar-remote-idle.png',
    description: 'Blocky pixel idle sprite for remote participant avatars',
  },
  avatarWalkCycle: {
    path: '/assets/sprites/avatar-walk-cycle.png',
    description: '4-frame directional blocky walk cycle sprite sheet',
  },
  furnitureDesk: {
    path: '/assets/sprites/furniture-desk.png',
    description: 'Extruded oblique oak desk prop sprite',
  },
  propPlant: {
    path: '/assets/sprites/prop-plant.png',
    description: 'Tall potted monstera/fern pixel prop',
  },
  propEspresso: {
    path: '/assets/sprites/prop-espresso.png',
    description: 'Retro cafe espresso machine pixel prop',
  },
  propVending: {
    path: '/assets/sprites/prop-vending.png',
    description: 'Glowing soda and snack vending machine pixel prop',
  },
  propWhiteboard: {
    path: '/assets/sprites/prop-whiteboard.png',
    description: 'Rolling whiteboard with pixel flowchart sketch',
  },
  propSofa: {
    path: '/assets/sprites/prop-sofa.png',
    description: 'Plush blocky L-sofa cushion prop',
  },
  propBookshelf: {
    path: '/assets/sprites/prop-bookshelf.png',
    description: 'Tall pixel bookshelf packed with multi-colored books',
  },
  propTripod: {
    path: '/assets/sprites/prop-tripod.png',
    description: 'Studio camera tripod and condenser mic stand prop',
  },
  propSwivelChair: {
    path: '/assets/sprites/prop-chair.png',
    description: 'Blocky rolling swivel office chair prop',
  },
} as const satisfies Record<string, AssetEntry>;

/**
 * Typed tilemap asset registry.
 */
export const TILEMAP_ASSETS = {
  officeFloor: {
    path: '/assets/maps/office-floorplan.json',
    description: 'Primary 80x56 collaborative office floorplan (Tiled JSON v1.10+)',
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
