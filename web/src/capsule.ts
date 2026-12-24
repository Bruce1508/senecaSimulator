import { Box3, Line3, Vector3 } from "three";
import { ExtendedTriangle, type MeshBVH } from "three-mesh-bvh";
import type { Agent, Vec2 } from "./contracts";

/** What `step` collides with: the player from the manifest (agent.json) and a BVH over the collision mesh. */
export interface SimWorld {
  readonly agent: Agent;
  readonly collider: MeshBVH;
}

/** How far a grounded capsule follows the ground down, so slopes and kerbs do not leave it floating (§7). */
export const SNAP_M = 0.4;
const PUSH_PASSES = 4;
/** The overlap a resolved capsule may keep; more after PUSH_PASSES means it is wedged, and the sub-move is refused. */
const OVERLAP_M = 1e-3;
const EPS = 1e-6;

/** The least normal y of a surface the player can stand on: cos of `max_slope_deg`. */
export const groundCos = (agent: Agent): number => Math.cos((agent.max_slope_deg * Math.PI) / 180);

/** What a capsule touched: the ground's rise under it, and the way out of a surface too steep to stand on. */
interface Touch {
  readonly ground: Vec2 | undefined;
  readonly steep: Vector3 | undefined;
}

export interface Moved extends Touch {
  readonly feet: Vector3;
}

const NOTHING: Touch = { ground: undefined, steep: undefined };

const segment = new Line3();
const reach = new Box3();
const triangle = new ExtendedTriangle();
const onTriangle = new Vector3();
const onCapsule = new Vector3();
const normal = new Vector3();
const push = new Vector3();
const face = new Vector3();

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
 * pushes along its normal too. Returns what it touched and whether the capsule ends free: overlapping nothing by more
 * than OVERLAP_M. Contacts that push against each other (a gap narrower than the capsule) do not
 * resolve, so the capsule is not free.
 */
function pushOut(feet: Vector3, world: SimWorld): Touch & { readonly free: boolean } {
  const { radius_m: r, height_m: h } = world.agent;
  const cos = groundCos(world.agent);
  let ground: Vec2 | undefined;
  let steep: Vector3 | undefined;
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
      return { ground, steep, free: closest >= r - OVERLAP_M };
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
        // The face's own rise: over a kerb's edge the contact tilts, but there is no hill there.
        triangle.getNormal(face);
        if (face.y < 0) face.negate();
        ground = face.y >= cos - EPS ? [-face.x / face.y, -face.z / face.y] : [0, 0];
        push.set(0, depth / normal.y, 0);
      } else if (normal.y > EPS) {
        steep = normal.clone();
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
 * leaves the capsule wedged is tried again straight up or down, or a jump into a tight corner would hang there; if that
 * is wedged too the move ends.
 */
export function move(from: Vector3, delta: Vector3, world: SimWorld): Moved {
  const feet = from.clone();
  const n = Math.max(1, Math.ceil(delta.length() / (world.agent.radius_m / 2)));
  let touch = NOTHING;
  for (let i = 0; i < n; i++) {
    const next = feet.clone().addScaledVector(delta, 1 / n);
    let pushed = pushOut(next, world);
    if (!pushed.free && delta.y !== 0) {
      next.copy(feet).setY(feet.y + delta.y / n);
      pushed = pushOut(next, world);
    }
    if (!pushed.free) break;
    feet.copy(next);
    touch = pushed;
  }
  return { feet, ground: touch.ground, steep: touch.steep };
}

/**
 * Climbs a step: probes up by the step height, along `walk` plus one radius (a capsule meets a step's face a radius
 * before its feet are over the top) and down. If that lands on ground no higher than the step height, the feet rise
 * to it and move along `walk`, standing on the step's edge until they are over it.
 */
export function climb(feet: Vector3, walk: Vector3, world: SimWorld): Moved | undefined {
  const { step_height_m: stepHeight, radius_m: r } = world.agent;
  const up = move(feet, new Vector3(0, stepHeight, 0), world);
  const over = move(up.feet, walk.clone().setLength(walk.length() + r), world);
  const down = move(over.feet, new Vector3(0, feet.y - SNAP_M - over.feet.y, 0), world);
  const rise = down.feet.y - feet.y;
  if (down.ground === undefined || rise < -EPS || rise > stepHeight + EPS) return undefined;
  const lifted = move(feet, new Vector3(0, Math.max(rise, 0), 0), world);
  return { feet: move(lifted.feet, walk, world).feet, ground: down.ground, steep: undefined };
}

/** Whether a capsule `height` tall standing on `feet` overlaps nothing. */
export function fits(feet: Vector3, height: number, world: SimWorld): boolean {
  const { radius_m: r } = world.agent;
  segment.start.set(feet.x, feet.y + r, feet.z);
  segment.end.set(feet.x, feet.y + height - r, feet.z);
  reach.setFromPoints([segment.start, segment.end]).expandByScalar(r);
  return !world.collider.shapecast({
    intersectsBounds: (bounds) => bounds.intersectsBox(reach),
    intersectsTriangle: (t) => t.closestPointToSegment(segment) < r - OVERLAP_M,
  });
}

/** The world for a player who is only `height` tall now. */
export const lowered = (world: SimWorld, height: number): SimWorld =>
  height === world.agent.height_m
    ? world
    : { ...world, agent: { ...world.agent, height_m: height } };
