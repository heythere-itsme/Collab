/**
 * @fileoverview Parser for Tiled JSON v1.10+ map exports extracting `floor`,
 * `walls`, and `private_zones` object layers into normalized world-space
 * geometry. Offsets Tiled polygon vertices by each object's `(x, y)` origin.
 * @module @collab/web/engine/physics/TiledMapParser
 * @see Step 2.2 — Tiled JSON parser, AABB wall-sliding collisions, and private zones
 */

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

/** Parsed closed polygon zone in world coordinates (unit: pixels). */
export interface PrivateZone {
  readonly id: number;
  readonly name: string;
  readonly label: string;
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
  readonly privateZones: readonly PrivateZone[];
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
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function getStringProperty(obj: TiledObject, key: string): string | undefined {
  const prop = obj.properties?.find((entry) => entry.name === key);
  return prop && typeof prop.value === 'string' && prop.value.trim().length > 0
    ? prop.value.trim()
    : undefined;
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

function getObjectLayer(map: TiledMapJson, layerName: string): readonly TiledObject[] {
  const layer = map.layers.find((entry) => entry.name === layerName && entry.type === 'objectgroup');
  if (!layer || !Array.isArray(layer.objects)) {
    return [];
  }
  return layer.objects.filter((obj) => obj.visible !== false);
}

function parseRectObject(obj: TiledObject, fallbackPrefix: string): WorldRect {
  const width = obj.width ?? 0;
  const height = obj.height ?? 0;
  if (!isFiniteNumber(obj.x) || !isFiniteNumber(obj.y) || !isFiniteNumber(width) || !isFiniteNumber(height)) {
    throw new Error(`Invalid rectangle geometry on Tiled object id=${String(obj.id)}.`);
  }
  if (width <= 0 || height <= 0) {
    throw new Error(`Tiled rectangle object id=${String(obj.id)} must have positive width and height.`);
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

function computePolygonBounds(id: number, name: string, polygon: readonly WorldPoint2D[]): WorldRect {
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

function parsePrivateZone(obj: TiledObject): PrivateZone {
  if (!isFiniteNumber(obj.x) || !isFiniteNumber(obj.y)) {
    throw new Error(`Invalid origin on Tiled private zone id=${String(obj.id)}.`);
  }

  const name = obj.name && obj.name.trim().length > 0 ? obj.name.trim() : `zone_${obj.id}`;
  const label = getStringProperty(obj, 'label') ?? name;

  let polygon: WorldPoint2D[];
  if (Array.isArray(obj.polygon) && obj.polygon.length >= 3) {
    // Tiled origin offset:
    // Tiled JSON stores polygon vertex coordinates *relative* to the parent
    // object's top-left anchor `(obj.x, obj.y)`, not the map origin `(0, 0)`.
    // Adding `(obj.x, obj.y)` translates every vertex into true world space so
    // rendering and ray-casting point-in-polygon checks align accurately.
    polygon = obj.polygon.map((vertex) => {
      if (!isFiniteNumber(vertex.x) || !isFiniteNumber(vertex.y)) {
        throw new Error(`Invalid polygon vertex on Tiled private zone "${name}".`);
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
    name,
    label,
    polygon,
    bounds: computePolygonBounds(obj.id, name, polygon),
  };
}

/**
 * Parses a Tiled JSON v1.10+ map object into normalized world-space layers.
 */
export function parseTiledMap(raw: unknown): ParsedFloorplan {
  const map = validateTiledMap(raw);
  const widthPx = map.width * map.tilewidth;
  const heightPx = map.height * map.tileheight;

  const floors = getObjectLayer(map, 'floor').map((obj) => parseRectObject(obj, 'floor'));
  const walls = getObjectLayer(map, 'walls').map((obj) => parseRectObject(obj, 'wall'));
  const privateZones = getObjectLayer(map, 'private_zones').map(parsePrivateZone);

  return {
    widthPx,
    heightPx,
    tileWidthPx: map.tilewidth,
    tileHeightPx: map.tileheight,
    floors,
    walls,
    privateZones,
    defaultSpawn: {
      x: widthPx / 2,
      y: heightPx / 2,
    },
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
