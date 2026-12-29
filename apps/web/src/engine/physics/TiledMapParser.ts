/**
 * @fileoverview Parser for Tiled JSON v1.10+ map exports extracting `floor`,
 * `walls`, `doors`, `gate_triggers` (P1.1/P1.2), `private_zones`/`zones`
 * (typed with `zoneId`, `label`, `kind`, `capacity`, `doorCollider`,
 * `gateTrigger`, and `themeKey`), `billboard_slots`, and `interactables`
 * layers into normalized world-space geometry. Offsets Tiled polygon vertices
 * by each object's `(x, y)` origin and maps legacy vault IDs via `normalizeZoneId`.
 * @module @collab/web/engine/physics/TiledMapParser
 * @see Step 2.2 — Tiled JSON parser, AABB wall-sliding collisions, and private zones
 * @see F1.1 — Expanded 80x56 multi-room map topology & zone metadata
 * @see P1.1 — Compact 2x2 private pod cluster & gate proximity trigger metadata
 */

import {
  normalizeZoneId,
  type BillboardSlot,
  type BillboardSurface,
  type DoorCollider,
  type FacingDirection,
  type GateTrigger,
  type InteractableSeat,
  type InteractableSeatKind,
  type ZoneKind,
} from '@collab/shared';

/** 2D world-space coordinate point (unit: pixels). */
export interface WorldPoint2D {
  readonly x: number;
  readonly y: number;
}

/** Axis-aligned bounding box in world space (unit: pixels). */
export interface WorldRect {
  readonly id: number;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Parsed closed polygon zone with F1.1 typed room metadata in world coordinates. */
export interface PrivateZone {
  readonly id: number;
  /** Alias matching `zoneId` for backwards compatibility with Step 2.2 callers. */
  readonly name: string;
  readonly zoneId: string;
  readonly label: string;
  readonly kind: ZoneKind;
  readonly capacity: number;
  readonly themeKey: string;
  readonly doorCollider?: DoorCollider | undefined;
  readonly gateTrigger?: GateTrigger | undefined;
  readonly polygon: readonly WorldPoint2D[];
  readonly bounds: WorldRect;
}

/** Normalized, collision- and zone-ready representation of a Tiled floorplan. */
export interface ParsedFloorplan {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly tileWidthPx: number;
  readonly tileHeightPx: number;
  readonly floors: readonly WorldRect[];
  readonly walls: readonly WorldRect[];
  readonly doors: readonly DoorCollider[];
  readonly gateTriggers?: readonly GateTrigger[] | undefined;
  readonly privateZones: readonly PrivateZone[];
  readonly interactables: readonly InteractableSeat[];
  readonly billboardSlots: readonly BillboardSlot[];
  readonly defaultSpawn: WorldPoint2D;
}

interface TiledProperty {
  readonly name: string;
  readonly type?: string;
  readonly value: unknown;
}

interface TiledVertex {
  readonly x: number;
  readonly y: number;
}

interface TiledObject {
  readonly id: number;
  readonly name?: string;
  readonly type?: string;
  readonly x: number;
  readonly y: number;
  readonly width?: number;
  readonly height?: number;
  readonly visible?: boolean;
  readonly polygon?: readonly TiledVertex[];
  readonly properties?: readonly TiledProperty[];
}

interface TiledLayer {
  readonly name: string;
  readonly type: string;
  readonly visible?: boolean;
  readonly objects?: readonly TiledObject[];
}

interface TiledMapJson {
  readonly version: string | number;
  readonly width: number;
  readonly height: number;
  readonly tilewidth: number;
  readonly tileheight: number;
  readonly layers: readonly TiledLayer[];
  readonly properties?: readonly TiledProperty[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function getProp(
  properties: readonly TiledProperty[] | undefined,
  key: string,
): unknown {
  return properties?.find((entry) => entry.name === key)?.value;
}

function getStringProperty(
  properties: readonly TiledProperty[] | undefined,
  key: string,
): string | undefined {
  const value = getProp(properties, key);
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function getPositiveIntProperty(
  properties: readonly TiledProperty[] | undefined,
  key: string,
  fallback: number,
): number {
  const value = getProp(properties, key);
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

function validateTiledMap(raw: unknown): TiledMapJson {
  if (!isRecord(raw)) {
    throw new Error('Tiled map JSON must be an object.');
  }

  const { version, width, height, tilewidth, tileheight, layers } = raw;
  if (typeof version !== 'string' && typeof version !== 'number') {
    throw new Error('Tiled map JSON is missing a valid `version` field.');
  }
  if (!isFiniteNumber(width) || width <= 0 || !isFiniteNumber(height) || height <= 0) {
    throw new Error('Tiled map JSON must declare positive finite `width` and `height`.');
  }
  if (
    !isFiniteNumber(tilewidth) ||
    tilewidth <= 0 ||
    !isFiniteNumber(tileheight) ||
    tileheight <= 0
  ) {
    throw new Error('Tiled map JSON must declare positive finite `tilewidth` and `tileheight`.');
  }
  if (!Array.isArray(layers)) {
    throw new Error('Tiled map JSON must contain a `layers` array.');
  }

  return raw as unknown as TiledMapJson;
}

function getObjectLayer(map: TiledMapJson, layerNames: readonly string[]): readonly TiledObject[] {
  const layer = map.layers.find(
    (entry) => layerNames.includes(entry.name) && entry.type === 'objectgroup',
  );
  if (!layer || !Array.isArray(layer.objects)) {
    return [];
  }
  return layer.objects.filter((obj) => obj.visible !== false);
}

function parseRectObject(obj: TiledObject, fallbackPrefix: string): WorldRect {
  const width = obj.width ?? 0;
  const height = obj.height ?? 0;
  if (
    !isFiniteNumber(obj.x) ||
    !isFiniteNumber(obj.y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height)
  ) {
    throw new Error(`Invalid rectangle geometry on Tiled object id=${String(obj.id)}.`);
  }
  if (width <= 0 || height <= 0) {
    throw new Error(
      `Tiled rectangle object id=${String(obj.id)} must have positive width and height.`,
    );
  }
  return {
    id: obj.id,
    name: obj.name && obj.name.trim().length > 0 ? obj.name.trim() : `${fallbackPrefix}_${obj.id}`,
    x: obj.x,
    y: obj.y,
    width,
    height,
  };
}

function computePolygonBounds(
  id: number,
  name: string,
  polygon: readonly WorldPoint2D[],
): WorldRect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const pt of polygon) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  return {
    id,
    name,
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function parseZoneKind(raw: string | undefined): ZoneKind {
  if (raw === 'open' || raw === 'private_invite' || raw === 'video_call') {
    return raw;
  }
  // WHY: Default legacy Step 2.2 fixtures without an explicit `kind` property
  // to `'private_invite'` so existing strict booth isolation tests stay intact.
  return 'private_invite';
}

function parsePrivateZone(
  obj: TiledObject,
  doorByName: ReadonlyMap<string, DoorCollider>,
  triggerByName: ReadonlyMap<string, GateTrigger>,
  triggerByZoneId: ReadonlyMap<string, GateTrigger>,
): PrivateZone {
  if (!isFiniteNumber(obj.x) || !isFiniteNumber(obj.y)) {
    throw new Error(`Invalid origin on Tiled private zone id=${String(obj.id)}.`);
  }

  const rawZoneId =
    getStringProperty(obj.properties, 'zoneId') ??
    (obj.name && obj.name.trim().length > 0 ? obj.name.trim() : `zone_${obj.id}`);
  const zoneId = normalizeZoneId(rawZoneId);
  const label = getStringProperty(obj.properties, 'label') ?? zoneId;
  const kind = parseZoneKind(getStringProperty(obj.properties, 'kind') ?? obj.type);
  const capacity = getPositiveIntProperty(obj.properties, 'capacity', 16);
  const themeKey = getStringProperty(obj.properties, 'themeKey') ?? 'zoneHighlight';
  const doorName = getStringProperty(obj.properties, 'doorCollider');
  const doorCollider = doorName ? doorByName.get(doorName) : undefined;
  const triggerName = getStringProperty(obj.properties, 'gateTrigger');
  const gateTrigger =
    (triggerName ? triggerByName.get(triggerName) : undefined) ?? triggerByZoneId.get(zoneId);

  let polygon: WorldPoint2D[];
  if (Array.isArray(obj.polygon) && obj.polygon.length >= 3) {
    // Tiled origin offset:
    // Tiled JSON stores polygon vertex coordinates *relative* to the parent
    // object's top-left anchor `(obj.x, obj.y)`, not the map origin `(0, 0)`.
    // Adding `(obj.x, obj.y)` translates every vertex into true world space so
    // rendering and ray-casting point-in-polygon checks align accurately.
    polygon = obj.polygon.map((vertex) => {
      if (!isFiniteNumber(vertex.x) || !isFiniteNumber(vertex.y)) {
        throw new Error(`Invalid polygon vertex on Tiled private zone "${zoneId}".`);
      }
      return {
        x: obj.x + vertex.x,
        y: obj.y + vertex.y,
      };
    });
  } else {
    const rect = parseRectObject(obj, 'zone');
    polygon = [
      { x: rect.x, y: rect.y },
      { x: rect.x + rect.width, y: rect.y },
      { x: rect.x + rect.width, y: rect.y + rect.height },
      { x: rect.x, y: rect.y + rect.height },
    ];
  }

  return {
    id: obj.id,
    name: zoneId,
    zoneId,
    label,
    kind,
    capacity,
    themeKey,
    ...(doorCollider ? { doorCollider } : {}),
    ...(gateTrigger ? { gateTrigger } : {}),
    polygon,
    bounds: computePolygonBounds(obj.id, zoneId, polygon),
  };
}

function parseGateTrigger(obj: TiledObject): GateTrigger | null {
  const rect = parseRectObject(obj, 'trigger');
  const rawZoneId = getStringProperty(obj.properties, 'zoneId') ?? rect.name;
  const zoneId = normalizeZoneId(rawZoneId);
  return {
    id: rect.id,
    name: rect.name,
    zoneId,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  };
}

function parseInteractableSeat(obj: TiledObject): InteractableSeat | null {
  if (!isFiniteNumber(obj.x) || !isFiniteNumber(obj.y)) {
    return null;
  }
  const id =
    getStringProperty(obj.properties, 'seatId') ??
    (obj.name && obj.name.trim().length > 0 ? obj.name.trim() : `seat_${obj.id}`);
  const label = getStringProperty(obj.properties, 'label') ?? id;
  const rawKind = getStringProperty(obj.properties, 'kind');
  const kind: InteractableSeatKind =
    rawKind === 'chair' || rawKind === 'sofa' || rawKind === 'bench' ? rawKind : 'chair';
  const rawFacing = getStringProperty(obj.properties, 'facing');
  const facing: FacingDirection =
    rawFacing === 'up' || rawFacing === 'down' || rawFacing === 'left' || rawFacing === 'right'
      ? rawFacing
      : 'down';

  return {
    id,
    label,
    kind,
    x: obj.x,
    y: obj.y,
    facing,
  };
}

function parseBillboardSlot(obj: TiledObject): BillboardSlot | null {
  if (!isFiniteNumber(obj.x) || !isFiniteNumber(obj.y)) return null;
  const slotId =
    getStringProperty(obj.properties, 'slotId') ??
    (obj.name && obj.name.trim().length > 0 ? obj.name.trim() : `slot_${obj.id}`);
  const label = getStringProperty(obj.properties, 'label') ?? slotId;
  const rawSurface = getStringProperty(obj.properties, 'surface') ?? obj.type;
  const surface: BillboardSurface =
    rawSurface === 'easel' || rawSurface === 'digital_screen' ? rawSurface : 'wall';
  const rawOrientation = getStringProperty(obj.properties, 'orientation');
  const orientation: BillboardSlot['orientation'] =
    rawOrientation === 'north' || rawOrientation === 'east' || rawOrientation === 'west'
      ? rawOrientation
      : 'south';
  return {
    slotId,
    label,
    worldX: obj.x,
    worldY: obj.y,
    width: isFiniteNumber(obj.width) && obj.width > 0 ? obj.width : 84,
    height: isFiniteNumber(obj.height) && obj.height > 0 ? obj.height : 48,
    surface,
    maxPosters: getPositiveIntProperty(obj.properties, 'maxPosters', 4),
    orientation,
  };
}

/**
 * Parses a Tiled JSON v1.10+ map object into normalized world-space layers.
 */
export function parseTiledMap(raw: unknown): ParsedFloorplan {
  const map = validateTiledMap(raw);
  const widthPx = map.width * map.tilewidth;
  const heightPx = map.height * map.tileheight;

  const floors = getObjectLayer(map, ['floor']).map((obj) => parseRectObject(obj, 'floor'));
  const walls = getObjectLayer(map, ['walls']).map((obj) => parseRectObject(obj, 'wall'));
  const doors: DoorCollider[] = getObjectLayer(map, ['doors']).map((obj) =>
    parseRectObject(obj, 'door'),
  );
  const doorByName = new Map<string, DoorCollider>();
  for (const door of doors) {
    doorByName.set(door.name, door);
  }

  const gateTriggers: GateTrigger[] = getObjectLayer(map, ['gate_triggers', 'gateTrigger'])
    .map(parseGateTrigger)
    .filter((trigger): trigger is GateTrigger => trigger !== null);
  const triggerByName = new Map<string, GateTrigger>();
  const triggerByZoneId = new Map<string, GateTrigger>();
  for (const trigger of gateTriggers) {
    triggerByName.set(trigger.name, trigger);
    triggerByZoneId.set(trigger.zoneId, trigger);
  }

  const privateZones = getObjectLayer(map, ['private_zones', 'zones']).map((obj) =>
    parsePrivateZone(obj, doorByName, triggerByName, triggerByZoneId),
  );
  const interactables = getObjectLayer(map, ['interactables'])
    .map(parseInteractableSeat)
    .filter((seat): seat is InteractableSeat => seat !== null);
  const billboardSlots = getObjectLayer(map, ['billboard_slots'])
    .map(parseBillboardSlot)
    .filter((slot): slot is BillboardSlot => slot !== null);

  const rawSpawnX = getProp(map.properties, 'spawnX');
  const rawSpawnY = getProp(map.properties, 'spawnY');
  const defaultSpawn: WorldPoint2D = {
    x: isFiniteNumber(rawSpawnX) ? rawSpawnX : widthPx / 2,
    y: isFiniteNumber(rawSpawnY) ? rawSpawnY : heightPx / 2,
  };

  return {
    widthPx,
    heightPx,
    tileWidthPx: map.tilewidth,
    tileHeightPx: map.tileheight,
    floors,
    walls,
    doors,
    gateTriggers,
    privateZones,
    interactables,
    billboardSlots,
    defaultSpawn,
  };
}

/**
 * Fetches and parses a Tiled JSON v1.10+ floorplan from a public URL.
 */
export async function loadTiledMap(url: string): Promise<ParsedFloorplan> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load Tiled map "${url}" (HTTP ${response.status}).`);
  }
  const json: unknown = await response.json();
  return parseTiledMap(json);
}
