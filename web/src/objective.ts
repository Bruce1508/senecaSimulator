import type { SimWorld } from "./capsule";
import type { Agent, Gameplay, Vec3 } from "./contracts";
import { feet } from "./route";
import { type InputFrame, type State, step } from "./sim";

/**
 * The player on the objective "Walk to the CITE building" (docs/PRODUCT.md): the steps run so far, the feet's
 * distance to the goal, and the step on which that distance first came within the gameplay block's arrival_m. Time
 * is counted in fixed steps, so it depends on neither the frame rate nor the clock.
 */
export interface Play {
  readonly player: State;
  readonly steps: number;
  readonly distance_m: number;
  readonly arrived_step?: number;
}

/** The straight-line distance from the feet of `player` to `goal`. */
export const toGoal = (player: State, agent: Agent, goal: Vec3): number => {
  const [x, y, z] = feet(player, agent);
  return Math.hypot(x - goal[0], y - goal[1], z - goal[2]);
};

/** Play from `player` after `steps` steps; a world without gameplay has no goal, so its distance is infinite. */
export const begin = (
  player: State,
  agent: Agent,
  gameplay: Gameplay | undefined,
  steps = 0,
  arrived_step?: number,
): Play => ({
  player,
  steps,
  distance_m: gameplay === undefined ? Infinity : toGoal(player, agent, gameplay.goal.position),
  ...(arrived_step === undefined ? {} : { arrived_step }),
});

/**
 * One fixed step of play: `step` moves the player, then the arrival is decided on the new state. Pure like `step`,
 * so a replay arrives on the same step everywhere. The arrival latches; the player may walk on.
 */
export function play(
  state: Play,
  input: InputFrame,
  dt: number,
  world: SimWorld,
  gameplay: Gameplay | undefined,
): Play {
  const next = begin(
    step(state.player, input, dt, world),
    world.agent,
    gameplay,
    state.steps + 1,
    state.arrived_step,
  );
  const arrival = gameplay?.arrival_m;
  if (next.arrived_step !== undefined || arrival === undefined || next.distance_m > arrival)
    return next;
  return { ...next, arrived_step: next.steps };
}

/**
 * A distance for the HUD: whole metres from 10 m, tenths below, so the last metres before arrival read clearly.
 * Tenths round up, so "2.0 m" never shows while the player is still outside a 2 m arrival radius.
 */
export const formatDistance = (m: number): string =>
  m >= 10 ? `${Math.round(m)} m` : `${(Math.ceil(m * 10) / 10).toFixed(1)} m`;

/** `steps` fixed steps as minutes, seconds and hundredths, e.g. 3,902 steps → "1:05.03". */
export function formatTime(steps: number, dt: number): string {
  const hundredths = Math.round(steps * dt * 100);
  const seconds = Math.floor(hundredths / 100) % 60;
  const minutes = Math.floor(hundredths / 6000);
  return `${minutes}:${String(seconds).padStart(2, "0")}.${String(hundredths % 100).padStart(2, "0")}`;
}
