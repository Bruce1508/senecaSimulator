import type { Manifest, Vec3 } from "./contracts";

/**
 * One simulation step's input: held movement keys (each axis −1, 0 or 1) and the mouse-look change for this step,
 * in radians. A recording is a JSON array of these, one per step.
 */
export interface InputFrame {
  readonly forward: number;
  readonly right: number;
  readonly run: boolean;
  readonly yaw: number;
  readonly pitch: number;
}

/** The eye pose in the runtime frame. Yaw turns about +Y and 0 looks north (−Z); pitch is positive upward. */
export interface State {
  readonly position: Vec3;
  readonly yaw: number;
  readonly pitch: number;
}

export type SimWorld = Pick<Manifest, "bounds">;

/** Walk and run speeds, docs/ARCHITECTURE.md §6. */
export const WALK_MPS = 1.4;
export const RUN_MPS = 3.0;
const MAX_PITCH = Math.PI / 2 - 0.01;

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * Advances the pose by `dt` seconds. Pure and deterministic: no clock, randomness or DOM.
 * Until the capsule controller (M8) it moves along the view direction without collision, inside the world bounds.
 */
export function step(state: State, input: InputFrame, dt: number, world: SimWorld): State {
  const yaw = state.yaw + input.yaw;
  const pitch = clamp(state.pitch + input.pitch, -MAX_PITCH, MAX_PITCH);
  const keys = Math.hypot(input.forward, input.right);
  const scale = keys === 0 ? 0 : ((input.run ? RUN_MPS : WALK_MPS) * dt) / keys;
  const f = input.forward * scale;
  const r = input.right * scale;
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);
  const cosPitch = Math.cos(pitch);
  const [x, y, z] = state.position;
  const { min, max } = world.bounds;
  return {
    position: [
      clamp(x - sinYaw * cosPitch * f + cosYaw * r, min[0], max[0]),
      clamp(y + Math.sin(pitch) * f, min[1], max[1]),
      clamp(z - cosYaw * cosPitch * f - sinYaw * r, min[2], max[2]),
    ],
    yaw,
    pitch,
  };
}

const mix = (a: number, b: number, alpha: number): number => a + (b - a) * alpha;

/** The pose drawn `alpha` ∈ [0, 1) of the way from `previous` to `current` (at 1, rounding can overshoot `current`). */
export function interpolate(previous: State, current: State, alpha: number): State {
  const [px, py, pz] = previous.position;
  const [cx, cy, cz] = current.position;
  return {
    position: [mix(px, cx, alpha), mix(py, cy, alpha), mix(pz, cz, alpha)],
    yaw: mix(previous.yaw, current.yaw, alpha),
    pitch: mix(previous.pitch, current.pitch, alpha),
  };
}
