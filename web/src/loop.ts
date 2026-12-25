/** The fixed simulation step, 60 Hz. */
export const DT = 1 / 60;
/** The most steps one frame may run. Time beyond that is dropped, so a stalled tab does not fast-forward. */
export const MAX_STEPS = 5;

/** Runs a step function at the fixed rate over variable frame times and keeps the last two states to interpolate. */
export class FixedStep<S> {
  #previous: S;
  #current: S;
  #acc = 0;
  #dropped = 0;

  constructor(state: S) {
    this.#previous = state;
    this.#current = state;
  }

  get previous(): S {
    return this.#previous;
  }

  get current(): S {
    return this.#current;
  }

  /** Seconds dropped since the start, beyond the most steps a frame may run. */
  get dropped(): number {
    return this.#dropped;
  }

  /** Adds one frame's elapsed seconds, runs at most MAX_STEPS steps, and returns alpha = acc / DT in [0, 1). */
  advance(elapsed: number, step: (state: S) => S): number {
    this.#acc += Math.max(0, elapsed);
    for (let n = 0; n < MAX_STEPS && this.#acc >= DT; n++) {
      this.#previous = this.#current;
      this.#current = step(this.#current);
      this.#acc -= DT;
    }
    const kept = this.#acc % DT;
    this.#dropped += this.#acc - kept;
    this.#acc = kept;
    return this.#acc / DT;
  }
}

/** Calls `frame` on every animation frame with the seconds since the last one. The page's only frame callback. */
export function start(frame: (elapsed: number) => void): void {
  let last: number | undefined;
  const tick = (now: number) => {
    frame(last === undefined ? 0 : (now - last) / 1000);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
