/**
 * The world manifest, schema 1 (docs/ASSET_CONTRACTS.md). contracts/manifest.schema.json is the full contract;
 * this type covers only the fields the runtime reads, and isManifest checks each of them.
 */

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
}

export interface Manifest {
  readonly schema: string;
  readonly world_version: string;
  readonly frame: Frame;
  readonly agent: Agent;
  readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
  readonly assets: readonly Asset[];
}

export const SCHEMA_MAJOR = 1;

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const WORLD_VERSION = /^[0-9a-f]{16}$/;
const ID = /^[a-z][a-z0-9_]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const URI = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const ROLES: readonly unknown[] = ["render", "collision", "instances"];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPositive = (v: unknown): v is number => isNumber(v) && v > 0;
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(isNumber);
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
    typeof v.estimated === "boolean"
  );
}

/** True for a manifest of schema major 1 with a valid frame, agent, bounds and assets; any other major is refused. */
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
    value.assets.every(isAsset)
  );
}
