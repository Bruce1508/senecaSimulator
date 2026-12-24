import { Box3, Line3 } from "three";
import type { SimWorld } from "./capsule";
import type { Agent, Fence, Gameplay, Vec2, Vec3 } from "./contracts";
import { DT } from "./loop";
import { atRest, type InputFrame, type State, step } from "./sim";

/** The player standing at the gameplay spawn, facing the goal; the first steps settle it on the ground. */
export function spawnState(gameplay: Gameplay, agent: Agent): State {
  const [x, y, z] = gameplay.spawn.position;
  const [gx, , gz] = gameplay.goal.position;
  return atRest([x, y + agent.eye_height_m, z], Math.atan2(x - gx, z - gz));
}

const isAxis = (v: unknown): boolean => v === -1 || v === 0 || v === 1;
const isAngle = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);

/** True for a recording: a JSON array of input frames, one per step (M7). */
export function isRecording(value: unknown): value is InputFrame[] {
  return (
    Array.isArray(value) &&
    value.every(
      (f: unknown) =>
        typeof f === "object" &&
        f !== null &&
        "forward" in f &&
        "right" in f &&
        "run" in f &&
        "yaw" in f &&
        "pitch" in f &&
        isAxis(f.forward) &&
        isAxis(f.right) &&
        typeof f.run === "boolean" &&
        isAngle(f.yaw) &&
        isAngle(f.pitch) &&
        [
          "jump" in f && f.jump,
          "hold" in f && f.hold,
          "jog" in f && f.jog,
          "crouch" in f && f.crouch,
        ].every((v) => typeof v === "boolean"),
    )
  );
}

/** The feet of a player state. */
export const feet = (state: State, agent: Agent): Vec3 => [
  state.position[0],
  state.position[1] - agent.eye_height_m,
  state.position[2],
];

/** The feet at `start` and after each step of `recording` through `step`: the path a recorded input walks. */
export function replay(start: State, recording: readonly InputFrame[], world: SimWorld): Vec3[] {
  const path = [feet(start, world.agent)];
  let state = start;
  for (const input of recording) {
    state = step(state, input, DT, world);
    path.push(feet(state, world.agent));
  }
  return path;
}

/** Every `every`-th point of a path, and its last, to compare replays across engines. */
export const checkpoints = (path: readonly Vec3[], every = 60): Vec3[] =>
  path.filter((_, i) => i % every === 0 || i === path.length - 1);

/** What the page publishes on `window.route` when a `?replay=` recording has run out. */
export interface ReplayResult {
  readonly score: RouteScore;
  readonly checkpoints: readonly Vec3[];
}

declare global {
  interface Window {
    route?: ReplayResult;
  }
}

export interface RouteScore {
  readonly steps: number;
  /** Plan-view length of the path. */
  readonly length_m: number;
  readonly start_error_m: number;
  readonly endpoint_error_m: number;
  /** The longest step in plan view; under the capsule radius, the samples cannot skip over a wall or fence. */
  readonly max_step_m: number;
  /** The deepest the capsule reaches into the collision mesh (terrain, buildings, fence) after any step. */
  readonly max_overlap_m: number;
  /** Plan-view distance from the feet to the nearest fence line, minus the capsule radius, at the closest sample. */
  readonly fence_clearance_m: number;
  /** Path length whose capsule is inside a solid by more than the tolerance (agent.json building_m allows 0). */
  readonly building_m: number;
  /** Path length whose capsule is over a fence line by more than the tolerance (construction_m allows 0). */
  readonly construction_m: number;
  /** The OSM ways of the passages the path walks through: mouth, middle and other mouth, in order. */
  readonly passages: readonly string[];
  readonly pass: boolean;
}

const plan = (p: Vec3): Vec2 => [p[0], p[2]];
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

function toSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1);
  const c = Math.min(Math.max(t, 0), 1);
  return dist(p, [a[0] + c * dx, a[1] + c * dz]);
}

const toLine = (p: Vec2, line: readonly Vec2[]): number =>
  line.slice(1).reduce((d, b, i) => Math.min(d, toSegment(p, line[i] as Vec2, b)), Infinity);

/** The point `fraction` of the way along a polyline. */
function along(line: readonly Vec2[], fraction: number): Vec2 {
  const lengths = line.slice(1).map((b, i) => dist(line[i] as Vec2, b));
  let left = fraction * lengths.reduce((s, l) => s + l, 0);
  for (const [i, l] of lengths.entries()) {
    const a = line[i] as Vec2;
    const b = line[i + 1] as Vec2;
    if (left <= l) {
      const t = l > 0 ? left / l : 0;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    left -= l;
  }
  return line[line.length - 1] as Vec2;
}

/** The index of the path point nearest `p` in plan view, if it is within `within`. */
function nearest(path: readonly Vec2[], p: Vec2, within: number): number | undefined {
  let best: number | undefined;
  let bestDistance = within;
  for (const [i, q] of path.entries()) {
    const d = dist(q, p);
    if (d <= bestDistance) {
      best = i;
      bestDistance = d;
    }
  }
  return best;
}

const segment = new Line3();
const reach = new Box3();

/** How far the capsule standing on `at` overlaps the collision mesh: radius minus its distance to the nearest triangle. */
function overlap(at: Vec3, world: SimWorld): number {
  const { radius_m: r, height_m: h } = world.agent;
  segment.start.set(at[0], at[1] + r, at[2]);
  segment.end.set(at[0], at[1] + h - r, at[2]);
  reach.setFromPoints([segment.start, segment.end]).expandByScalar(r);
  let closest = r;
  world.collider.shapecast({
    intersectsBounds: (bounds) => bounds.intersectsBox(reach),
    intersectsTriangle: (t) => {
      closest = Math.min(closest, t.closestPointToSegment(segment));
      return false;
    },
  });
  return r - closest;
}

/**
 * Scores a walked path of feet positions (the spawn first) as navscene.check_path scores a navcheck path: it must
 * start within start_error_m of the spawn and end within endpoint_error_m of the goal in plan view, and after every
 * step the capsule (agent.json's radius, clearance_tol_m at most) must stay out of the collision mesh and off the
 * fence lines. The spawn itself is not a step: its height is the DTM's, which the terrain mesh may differ from by
 * centimetres. Steps shorter than the radius make the per-sample checks continuous.
 */
export function scoreRoute(
  path: readonly Vec3[],
  world: SimWorld,
  fences: readonly Fence[],
  gameplay: Gameplay,
): RouteScore {
  const { acceptance: acc } = gameplay;
  const r = world.agent.radius_m;
  const flat = path.map(plan);
  let length = 0;
  let maxStep = 0;
  let maxOverlap = 0;
  let fenceClearance = Infinity;
  let building = 0;
  let construction = 0;
  for (const [i, p] of path.entries()) {
    const here = flat[i] as Vec2;
    const clear = fences.reduce((d, f) => Math.min(d, toLine(here, f.polyline)), Infinity) - r;
    fenceClearance = Math.min(fenceClearance, clear);
    if (i === 0) continue;
    const stepped = dist(flat[i - 1] as Vec2, here);
    length += stepped;
    maxStep = Math.max(maxStep, stepped);
    const into = overlap(p, world);
    maxOverlap = Math.max(maxOverlap, into);
    if (into > acc.clearance_tol_m) building += stepped;
    if (clear < -acc.clearance_tol_m) construction += stepped;
  }
  const first = flat[0];
  const last = flat[flat.length - 1];
  const startError = first === undefined ? Infinity : dist(first, plan(gameplay.spawn.position));
  const endError = last === undefined ? Infinity : dist(last, plan(gameplay.goal.position));
  const passages = gameplay.passages
    .filter(({ centreline, width_m }) => {
      const [a, m, b] = [0, 0.5, 1].map((f) => nearest(flat, along(centreline, f), width_m / 2));
      if (a === undefined || m === undefined || b === undefined) return false;
      return (a < m && m < b) || (b < m && m < a);
    })
    .map((p) => p.osm_way);
  return {
    steps: Math.max(path.length - 1, 0),
    length_m: length,
    start_error_m: startError,
    endpoint_error_m: endError,
    max_step_m: maxStep,
    max_overlap_m: maxOverlap,
    fence_clearance_m: fenceClearance,
    building_m: building,
    construction_m: construction,
    passages,
    pass:
      length > 0 &&
      startError <= acc.start_error_m &&
      endError <= acc.endpoint_error_m &&
      maxStep < r &&
      building <= acc.building_m &&
      construction <= acc.construction_m,
  };
}
