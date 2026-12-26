import { DoubleSide, type PerspectiveCamera, Ray, Vector3 } from "three";
import type { MeshBVH } from "three-mesh-bvh";

/** How far behind the player the camera may sit, metres; a scroll in past the least goes to first person. */
export const MIN_DISTANCE_M = 1.4;
export const MAX_DISTANCE_M = 6;
const DEFAULT_DISTANCE_M = 4.2;
/** One wheel notch (100 px) scales the distance by this. */
const ZOOM_PER_NOTCH = 1.15;
/** Room kept between the camera and any wall: more than the near plane's corners reach. */
export const CLEARANCE_M = 0.2;
/** The camera looks past this side of the head, so the figure does not cover what is ahead. */
const SHOULDER_M = 0.38;
const RISE_M = 0.22;
/** What is in the way and narrower than this does not pull the camera in. */
const POST_M = 0.45;
/** In third person the view tips down by this, radians, to show the feet and the ground ahead. */
const TILT = 0.15;
const MAX_PITCH = Math.PI / 2 - 0.01;
/** Seconds to glide between first and third person. */
const SWITCH_S = 0.35;
/** The avatar is hidden while the camera is nearer the eye than this: its head would fill the view, or show its inside. */
export const HIDE_WITHIN_M = 0.8;
/** A change of level faster than this in a frame is a teleport, which the camera does not glide through. */
const JUMP_CUT_M = 1.5;
/** A view that turns by itself looks this many seconds ahead of its turn for a wall, and comes in for it at this speed. */
const AHEAD_S = 0.28;
const AHEAD_MPS = 14;

export interface View {
  /** The eye's place, and the look the camera shares in both views. */
  readonly eye: Vector3;
  readonly yaw: number;
  readonly pitch: number;
  /** How fast the view turns by itself (follow.ts), radians per second; none if left out. */
  readonly drift?: number;
}

const UP = new Vector3(0, 1, 0);
const swept = new Vector3();
const ray = new Ray();
const side = new Vector3();
const up = new Vector3();
const from = new Vector3();

/**
 * How far a ball of CLEARANCE_M gets from `origin` along unit `dir`, at most `distance`: the nearest of a centre ray and
 * four around it, less the clearance. Both faces of a wall stop it.
 */
export function clearance(
  collider: MeshBVH,
  origin: Vector3,
  dir: Vector3,
  distance: number,
): number {
  let free = distance;
  for (const offset of around(dir)) {
    ray.set(from.copy(origin).add(offset), dir);
    const hit = collider.raycastFirst(ray, DoubleSide, 0, distance + CLEARANCE_M);
    if (hit !== null) free = Math.min(free, hit.distance - CLEARANCE_M);
  }
  return Math.max(0, free);
}

/** The five lines that make a ball of CLEARANCE_M swept along unit `dir`, as offsets from its centre's. */
function around(dir: Vector3): Vector3[] {
  side.set(-dir.z, 0, dir.x);
  if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
  side.normalize().multiplyScalar(CLEARANCE_M * 0.9);
  up.crossVectors(side, dir);
  return [new Vector3(), side.clone(), side.clone().negate(), up.clone(), up.clone().negate()];
}

/** Whether what has its surface at `point` goes on for POST_M to a side or behind: a wall, a roof or the ground, and not a post or a trunk. */
function wide(collider: MeshBVH, point: Vector3, normal: Vector3): boolean {
  const flat = Math.abs(normal.y) > Math.SQRT1_2;
  const inward = normal.clone().negate();
  ray.set(from.copy(point).addScaledVector(inward, 1e-3), inward);
  // The end of a wall is no wider than a post, but the wall goes on behind it.
  if (!flat && collider.raycastFirst(ray, DoubleSide, 0, POST_M) === null) return true;
  const level = flat ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  const along = level.cross(normal).normalize();
  const ways = flat ? [along, along.clone().cross(normal)] : [along];
  return ways.some((way) =>
    [-POST_M, POST_M].some((aside) => {
      from.copy(point).addScaledVector(way, aside).addScaledVector(normal, CLEARANCE_M);
      ray.set(from, inward);
      return collider.raycastFirst(ray, DoubleSide, 0, 2 * CLEARANCE_M) !== null;
    }),
  );
}

/** Whether all that is in the way of the camera along unit `dir` is posts and trunks. */
function onlyPosts(collider: MeshBVH, origin: Vector3, dir: Vector3, distance: number): boolean {
  return around(dir).every((offset) => {
    const line = new Ray(origin.clone().add(offset), dir);
    return collider
      .raycast(line, DoubleSide, 0, distance + CLEARANCE_M)
      .every(({ point, face }) => face != null && !wide(collider, point, face.normal));
  });
}

/** In at once, as a frame behind a wall shows its inside; out slowly, so passing a post does not pump the view. */
const ease = (now: number, free: number, share: number): number =>
  free < now ? free : now + (free - now) * share;

/**
 * The player's camera: at the eye in first person, over the right shoulder in third. Both share the simulated look, so
 * a switch glides back along the view without turning away from it. In third person nothing wider
 * than a post comes between the camera and the player: a wall pulls it in at once, and it eases back out.
 */
export class PlayerCamera {
  /** Whether the player asked for third person. */
  third: boolean;
  #distance = DEFAULT_DISTANCE_M;
  /** 0 at the eye, 1 in third person. */
  #blend: number;
  #reach = Number.POSITIVE_INFINITY;
  #shoulder = Number.POSITIVE_INFINITY;
  #eyeY: number | undefined;
  readonly #instant: boolean;
  /** How far the camera is from the eye. */
  #away = 0;

  /** `instant` cuts between the views instead of gliding, for visitors who prefer reduced motion. */
  constructor(third: boolean, instant = false) {
    this.third = third;
    this.#blend = third ? 1 : 0;
    this.#instant = instant;
  }

  get showsAvatar(): boolean {
    return this.#away > HIDE_WITHIN_M;
  }

  get distance(): number {
    return this.#distance;
  }

  toggle(): void {
    this.third = !this.third;
  }

  /** A wheel turn in pixels: in through the least distance is first person, and out of it is third again. */
  zoom(pixels: number): void {
    if (!this.third) {
      if (pixels <= 0) return;
      this.third = true;
      this.#distance = MIN_DISTANCE_M;
      return;
    }
    const wanted = this.#distance * ZOOM_PER_NOTCH ** (pixels / 100);
    if (wanted < MIN_DISTANCE_M && this.#distance === MIN_DISTANCE_M) this.third = false;
    this.#distance = Math.min(MAX_DISTANCE_M, Math.max(MIN_DISTANCE_M, wanted));
  }

  /** Forgets where the camera was, as after a teleport. */
  reset(): void {
    this.#eyeY = undefined;
    this.#blend = this.third ? 1 : 0;
    this.#reach = Number.POSITIVE_INFINITY;
    this.#shoulder = Number.POSITIVE_INFINITY;
  }

  update(camera: PerspectiveCamera, view: View, collider: MeshBVH, dt: number): void {
    const step = this.#instant ? 1 : dt / SWITCH_S;
    this.#blend = Math.min(1, Math.max(0, this.#blend + (this.third ? step : -step)));
    const glide = this.#blend * this.#blend * (3 - 2 * this.#blend);
    camera.rotation.set(Math.max(-MAX_PITCH, view.pitch - TILT * glide), view.yaw, 0, "YXZ");
    if (this.#blend === 0) {
      camera.position.copy(view.eye);
      this.#away = 0;
      this.reset();
      return;
    }
    // Stairs lift the eye a step at a time; seen from behind, that would shake the whole view.
    const y = view.eye.y;
    if (this.#eyeY === undefined || Math.abs(y - this.#eyeY) > JUMP_CUT_M) this.#eyeY = y;
    else this.#eyeY += (y - this.#eyeY) * (1 - Math.exp(-14 * dt));
    // While gliding between the views the glide itself is the easing.
    const share = this.#blend < 1 ? 1 : 1 - Math.exp(-5 * dt);

    const pivot = view.eye.clone().setY(y + (this.#eyeY - y) * glide);
    const right = new Vector3(Math.cos(view.yaw), 0, -Math.sin(view.yaw));
    this.#shoulder = ease(
      this.#shoulder,
      clearance(collider, pivot, right, SHOULDER_M * glide),
      share,
    );
    const back = new Vector3(0, 0, 1).applyEuler(camera.rotation);
    const over = pivot.clone();
    /** The free way back from over `near` of the shoulder's offset, up to `limit`. */
    const behind = (near: number, limit: number): number => {
      over.copy(pivot).addScaledVector(right, this.#shoulder * near);
      over.y += clearance(collider, over, new Vector3(0, 1, 0), RISE_M * glide * near);
      return clearance(collider, over, back, limit);
    };
    const limit = this.#distance * glide;
    let free = behind(1, limit);
    if (free < limit && onlyPosts(collider, over, back, limit)) {
      // Pulled in by every trunk and post, the view would jump at each one passed. One the camera itself would be in
      // moves it only slowly: running past, it is behind again before that shows.
      const end = from.copy(over).addScaledVector(back, limit);
      const inside = (collider.closestPointToPoint(end)?.distance ?? limit) < CLEARANCE_M;
      const now = Math.min(this.#reach, limit);
      free = inside ? now + (free - now) * (1 - Math.exp(-3 * dt)) : limit;
    }
    const { drift = 0 } = view;
    if (drift !== 0) {
      // A turn of the hand meets a wall unannounced, but this one is known beforehand, so the wall need not cut it short.
      swept.copy(back).applyAxisAngle(UP, drift * AHEAD_S);
      ray.set(over, swept);
      const hit = collider.raycastFirst(ray, DoubleSide, 0, limit + CLEARANCE_M);
      const ahead = hit === null ? limit : Math.max(0, hit.distance - CLEARANCE_M);
      if (ahead < free && !onlyPosts(collider, over, swept, limit)) {
        const now = Math.min(this.#reach, limit);
        free = Math.min(free, Math.max(ahead, now - AHEAD_MPS * dt));
      }
    }
    this.#reach = ease(this.#reach, free, share);
    // Squeezed in, the camera also comes in from the side, or the figure would slide out of the view's edge.
    const near = Math.min(1, this.#reach / (MIN_DISTANCE_M * glide));
    if (near < 1) this.#reach = behind(near, this.#reach);
    camera.position.copy(over).addScaledVector(back, this.#reach);
    this.#away = camera.position.distanceTo(view.eye);
  }
}
