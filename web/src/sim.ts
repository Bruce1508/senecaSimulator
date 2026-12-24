import { Box3, Line3, Vector3 } from "three";
import { ExtendedTriangle, type MeshBVH } from "three-mesh-bvh";
import type { Agent, Vec3 } from "./contracts";

/**
 * One simulation step's input: held movement keys (each axis −1, 0 or 1), the mouse-look change for this step in
 * radians, and whether jump was pressed this step (absent means no). A recording is a JSON array of these, one per step.
 */
export interface InputFrame {
  readonly forward: number;
  readonly right: number;
  readonly run: boolean;
  readonly yaw: number;
  readonly pitch: number;
  readonly jump?: boolean;
}

/**
 * The player in the runtime frame: the eye position, the look (yaw turns about +Y and 0 looks north, −Z; pitch is
 * positive upward), the vertical speed in m/s and whether the capsule stands on ground.
 */
export interface State {
  readonly position: Vec3;
  readonly yaw: number;
  readonly pitch: number;
  readonly vy: number;
  readonly grounded: boolean;
}

/** What `step` collides with: the player from the manifest (agent.json) and a BVH over the collision mesh. */
export interface SimWorld {
  readonly agent: Agent;
  readonly collider: MeshBVH;
}

/** Walk and run speeds and gravity, docs/ARCHITECTURE.md §6. */
export const WALK_MPS = 2.0;
export const RUN_MPS = 8.0;
export const GRAVITY_MPS2 = 9.81;
/** Take-off speed of a jump from the ground: the feet rise 0.46 m, and the round foot of the capsule clears a little more. */
export const JUMP_MPS = 3.0;
/** How far a grounded capsule follows the ground down, so slopes and kerbs do not leave it floating (§7). */
export const SNAP_M = 0.4;
/** Caps the fall speed, so a fall off the world does not grow the number of sub-moves without bound. */
const TERMINAL_MPS = 55;
const PUSH_PASSES = 4;
/** The overlap a resolved capsule may keep; more after PUSH_PASSES means it is wedged, and the sub-move is refused. */
const OVERLAP_M = 1e-3;
const EPS = 1e-6;
const MAX_PITCH = Math.PI / 2 - 0.01;

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** The least normal y of a surface the player can stand on: cos of `max_slope_deg`. */
export const groundCos = (agent: Agent): number => Math.cos((agent.max_slope_deg * Math.PI) / 180);

interface Moved {
  readonly feet: Vector3;
  readonly ground: boolean;
}

const segment = new Line3();
const reach = new Box3();
const triangle = new ExtendedTriangle();
const onTriangle = new Vector3();
const onCapsule = new Vector3();
const normal = new Vector3();
const push = new Vector3();

interface Contact {
  readonly distance: number;
  readonly corners: readonly [Vector3, Vector3, Vector3];
}

/**
 * Pushes the capsule standing on `feet` out of the triangles closer than its radius, in at most PUSH_PASSES passes.
 * Each pass resolves its contacts deepest first, measuring each again after the pushes before it: resolving a face
 * first clears the shared edge of a coplanar neighbour, which would otherwise add a normal the surface does not have.
 * Ground (a contact normal within the slope limit) pushes straight up, so walking up a slope keeps its pace and
 * standing on one does not creep. A steeper upward contact pushes horizontally, like a wall: it cannot be walked up,
 * and gravity slides the capsule down it. Walls push along their normal, so the motion slides along them; a ceiling
 * pushes along its normal too. Returns whether a contact is ground and whether the capsule ends free: overlapping
 * nothing by more than OVERLAP_M. Contacts that push against each other (a gap narrower than the capsule) do not
 * resolve, so the capsule is not free.
 */
function pushOut(feet: Vector3, world: SimWorld): { ground: boolean; free: boolean } {
  const { radius_m: r, height_m: h } = world.agent;
  const cos = groundCos(world.agent);
  let ground = false;
  for (let pass = 0; ; pass++) {
    segment.start.set(feet.x, feet.y + r, feet.z);
    segment.end.set(feet.x, feet.y + h - r, feet.z);
    reach.setFromPoints([segment.start, segment.end]).expandByScalar(r);
    const contacts: Contact[] = [];
    world.collider.shapecast({
      intersectsBounds: (bounds) => bounds.intersectsBox(reach),
      intersectsTriangle: (t) => {
        const distance = t.closestPointToSegment(segment);
        if (distance < r)
          contacts.push({ distance, corners: [t.a.clone(), t.b.clone(), t.c.clone()] });
        return false;
      },
    });
    contacts.sort((p, q) => p.distance - q.distance);
    const closest = contacts[0]?.distance ?? r;
    if (pass === PUSH_PASSES || contacts.length === 0)
      return { ground, free: closest >= r - OVERLAP_M };
    for (const { corners } of contacts) {
      triangle.set(...corners);
      triangle.needsUpdate = true;
      const distance = triangle.closestPointToSegment(segment, onTriangle, onCapsule);
      if (distance >= r) continue;
      if (distance > EPS) normal.subVectors(onCapsule, onTriangle).normalize();
      else {
        // The axis crosses the triangle, so the closest points coincide: push to the side holding the axis' middle.
        triangle.getNormal(normal);
        if (
          normal.dot(
            push.addVectors(segment.start, segment.end).multiplyScalar(0.5).sub(onTriangle),
          ) < 0
        )
          normal.negate();
      }
      const depth = r - distance;
      if (normal.y >= cos - EPS) {
        ground = true;
        push.set(0, depth / normal.y, 0);
      } else if (normal.y > 0) {
        push.set(normal.x, 0, normal.z).multiplyScalar(depth / (1 - normal.y * normal.y));
      } else {
        push.copy(normal).multiplyScalar(depth);
      }
      segment.start.add(push);
      segment.end.add(push);
    }
    feet.set(segment.start.x, segment.start.y - r, segment.start.z);
  }
}

/**
 * Moves the feet by `delta` in sub-moves of at most half the radius, pushing out after each. A sub-move shorter than
 * the radius cannot carry the capsule across a wall, fence or roof, however thin, so nothing tunnels. A sub-move that
 * leaves the capsule wedged is refused and ends the move.
 */
function move(from: Vector3, delta: Vector3, world: SimWorld): Moved {
  const feet = from.clone();
  const n = Math.max(1, Math.ceil(delta.length() / (world.agent.radius_m / 2)));
  let ground = false;
  for (let i = 0; i < n; i++) {
    const next = feet.clone().addScaledVector(delta, 1 / n);
    const pushed = pushOut(next, world);
    if (!pushed.free) break;
    feet.copy(next);
    ground = pushed.ground;
  }
  return { feet, ground };
}

/**
 * Climbs a step: probes up by the step height, along `walk` plus one radius (a capsule meets a step's face a radius
 * before its feet are over the top) and down. If that lands on ground no higher than the step height, the feet rise
 * to it and move along `walk`, standing on the step's edge until they are over it.
 */
function climb(feet: Vector3, walk: Vector3, world: SimWorld): Moved | undefined {
  const { step_height_m: stepHeight, radius_m: r } = world.agent;
  const up = move(feet, new Vector3(0, stepHeight, 0), world);
  const over = move(up.feet, walk.clone().setLength(walk.length() + r), world);
  const down = move(over.feet, new Vector3(0, feet.y - SNAP_M - over.feet.y, 0), world);
  const rise = down.feet.y - feet.y;
  if (!down.ground || rise < -EPS || rise > stepHeight + EPS) return undefined;
  const lifted = move(feet, new Vector3(0, Math.max(rise, 0), 0), world);
  return { feet: move(lifted.feet, walk, world).feet, ground: true };
}

/**
 * Advances the player by `dt` seconds: walks (or runs) horizontally along the view's yaw, jumps if asked on the ground,
 * falls under gravity,
 * collides as a capsule with `world` (agent.json's radius and height), climbs steps up to the step height, treats
 * surfaces steeper than the slope limit as walls and follows the ground down while grounded.
 * Pure and deterministic: no clock, randomness or DOM.
 */
export function step(state: State, input: InputFrame, dt: number, world: SimWorld): State {
  const yaw = state.yaw + input.yaw;
  const pitch = clamp(state.pitch + input.pitch, -MAX_PITCH, MAX_PITCH);
  const keys = Math.hypot(input.forward, input.right);
  const scale = keys === 0 ? 0 : ((input.run ? RUN_MPS : WALK_MPS) * dt) / keys;
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);
  const walk = new Vector3(
    (-sinYaw * input.forward + cosYaw * input.right) * scale,
    0,
    (-cosYaw * input.forward - sinYaw * input.right) * scale,
  );
  const jumps = state.grounded && input.jump === true;
  const vy = Math.max(
    (jumps ? JUMP_MPS : state.grounded ? 0 : state.vy) - GRAVITY_MPS2 * dt,
    -TERMINAL_MPS,
  );
  const eye = world.agent.eye_height_m;
  const [x, y, z] = state.position;
  const feet = new Vector3(x, y - eye, z);

  let next = move(feet, new Vector3(walk.x, vy * dt, walk.z), world);
  if (state.grounded && !jumps) {
    const wanted = walk.lengthSq();
    const progress = (next.feet.x - feet.x) * walk.x + (next.feet.z - feet.z) * walk.z;
    if (wanted > 0 && (!next.ground || progress < 0.99 * wanted)) {
      next = climb(feet, walk, world) ?? next;
    }
    if (!next.ground) {
      const snapped = move(next.feet, new Vector3(0, -SNAP_M, 0), world);
      if (snapped.ground) next = snapped;
    }
  }
  // A slope rises faster under a running jump than the jump does at first: touching it does not end the jump.
  const grounded = next.ground && vy <= 0;
  // Kept, the speed of a jump under a ceiling would hold the head against it until gravity had used it up.
  const bumped = vy > 0 && next.feet.y - feet.y < 0.5 * vy * dt;
  return {
    position: [next.feet.x, next.feet.y + eye, next.feet.z],
    yaw,
    pitch,
    vy: grounded || bumped ? 0 : vy,
    grounded,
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
  };
}
