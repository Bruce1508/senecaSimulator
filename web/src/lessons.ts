import type { InputFrame } from "./sim";

/** The first controls a player is shown. */
export type Lesson = "move" | "look" | "run";

/** How much use shows that a control is known: metres walked or run, radians looked round. */
const ENOUGH: Readonly<Record<Lesson, number>> = { move: 3, look: 0.6, run: 4 };

/** A hint that is never used leaves after this many steps of play: a minute. */
const HINT_STEPS = 3600;

/** Which of the first controls the player has put to use, so that each hint can leave once it is not needed. */
export class Lessons {
  readonly #used: Record<Lesson, number> = { move: 0, look: 0, run: 0 };
  #learned = "";
  #steps = 0;

  /** The lessons learned, separated by spaces. */
  get learned(): string {
    return this.#learned;
  }

  /** Whether the hints have been shown for long enough. */
  get over(): boolean {
    return this.#steps >= HINT_STEPS;
  }

  /** Counts a step that moved the player `moved_m` metres over the ground. */
  practise({ forward, right, run, yaw, pitch }: InputFrame, moved_m: number): void {
    this.#steps++;
    const walks = forward !== 0 || right !== 0;
    this.#use("look", Math.abs(yaw) + Math.abs(pitch));
    if (walks) this.#use(run ? "run" : "move", moved_m);
    if (walks && run) this.#use("move", moved_m);
  }

  #use(lesson: Lesson, amount: number): void {
    const before = this.#used[lesson];
    this.#used[lesson] = before + amount;
    if (before < ENOUGH[lesson] && this.#used[lesson] >= ENOUGH[lesson])
      this.#learned = `${this.#learned} ${lesson}`.trim();
  }
}
