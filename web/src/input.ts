import type { InputFrame } from "./sim";

const FORWARD = ["KeyW", "ArrowUp"];
const BACK = ["KeyS", "ArrowDown"];
const LEFT = ["KeyA", "ArrowLeft"];
const RIGHT = ["KeyD", "ArrowRight"];
const RUN = ["ShiftLeft", "ShiftRight"];
const JUMP = "Space";
/** Changes the pace without Shift between a walk and a jog. */
const PACE = "KeyR";
/** Crouches, and stands up again; so do a jump and a run. */
const CROUCH = "KeyX";

/** Radians of look per pixel of mouse movement. */
export const LOOK_RAD_PER_PX = 0.002;

/** Collects keyboard and mouse events between steps and hands each step one InputFrame. */
export class Input {
  readonly #held = new Set<string>();
  #yaw = 0;
  #pitch = 0;
  #jump = false;
  #jog = false;
  #crouch = false;

  /** A `KeyboardEvent.code` going down or up. */
  key(code: string, down: boolean): void {
    if (down && !this.#held.has(code)) {
      if (code === JUMP) this.#jump = true;
      if (code === PACE) this.#jog = !this.#jog;
      if (code === CROUCH) this.#crouch = !this.#crouch;
      if (code === JUMP || RUN.includes(code)) this.#crouch = false;
    }
    if (down) this.#held.add(code);
    else this.#held.delete(code);
  }

  /** Mouse movement in pixels: right turns right, down looks down. */
  look(dx: number, dy: number): void {
    this.#yaw -= dx * LOOK_RAD_PER_PX;
    this.#pitch -= dy * LOOK_RAD_PER_PX;
  }

  /** Forgets held keys and pending look but not the pace or a crouch, for when the page loses focus or the mouse is released. */
  clear(): void {
    this.#held.clear();
    this.#yaw = 0;
    this.#pitch = 0;
    this.#jump = false;
  }

  /**
   * Held keys apply to every step. The mouse movement and a jump pressed since the last sample go to this step only,
   * so a frame that runs several steps turns the view once and jumps once.
   */
  sample(): InputFrame {
    const any = (codes: readonly string[]) => codes.some((c) => this.#held.has(c));
    const frame: InputFrame = {
      forward: Number(any(FORWARD)) - Number(any(BACK)),
      right: Number(any(RIGHT)) - Number(any(LEFT)),
      run: any(RUN),
      yaw: this.#yaw,
      pitch: this.#pitch,
      ...(this.#jump ? { jump: true } : {}),
      ...(this.#held.has(JUMP) ? { hold: true } : {}),
      ...(this.#jog ? { jog: true } : {}),
      ...(this.#crouch ? { crouch: true } : {}),
    };
    this.#yaw = 0;
    this.#pitch = 0;
    this.#jump = false;
    return frame;
  }
}
