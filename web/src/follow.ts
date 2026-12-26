import { type InputFrame, RUN_MPS, type State, WALK_MPS } from "./sim";

/** Everything that tunes how the view turns to follow the player: angles in radians, times in seconds. */
export const FOLLOW = {
  /** How eagerly the view closes on the way the player goes, per second, at a walk and at a run. */
  walk_per_s: 2.6,
  run_per_s: 3.6,
  /** The fastest it turns, at a walk and at a run. */
  walk_max: 1.6,
  run_max: 2.3,
  /** The speeds along the way the keys point between which following fades in: nobody standing or held by a wall is turned. */
  still_mps: 0.4,
  moving_mps: 1.5,
  /** After the mouse or trackpad last turned the view it stays put for this long, and then takes this long to follow in full. */
  rest_s: 0.9,
  resume_s: 0.8,
  /** Going further off the view than this is coming back towards the camera: a step back for this long does not turn it. */
  back: 2.1,
  back_s: 0.55,
  /** The most its turning speeds up, radians per second squared, so that a key does not jerk it round. */
  start: 5.5,
} as const;

/** Nearer the way than this and turning slower than this, the view comes to rest on it. */
const THERE = 1e-3;
const RESTING_PER_S = 5e-3;
/** So near to straight back, the view goes on the way round it has begun. */
const OPPOSITE = Math.PI - 0.35;

const wrap = (angle: number): number => angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI));

const clamp = (value: number, most: number): number => Math.min(most, Math.max(-most, value));

/** 0 up to `from`, 1 past `to`, and smooth between them. */
const fade = (value: number, from: number, to: number): number => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * Turns the view behind the player who walks with the keys alone, by adding a look to each step's input.
 *
 * The keys point relative to the view, so a view that turns after the player would turn the player too, and a key held
 * to the side would run a circle. The way is therefore fixed in the world when a key goes down or up, and stays while
 * the view swings behind it; only the mouse bends it. It runs in the fixed step, so the frame rate does not change it.
 */
export class Follow {
  /** From the view to the direction the held keys are relative to: 0 until the view turns by itself. */
  #offset = 0;
  #rate = 0;
  #forward = 0;
  #right = 0;
  /** Seconds since the mouse turned the view, and seconds the player has moved the way the keys point now. */
  #quiet = Number.POSITIVE_INFINITY;
  #under = 0;
  #back = false;
  /** Handed out again every step, so that following makes no garbage. */
  readonly #frame = {
    forward: 0,
    right: 0,
    run: false,
    yaw: 0,
    pitch: 0,
    jump: false,
    hold: false,
    jog: false,
    crouch: false,
  };

  /** How fast the view turns by itself, radians per second. */
  get rate(): number {
    return this.#rate;
  }

  /** Leaves the view and the way to the player's hands again. */
  reset(): void {
    this.#offset = 0;
    this.#rate = 0;
    this.#forward = 0;
    this.#right = 0;
    this.#quiet = Number.POSITIVE_INFINITY;
  }

  /**
   * The input of the step after `state`, with the view's own turn in it; valid until the next call. Without `turns` the view
   * stays, but it still keeps the way of the keys that were held when it stopped turning, until one of them changes.
   */
  steer(input: InputFrame, state: State, dt: number, turns = true): InputFrame {
    const { forward, right } = input;
    const { vx, vz } = state;
    const share = (Math.hypot(vx, vz) - WALK_MPS) / (RUN_MPS - WALK_MPS);
    const pace = Math.min(1, Math.max(0, share));
    const per_s = FOLLOW.walk_per_s + (FOLLOW.run_per_s - FOLLOW.walk_per_s) * pace;
    const manual = input.yaw !== 0 || input.pitch !== 0;
    if (manual || !turns) this.#rate = 0;
    this.#quiet = manual ? 0 : this.#quiet + dt;

    const keys = forward !== 0 || right !== 0;
    const pressed = Math.atan2(-right, forward);
    if (forward !== this.#forward || right !== this.#right) {
      this.#forward = forward;
      this.#right = right;
      // A turning view needs this far to stop: the way is the one it stops at, or it would swing past and come back.
      this.#offset = keys ? this.#rate / per_s : 0;
      this.#under = 0;
      this.#back = Math.abs(wrap(this.#offset + pressed)) > FOLLOW.back;
    }

    let off = 0;
    let eager = 0;
    if (keys && !manual && turns) {
      off = wrap(this.#offset + pressed);
      if (Math.abs(off) > OPPOSITE && off * this.#rate < 0) off -= Math.sign(off) * 2 * Math.PI;
      const way = state.yaw + off;
      const along = -Math.sin(way) * vx - Math.cos(way) * vz;
      if (along > FOLLOW.still_mps) this.#under += dt;
      if (!this.#back || this.#under > FOLLOW.back_s)
        eager =
          fade(along, FOLLOW.still_mps, FOLLOW.moving_mps) *
          fade(this.#quiet, FOLLOW.rest_s, FOLLOW.rest_s + FOLLOW.resume_s);
    }
    // A critically damped spring, the softer the less eager: it speeds up and slows down smoothly and never swings past.
    const max = FOLLOW.walk_max + (FOLLOW.run_max - FOLLOW.walk_max) * pace;
    let rate = (this.#rate + eager * per_s * per_s * off * dt) / (1 + 2 * per_s * dt);
    if (Math.abs(rate) > Math.abs(this.#rate))
      rate = this.#rate + clamp(rate - this.#rate, FOLLOW.start * dt);
    this.#rate = clamp(rate, max);
    if (Math.abs(this.#rate) < RESTING_PER_S && (eager === 0 || Math.abs(off) < THERE))
      this.#rate = 0;
    const turn = this.#rate * dt;
    if (keys) this.#offset = wrap(this.#offset - turn);
    if (turn === 0 && this.#offset === 0) return input;

    const sin = Math.sin(this.#offset);
    const cos = Math.cos(this.#offset);
    const frame = this.#frame;
    frame.forward = forward * cos + right * sin;
    frame.right = right * cos - forward * sin;
    frame.run = input.run;
    frame.yaw = input.yaw + turn;
    frame.pitch = input.pitch;
    frame.jump = input.jump === true;
    frame.hold = input.hold === true;
    frame.jog = input.jog === true;
    frame.crouch = input.crouch === true;
    return frame;
  }
}
