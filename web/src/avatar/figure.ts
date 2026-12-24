import { DoubleSide, Ray, Vector3 } from "three";
import type { MeshBVH } from "three-mesh-bvh";
import { Animator, MAX_STEP_S, type Motion, type Probe } from "./animate";
import type { Appearance } from "./appearance";
import type { Avatar } from "./build";

/** What the creator shows the figure doing on the spot, by its speed in m/s. */
export const POSES = { stand: 0, walk: 1.4, run: 6 } as const;
export type Pose = keyof typeof POSES;

const DOWN = new Vector3(0, -1, 0);
const ray = new Ray();

/** The ground under a point on the collision mesh, whichever way its triangles wind. */
export const groundProbe =
  (collider: MeshBVH): Probe =>
  (x, z, fromY, depth) => {
    ray.origin.set(x, fromY, z);
    ray.direction.copy(DOWN);
    const hit = collider.raycastFirst(ray, DoubleSide, 0, depth);
    if (!hit?.face) return undefined;
    const normal = hit.face.normal.clone();
    if (normal.y < 0) normal.negate();
    return { y: hit.point.y, normal };
  };

const LEVEL: Probe = () => ({ y: 0, normal: new Vector3(0, 1, 0) });
/** After the player stops, the feet, springs and turns settle within this many seconds. */
const SETTLE_S = 2;

/**
 * The player's avatar as the page draws it: follows the simulated player over the collision mesh, or shows a pose on
 * the spot for the creator. It only reads the simulation.
 */
export class Figure {
  readonly avatar: Avatar;
  readonly #probe: Probe;
  readonly #idles: boolean;
  #walker: Animator;
  #poser: Animator;
  readonly #posed = new Vector3();
  readonly #last = new Vector3();
  #lastYaw = 0;
  #still = 0;

  /** `idles` false keeps a standing figure motionless, for visitors who prefer reduced motion. */
  constructor(avatar: Avatar, collider: MeshBVH, idles: boolean) {
    this.avatar = avatar;
    this.#probe = groundProbe(collider);
    this.#idles = idles;
    this.#walker = this.#animator(this.#probe);
    this.#poser = this.#animator(LEVEL);
  }

  #animator(probe: Probe): Animator {
    return new Animator(this.avatar.rig, this.avatar.group, probe, this.#idles);
  }

  /** Whether the figure still moves with nobody touching the controls, so the page must keep drawing. */
  get moves(): boolean {
    return this.#idles || this.#still < SETTLE_S;
  }

  /** Shows `look`; a new body brings a new skeleton, which the animation picks up. */
  async wear(look: Appearance): Promise<void> {
    const { rig } = this.avatar;
    await this.avatar.apply(look);
    this.#still = 0;
    if (this.avatar.rig === rig) return;
    this.#walker = this.#animator(this.#probe);
    this.#poser = this.#animator(LEVEL);
  }

  follow(motion: Motion, elapsed: number): void {
    const same = motion.feet.equals(this.#last) && motion.yaw === this.#lastYaw;
    this.#still = same && motion.grounded ? this.#still + Math.min(elapsed, MAX_STEP_S) : 0;
    this.#last.copy(motion.feet);
    this.#lastYaw = motion.yaw;
    this.#walker.update(motion, elapsed);
  }

  /** Stands the figure at `feet` facing the way of `yaw`, doing `pose` without leaving the spot. */
  show(pose: Pose, feet: Vector3, yaw: number, elapsed: number): void {
    const dt = Math.min(elapsed, MAX_STEP_S);
    this.#posed.x -= Math.sin(yaw) * POSES[pose] * dt;
    this.#posed.z -= Math.cos(yaw) * POSES[pose] * dt;
    this.#poser.update({ feet: this.#posed, yaw, pitch: 0, grounded: true }, dt);
    this.avatar.group.position.add(feet).sub(this.#posed);
  }

  /** Forgets the pose and takes up the player again where it stands. */
  resume(motion: Motion): void {
    this.#walker.reset(motion);
    this.#still = 0;
  }
}
