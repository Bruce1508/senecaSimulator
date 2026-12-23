/**
 * The world manifest, schema 1 (docs/ASSET_CONTRACTS.md). contracts/manifest.schema.json is the full contract;
 * this type covers only the fields the runtime reads, and isManifest checks each of them.
 */

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];

export interface Frame {
  readonly crs: "EPSG:2952";
  readonly vertical: "CGVD2013";
  readonly origin: readonly [317000, 4850700, 160];
  readonly axes: "x=E,y=up,z=-N";
}

export interface Agent {
  readonly radius_m: number;
  readonly height_m: number;
  readonly eye_height_m: number;
  readonly step_height_m: number;
  readonly max_slope_deg: number;
}

export interface Asset {
  readonly id: string;
  readonly role: "render" | "collision" | "instances";
  readonly uri: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly sources: readonly string[];
  readonly estimated: boolean;
  /**
   * Schema 1.3, of an `instances` asset: the float32 values of a record, INSTANCE_FIELDS first, and the names its
   * `kind` field indexes. Without `fields` a record is INSTANCE_FIELDS.
   */
  readonly fields?: readonly string[];
  readonly kinds?: readonly string[];
}

/** The values every plant record starts with. */
export const INSTANCE_FIELDS = ["x", "y", "z", "height", "radius"] as const;

/** A fence line in plan view, world (x, z). */
export interface Fence {
  readonly id: string;
  readonly polyline: readonly Vec2[];
  readonly height_m: number;
  readonly label: string;
}

/** A gameplay point: an OSM node, placed in the world frame. */
export interface Point {
  readonly osm_node: string;
  readonly position: Vec3;
}

/** A passage carved through a building: its centreline inside the footprint, world (x, z), and its corridor width. */
export interface Passage {
  readonly osm_way: string;
  readonly building: string;
  readonly centreline: readonly Vec2[];
  readonly width_m: number;
}

/** agent.json's route acceptance and navscene's capsule tolerance (CLEARANCE_TOL_M). */
export interface Acceptance {
  readonly start_error_m: number;
  readonly endpoint_error_m: number;
  readonly construction_m: number;
  readonly building_m: number;
  readonly clearance_tol_m: number;
}

/**
 * Schema 1.1: the spawn and goal navcheck routed between, the carved passages and the route acceptance. Schema 1.2
 * adds the objective's arrival radius: the player arrives when its feet come within arrival_m of the goal.
 */
export interface Gameplay {
  readonly spawn: Point;
  readonly goal: Point;
  readonly passages: readonly Passage[];
  readonly acceptance: Acceptance;
  readonly arrival_m?: number;
}

/** A data source the world was baked from, with its licence, URL and pinned sha256 (pipeline/sources.json). */
export interface Source {
  readonly id: string;
  readonly licence: string;
  readonly url?: string;
  readonly sha256: string;
}

export interface Manifest {
  readonly schema: string;
  readonly world_version: string;
  readonly frame: Frame;
  readonly agent: Agent;
  readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
  readonly assets: readonly Asset[];
  readonly fences: readonly Fence[];
  readonly sources: readonly Source[];
  readonly gameplay?: Gameplay;
}

export const SCHEMA_MAJOR = 1;

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const WORLD_VERSION = /^[0-9a-f]{16}$/;
const ID = /^[a-z][a-z0-9_]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const URI = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const OSM_ID = /^[1-9]\d*$/;
const BUILDING = /^bld:\d+$/;
const ROLES: readonly unknown[] = ["render", "collision", "instances"];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPositive = (v: unknown): v is number => isNumber(v) && v > 0;
const isNonNegative = (v: unknown): v is number => isNumber(v) && v >= 0;
const isVec2 = (v: unknown): v is Vec2 => Array.isArray(v) && v.length === 2 && v.every(isNumber);
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(isNumber);
const isLine = (v: unknown): v is readonly Vec2[] =>
  Array.isArray(v) && v.length >= 2 && v.every(isVec2);
const matches = (v: unknown, pattern: RegExp): v is string =>
  typeof v === "string" && pattern.test(v);

function isFrame(v: unknown): v is Frame {
  return (
    isRecord(v) &&
    v.crs === "EPSG:2952" &&
    v.vertical === "CGVD2013" &&
    v.axes === "x=E,y=up,z=-N" &&
    isVec3(v.origin) &&
    v.origin[0] === 317000 &&
    v.origin[1] === 4850700 &&
    v.origin[2] === 160
  );
}

function isAgent(v: unknown): v is Agent {
  return (
    isRecord(v) &&
    isPositive(v.radius_m) &&
    isPositive(v.height_m) &&
    isPositive(v.eye_height_m) &&
    isPositive(v.step_height_m) &&
    isPositive(v.max_slope_deg) &&
    v.max_slope_deg < 90
  );
}

const isNames = (v: unknown): v is readonly string[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((s) => matches(s, ID)) &&
  new Set(v).size === v.length;

/** `fields` and `kinds` belong to `instances` assets, and a `kind` field needs the `kinds` it indexes. */
function hasRecordLayout({ role, fields, kinds }: Record<string, unknown>): boolean {
  if (fields === undefined) return kinds === undefined;
  return (
    role === "instances" &&
    isNames(fields) &&
    INSTANCE_FIELDS.every((name, i) => fields[i] === name) &&
    (fields.includes("kind") ? isNames(kinds) : kinds === undefined)
  );
}

function isAsset(v: unknown): v is Asset {
  return (
    isRecord(v) &&
    matches(v.id, ID) &&
    ROLES.includes(v.role) &&
    matches(v.uri, URI) &&
    Number.isInteger(v.bytes) &&
    isPositive(v.bytes) &&
    matches(v.sha256, SHA256) &&
    Array.isArray(v.sources) &&
    v.sources.length > 0 &&
    v.sources.every((s) => matches(s, ID)) &&
    typeof v.estimated === "boolean" &&
    hasRecordLayout(v)
  );
}

function isFence(v: unknown): v is Fence {
  return (
    isRecord(v) &&
    matches(v.id, ID) &&
    isLine(v.polyline) &&
    isPositive(v.height_m) &&
    typeof v.label === "string" &&
    v.label.length > 0
  );
}

const isPoint = (v: unknown): v is Point =>
  isRecord(v) && matches(v.osm_node, OSM_ID) && isVec3(v.position);

const isPassage = (v: unknown): v is Passage =>
  isRecord(v) &&
  matches(v.osm_way, OSM_ID) &&
  matches(v.building, BUILDING) &&
  isLine(v.centreline) &&
  isPositive(v.width_m);

const isAcceptance = (v: unknown): v is Acceptance =>
  isRecord(v) &&
  isPositive(v.start_error_m) &&
  isPositive(v.endpoint_error_m) &&
  isNonNegative(v.construction_m) &&
  isNonNegative(v.building_m) &&
  isNonNegative(v.clearance_tol_m);

const isGameplay = (v: unknown): v is Gameplay =>
  isRecord(v) &&
  isPoint(v.spawn) &&
  isPoint(v.goal) &&
  Array.isArray(v.passages) &&
  v.passages.every(isPassage) &&
  isAcceptance(v.acceptance) &&
  (v.arrival_m === undefined || isPositive(v.arrival_m));

/** The attribution screen links `url`, so only https is accepted, as the schema does. */
const isSource = (v: unknown): v is Source =>
  isRecord(v) &&
  matches(v.id, ID) &&
  typeof v.licence === "string" &&
  v.licence.length > 0 &&
  (v.url === undefined || (typeof v.url === "string" && v.url.startsWith("https://"))) &&
  matches(v.sha256, SHA256);

/**
 * True for a manifest of schema major 1 with a valid frame, agent, bounds, assets, fences and sources, and a valid
 * gameplay block when it has one (schema 1.1, arrival_m since 1.2, plant kinds since 1.3); any other major is refused.
 */
export function isManifest(value: unknown): value is Manifest {
  if (!isRecord(value) || typeof value.schema !== "string") return false;
  const major = SEMVER.exec(value.schema)?.[1];
  return (
    major === String(SCHEMA_MAJOR) &&
    matches(value.world_version, WORLD_VERSION) &&
    isFrame(value.frame) &&
    isAgent(value.agent) &&
    isRecord(value.bounds) &&
    isVec3(value.bounds.min) &&
    isVec3(value.bounds.max) &&
    Array.isArray(value.assets) &&
    value.assets.length > 0 &&
    value.assets.every(isAsset) &&
    Array.isArray(value.fences) &&
    value.fences.every(isFence) &&
    Array.isArray(value.sources) &&
    value.sources.length > 0 &&
    value.sources.every(isSource) &&
    (value.gameplay === undefined || isGameplay(value.gameplay))
  );
}
