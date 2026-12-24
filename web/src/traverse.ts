import { DoubleSide, Ray, Vector3 } from "three";
import { fits, groundCos, lowered, move, type SimWorld } from "./capsule";
import type { Vec2, Vec3 } from "./contracts";

/**
 * A way over a low obstacle, found in the collision mesh when jump is pressed in front of it. A vault crosses one that
 * is shallow and has ground behind it, and leaves the player falling to it at `exit_mps`; a climb ends standing on top.
 * The body rises to the top in front of the obstacle, then goes over it.
 */
export interface Traverse {
  readonly kind: "vault" | "climb";
  /** Seconds since it began, that the rise takes, and that the way over takes. */
  readonly time: number;
  readonly rise_s: number;
  readonly over_s: number;
  /** The feet where it began, at the top in front of the obstacle, and at its end. */
  readonly from: Vec3;
  readonly edge: Vec3;
  readonly to: Vec3;
  /** The way over, as a unit (x, z), and the point of the obstacle's near edge the hands reach for. */
  readonly dir: Vec2;
  readonly grip: Vec3;
  readonly enter_mps: number;
  readonly exit_mps: number;
}

/** The share of the player's height they have with their legs drawn up. */
export const TUCKED = 0.64;
/** An obstacle's top between these heights over the feet: below, it is a step; above, it is a wall. */
const LEAST_M = 0.36;
const VAULT_M = 1.15;
const CLIMB_M = 1.3;
/** The deepest obstacle a vault crosses, and the shallowest top a climb stands on. */
const DEEP_M = 0.95;
const STAND_M = 0.35;
/** The furthest a vault may drop behind the obstacle, under its top. */
const DROP_M = 1.6;
/** How far ahead of the capsule the obstacle may be: this, and what the speed covers in this many seconds. */
const REACH_M = 0.35;
const REACH_S = 0.22;
/** Slower than this a shallow obstacle is climbed if there is room to stand on it. */
const RUNNING_MPS = 3;
/** Rows of rays look for the face at this pitch, and columns for the top. */
const ROW_M = 0.15;
const COLUMN_M = 0.05;
/** The least a face may turn away from the way the player goes: 50° at most. */
const FACING = 0.64;
const ROOM_M = 0.02;

const ray = new Ray();
const DOWN = new Vector3(0, -1, 0);

const lerp = (a: Vec3, b: Vec3, t: number): Vector3 =>
  new Vector3(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
const smooth = (t: number): number => t * t * (3 - 2 * t);

/** Where the feet are `time` seconds into it. */
function placeAt(t: Traverse, time: number): Vector3 {
  if (time >= t.rise_s) {
    const share = (time - t.rise_s) / t.over_s;
    // A step that ends a vault carries on past its end at the same speed: stopping there would falter for a frame.
    return lerp(t.edge, t.to, t.kind === "vault" ? share : Math.min(1, share));
  }
  const share = time / t.rise_s;
  // Up to the edge the speed eases from the run's into the way over's (a cubic; slopes over 3 would overshoot).
  const run = Math.hypot(t.edge[0] - t.from[0], t.edge[2] - t.from[2]);
  const pace = Math.hypot(t.to[0] - t.edge[0], t.to[2] - t.edge[2]) / t.over_s;
  const slope = (mps: number) => (run > 0 ? Math.min(3, (mps * t.rise_s) / run) : 1);
  const bend = share * (1 - share);
  const gone = smooth(share) + bend * ((1 - share) * slope(t.enter_mps) - share * slope(pace));
  const at = lerp(t.from, t.edge, gone);
  at.y = t.from[1] + (t.edge[1] - t.from[1]) * smooth(share);
  return at;
}

/**
 * The next `dt` of a traverse: the feet, moved through the same collision as a walk, so no part of it can pass through
 * anything; whether it is over; and whether something stopped it, which ends it as a fall.
 */
export function along(t: Traverse, feet: Vector3, dt: number, full: SimWorld) {
  const time = t.time + dt;
  const goal = placeAt(t, time);
  const moved = move(feet, goal.clone().sub(feet), lowered(full, full.agent.height_m * TUCKED));
  const blocked = moved.feet.distanceTo(goal) > ROOM_M;
  return {
    feet: moved.feet,
    traverse: { ...t, time },
    blocked,
    over: !blocked && time >= t.rise_s + t.over_s,
  };
}

/** The height of the first surface under (x, y, z) that can be stood on, if one is there within `depth`. */
function topUnder(at: Vector3, depth: number, world: SimWorld): number | undefined {
  ray.set(at, DOWN);
  const hit = world.collider.raycastFirst(ray, DoubleSide, 0, depth);
  if (hit?.face == null || Math.abs(hit.face.normal.y) < groundCos(world.agent)) return undefined;
  return hit.point.y;
}

/** How far ahead of the feet the nearest upright face is that looks back at the player. */
function faceAhead(feet: Vector3, dir: Vector3, within: number, world: SimWorld) {
  let nearest: number | undefined;
  for (let h = LEAST_M - 0.02; h <= CLIMB_M; h += ROW_M) {
    ray.set(new Vector3(feet.x, feet.y + h, feet.z), dir);
    const hit = world.collider.raycastFirst(ray, DoubleSide, 0, nearest ?? within);
    if (hit?.face == null) continue;
    const { normal } = hit.face;
    if (Math.abs(normal.dot(dir)) > FACING && Math.abs(normal.y) < 0.5) nearest = hit.distance;
  }
  return nearest;
}

/**
 * The vault or climb a jump along unit `dir` at `speed` becomes, if a low obstacle is ahead: its top is measured, and
 * the whole way over it, and the place it ends, are walked through the collision first.
 */
export function findTraverse(
  feet: Vector3,
  dir: Vector3,
  speed: number,
  world: SimWorld,
): Traverse | undefined {
  const { radius_m: r, height_m: tall } = world.agent;
  const face = faceAhead(feet, dir, r + REACH_M + REACH_S * speed, world);
  if (face === undefined) return undefined;

  // The obstacle's profile, from its face on: how deep it is, and its highest point.
  const over = CLIMB_M + 0.1;
  const heights: number[] = [];
  let deep = 0;
  for (let d = 0.02; d <= DEEP_M; d += COLUMN_M) {
    const at = feet.clone().addScaledVector(dir, face + d);
    at.y += over;
    const top = topUnder(at, over - LEAST_M, world);
    if (top === undefined) break;
    heights.push(top);
    deep = d + COLUMN_M;
  }
  const top = Math.max(...heights);
  const rise = top - feet.y;
  if (!(rise >= LEAST_M && rise <= CLIMB_M)) return undefined;

  const ground = (d: number, y: number): Vec3 => {
    const p = feet.clone().addScaledVector(dir, d);
    return [p.x, y, p.z];
  };
  const plan = (kind: Traverse["kind"], end: number): Traverse => {
    const before = Math.max(0, face - r - ROOM_M);
    const lift = kind === "vault" ? 3.8 : rise < 0.7 ? 2.6 : 2.2;
    const pace = kind === "vault" ? Math.min(6, Math.max(2.6, speed)) : Math.max(1.8, speed / 3);
    return {
      kind,
      time: 0,
      rise_s: Math.max(rise / lift, before / Math.max(pace, speed)),
      over_s: (end - before) / pace,
      from: [feet.x, feet.y, feet.z],
      edge: ground(before, top + ROOM_M),
      to: ground(end, top + (kind === "vault" ? ROOM_M : 0)),
      dir: [dir.x, dir.z],
      grip: ground(face, top),
      enter_mps: speed,
      exit_mps: kind === "vault" ? pace : Math.min(speed, 1.5),
    };
  };
  const clear = (t: Traverse): boolean => {
    let at = feet.clone();
    let now = t;
    for (let n = 0; n < 60; n++) {
      const next = along(now, at, 0.04, world);
      if (next.blocked) return false;
      if (next.over) return true;
      at = next.feet;
      now = next.traverse;
    }
    return false;
  };
  const vault = (): Traverse | undefined => {
    if (rise > VAULT_M || deep > DEEP_M - COLUMN_M) return undefined;
    const end = face + deep + r + ROOM_M;
    const behind = feet.clone().addScaledVector(dir, end);
    behind.y = top + ROOM_M;
    const floor = topUnder(behind, DROP_M, world);
    if (floor === undefined || floor > top - 0.2) return undefined;
    behind.y = floor + ROOM_M;
    const t = plan("vault", end);
    // On a slope the capsule rests a little over the point under its axis.
    return fits(behind.setY(floor + 0.1), tall * TUCKED, world) && clear(t) ? t : undefined;
  };
  const climb = (): Traverse | undefined => {
    if (deep < STAND_M) return undefined;
    const t = plan("climb", face + Math.min(r + 0.05, deep / 2));
    return clear(t) ? t : undefined;
  };
  return speed >= RUNNING_MPS ? (vault() ?? climb()) : (climb() ?? vault());
}
