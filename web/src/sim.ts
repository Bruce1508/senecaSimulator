import { Vector3 } from "three";
import { climb, fits, lowered, move, type SimWorld, SNAP_M } from "./capsule";
import type { Vec2, Vec3 } from "./contracts";
import { along, findTraverse, type Traverse, TUCKED } from "./traverse";

/**
 * One simulation step's input: held movement keys (each axis −1, 0 or 1, or that direction turned by follow.ts; only the
 * direction counts), the pace (`run` over `jog` over a walk), the look change for this step in radians, whether jump was pressed this step and whether it is still held, and
 * whether the player means to crouch (absent means no). A recording is a JSON array of these, one per step.
 */
export interface InputFrame {
  readonly forward: number;
  readonly right: number;
  readonly run: boolean;
  readonly yaw: number;
  readonly pitch: number;
  readonly jump?: boolean;
  readonly hold?: boolean;
  readonly jog?: boolean;
  readonly crouch?: boolean;
}

/**
 * The player in the runtime frame: the eye position (of the player at full height: a crouch keeps the feet and lowers
 * the eye by what `height` lacks), the look (yaw turns about +Y and 0 looks north, −Z; pitch is
 * positive upward), the velocity in m/s and whether the capsule stands on ground.
 */
export interface State {
  readonly position: Vec3;
  readonly yaw: number;
  readonly pitch: number;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly grounded: boolean;
  /** Metres the ground under the player rises per metre east and per metre south; level in the air. */
  readonly slope: Vec2;
  /** Seconds since the player last stood on ground. */
  readonly air: number;
  /** Whether this time off the ground began with a jump. */
  readonly jumped: boolean;
  /** Seconds for which a jump that was pressed too early is still wanted. */
  readonly wanted: number;
  /** Seconds left of finding the feet again after a hard landing. */
  readonly recover: number;
  /** The share of the full height the player has now: 1 standing, CROUCHED crouching. */
  readonly height: number;
  /**
   * How far the player is drawn over (+) or under (−) their feet, metres: a stair or kerb moves the feet in one step,
   * and what it moved them by wears off here over the next tenths of a second.
   */
  readonly lag: number;
  /** The vault or climb the player is in the middle of. */
  readonly traverse?: Traverse;
}

/** A player at rest with the eye at `position`. */
export const atRest = (position: Vec3, yaw = 0, pitch = 0, grounded = false): State => ({
  position,
  yaw,
  pitch,
  vx: 0,
  vy: 0,
  vz: 0,
  grounded,
  slope: [0, 0],
  air: 0,
  // Put in the air, not walked off a ledge: there is no late jump.
  jumped: !grounded,
  wanted: 0,
  recover: 0,
  height: 1,
  lag: 0,
});

/** Speeds and gravity, docs/ARCHITECTURE.md §6. */
export const WALK_MPS = 2.0;
export const JOG_MPS = 4.5;
export const RUN_MPS = 8.0;
export const CROUCH_MPS = 1.2;
/** The share of the player's height a crouch leaves: 1.12 m of 1.75, and a crouch and a rise take 0.12 s. */
export const CROUCHED = 0.64;
const CROUCH_PER_S = 3;
/** How fast a stair's lag wears off: by half in 0.05 s. */
const LAG_PER_S = 13;
export const GRAVITY_MPS2 = 9.81;
/** Take-off speed of a jump: held to the top the feet rise 0.59 m. */
export const JUMP_MPS = 3.4;
/** Rising with the key let go, gravity counts this many times: a tap is a hop of about half the height. */
const LET_GO = 2.5;
/** A jump pressed this long before landing still happens, and so does one this long after walking off an edge. */
export const BUFFER_S = 0.12;
export const COYOTE_S = 0.1;

/** How the velocity closes on the wanted one: a steady part in m/s², and a share of what is missing per second. */
interface Grip {
  readonly steady: number;
  readonly share: number;
}
/** Setting off and turning: a walk is at pace in 0.17 s and a run in 0.4 s. */
const DRIVE: Grip = { steady: 8, share: 4 };
/** Stopping: from a walk within 0.11 s, from a run within 0.25 s and 0.8 m. */
const BRAKE: Grip = { steady: 14, share: 6 };
/** In the air the player can only lean: 3 m/s over a whole jump. */
const LEAN: Grip = { steady: 5, share: 0 };
/** The share of its pace a climb costs per metre risen per metre forward, and a descent. */
const UPHILL = 0.55;
const DOWNHILL = 0.2;
/** Landing faster than this (a fall of 1.8 m) staggers the player, for longer the harder it was. */
const HARD_MPS = 6;
const STAGGER_S_PER_MPS = 0.09;
const MAX_STAGGER_S = 0.5;
/** The share of its pace a staggering player keeps. */
const STAGGERED = 0.35;
/** Caps the fall speed, so a fall off the world does not grow the number of sub-moves without bound. */
const TERMINAL_MPS = 55;
const MAX_PITCH = Math.PI / 2 - 0.01;

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** The velocity `dt` later, on its way from (vx, vz) to (tx, tz). */
function close(vx: number, vz: number, tx: number, tz: number, grip: Grip, dt: number): Vec2 {
  const dx = tx - vx;
  const dz = tz - vz;
  const missing = Math.sqrt(dx * dx + dz * dz);
  if (missing === 0) return [vx, vz];
  const share = Math.min(1, (grip.steady / missing + grip.share) * dt);
  return [vx + dx * share, vz + dz * share];
}

/** The way the held keys point, relative to the view's `yaw`, as a unit vector; without a key there is none. */
function heading(input: InputFrame, yaw: number): Vec2 | undefined {
  const keys = Math.sqrt(input.forward * input.forward + input.right * input.right);
  if (keys === 0) return undefined;
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  return [
    (-sin * input.forward + cos * input.right) / keys,
    (-cos * input.forward - sin * input.right) / keys,
  ];
}

/** The horizontal velocity after `dt` of `input`: towards the way its keys point, at its pace. */
function drive(state: State, input: InputFrame, way: Vec2 | undefined, dt: number): Vec2 {
  const { vx, vz, grounded, slope } = state;
  if (way === undefined) return grounded ? close(vx, vz, 0, 0, BRAKE, dt) : [vx, vz];
  const [x, z] = way;
  const upright = input.run ? RUN_MPS : input.jog ? JOG_MPS : WALK_MPS;
  let pace = state.height < 1 ? CROUCH_MPS : upright;
  if (!grounded) {
    // Letting go of the run in the air does not slow a jump down.
    pace = Math.max(pace, Math.sqrt(vx * vx + vz * vz));
    return close(vx, vz, x * pace, z * pace, LEAN, dt);
  }
  const rise = slope[0] * x + slope[1] * z;
  pace *= 1 - (rise > 0 ? UPHILL * rise : -DOWNHILL * rise);
  if (state.recover > 0) pace *= STAGGERED;
  return close(vx, vz, x * pace, z * pace, DRIVE, dt);
}

/**
 * Advances the player by `dt` seconds: picks up speed towards the keys' direction, seen along the view's yaw, and slows
 * down without them; jumps if asked on the ground, just before reaching it or just after leaving it, higher the longer
 * the key is held; falls under gravity; collides as a capsule with `world` (agent.json's radius and height), climbs
 * steps up to the step height, slides down surfaces steeper than the slope limit and follows the ground down while
 * grounded. A jump at a low obstacle that has room over and behind it vaults or climbs it instead (traverse.ts). The velocity kept is the one the world allowed, so nothing builds up against a wall.
 * Pure and deterministic: no clock, randomness or DOM.
 */
export function step(state: State, input: InputFrame, dt: number, full: SimWorld): State {
  const yaw = state.yaw + input.yaw;
  const pitch = clamp(state.pitch + input.pitch, -MAX_PITCH, MAX_PITCH);
  const { eye_height_m: eye, height_m: tall } = full.agent;
  const [x, y, z] = state.position;
  const feet = new Vector3(x, y - eye, z);
  const looking = { ...state, yaw, pitch };
  if (state.traverse !== undefined) return traverse(looking, state.traverse, feet, dt, full);

  const way = heading(input, yaw);
  const wanted = input.jump === true ? BUFFER_S : Math.max(0, state.wanted - dt);
  const standing = state.height === 1 || fits(feet, tall, full);
  const jumps =
    wanted > 0 && standing && (state.grounded || (!state.jumped && state.air <= COYOTE_S));
  if (jumps) {
    const [dx, dz] = way ?? [-Math.sin(yaw), -Math.cos(yaw)];
    const speed = Math.max(0, state.vx * dx + state.vz * dz);
    const over = findTraverse(feet, new Vector3(dx, 0, dz), speed, full);
    if (over !== undefined)
      return traverse({ ...looking, wanted: 0, recover: 0 }, over, feet, dt, full);
  }

  const lower = input.crouch === true || !standing;
  const height = lower
    ? Math.max(CROUCHED, state.height - CROUCH_PER_S * dt)
    : Math.min(1, state.height + CROUCH_PER_S * dt);
  const world = lowered(full, height * tall);

  let [vx, vz] = drive(state, input, way, dt);
  let vy = jumps ? JUMP_MPS : state.grounded ? 0 : state.vy;
  const cut = vy > 0 && input.hold !== true && !jumps;
  vy = Math.max(vy - GRAVITY_MPS2 * (cut ? LET_GO : 1) * dt, -TERMINAL_MPS);
  const walk = new Vector3(vx * dt, 0, vz * dt);

  let next = move(feet, new Vector3(walk.x, vy * dt, walk.z), world);
  if (state.grounded && !jumps) {
    const asked = walk.lengthSq();
    const progress = (next.feet.x - feet.x) * walk.x + (next.feet.z - feet.z) * walk.z;
    if (asked > 0 && (next.ground === undefined || progress < 0.99 * asked)) {
      next = climb(feet, walk, world) ?? next;
    }
    if (next.ground === undefined) {
      const snapped = move(next.feet, new Vector3(0, -SNAP_M, 0), world);
      if (snapped.ground !== undefined) next = snapped;
    }
  }
  const risen = next.feet.y - feet.y;
  // Straightening up in the air reaches down with the legs: the head stays on its way.
  const longer = (height - state.height) * tall;
  if (!state.grounded && longer > 0 && next.ground === undefined)
    next = move(next.feet, new Vector3(0, -longer, 0), world);
  // Wedged between slopes too steep to stand on, a falling player stands: held by both, there is nowhere to slide.
  const held = next.ground === undefined && vy < 0 && risen > 0.2 * vy * dt;
  // A slope rises faster under a running jump than the jump does at first: touching it does not end the jump.
  const grounded = (next.ground !== undefined || held) && vy <= 0;

  const gone = new Vector3(next.feet.x - feet.x, 0, next.feet.z - feet.z).divideScalar(dt);
  if (gone.x * gone.x + gone.z * gone.z < vx * vx + vz * vz) {
    vx = gone.x;
    vz = gone.z;
  }
  // What the ground's own slope does not explain is a stair or a kerb.
  const rise = next.ground ?? state.slope;
  const stair =
    grounded && state.grounded
      ? risen - rise[0] * (next.feet.x - feet.x) - rise[1] * (next.feet.z - feet.z)
      : 0;
  const lag = state.lag * (1 - LAG_PER_S * dt) - stair;
  const impact = grounded && !state.grounded ? -vy : 0;
  if (grounded) vy = 0;
  // Kept, the speed of a jump under a ceiling would hold the head against it until gravity had used it up.
  else if (vy > 0 && risen < 0.5 * vy * dt) vy = 0;
  else if (next.steep !== undefined) {
    const n = next.steep;
    const into = vx * n.x + vy * n.y + vz * n.z;
    if (into < 0) {
      vx -= into * n.x;
      vz -= into * n.z;
      vy = Math.min(vy - into * n.y, Math.max(vy, 0));
    }
  }
  return {
    position: [next.feet.x, next.feet.y + eye, next.feet.z],
    yaw,
    pitch,
    vx,
    vy,
    vz,
    grounded,
    slope: grounded ? (next.ground ?? [0, 0]) : [0, 0],
    air: grounded ? 0 : state.air + dt,
    jumped: !grounded && (jumps || state.jumped),
    wanted: jumps ? 0 : wanted,
    recover:
      impact > HARD_MPS
        ? Math.min(MAX_STAGGER_S, (impact - HARD_MPS) * STAGGER_S_PER_MPS + 0.15)
        : Math.max(0, state.recover - dt),
    height,
    lag,
  };
}

/** The step of a player in the middle of a vault or climb: along its path, and out of it at its end. */
function traverse(state: State, over: Traverse, feet: Vector3, dt: number, full: SimWorld): State {
  const { eye_height_m: eye, height_m: tall } = full.agent;
  const next = along(over, feet, dt, full);
  // A climb straightens up as it comes over the edge, if there is room; the rest is done with the legs drawn up.
  const straightens =
    over.kind === "climb" && over.time > over.rise_s && fits(next.feet, tall, full);
  const height = straightens
    ? Math.min(1, state.height + CROUCH_PER_S * dt)
    : Math.max(TUCKED, state.height - CROUCH_PER_S * dt);
  const { traverse: _, ...rest } = state;
  const { x, y, z } = next.feet;
  const climbed = next.over && over.kind === "climb";
  const pace = next.over ? over.exit_mps : 0;
  return {
    ...rest,
    position: [x, y + eye, z],
    vx: next.over ? over.dir[0] * pace : (x - feet.x) / dt,
    vy: next.over || next.blocked ? 0 : (y - feet.y) / dt,
    vz: next.over ? over.dir[1] * pace : (z - feet.z) / dt,
    grounded: climbed,
    slope: [0, 0],
    air: climbed ? 0 : state.air + dt,
    jumped: !climbed,
    height,
    lag: state.lag * (1 - LAG_PER_S * dt),
    ...(next.over || next.blocked ? {} : { traverse: next.traverse }),
  };
}

const mix = (a: number, b: number, alpha: number): number => a + (b - a) * alpha;

/** The pose drawn `alpha` ∈ [0, 1) of the way from `previous` to `current` (at 1, rounding can overshoot `current`). */
export function interpolate(previous: State, current: State, alpha: number): State {
  const [px, py, pz] = previous.position;
  const [cx, cy, cz] = current.position;
  return {
    ...current,
    position: [mix(px, cx, alpha), mix(py, cy, alpha), mix(pz, cz, alpha)],
    yaw: mix(previous.yaw, current.yaw, alpha),
    pitch: mix(previous.pitch, current.pitch, alpha),
    height: mix(previous.height, current.height, alpha),
    lag: mix(previous.lag, current.lag, alpha),
    ...(previous.traverse !== undefined && current.traverse !== undefined
      ? {
          traverse: {
            ...current.traverse,
            time: mix(previous.traverse.time, current.traverse.time, alpha),
          },
        }
      : {}),
  };
}
