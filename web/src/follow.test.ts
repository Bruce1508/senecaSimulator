import { expect, test } from "vitest";
import type { SimWorld } from "./capsule";
import { FOLLOW, Follow } from "./follow";
import { DT, FixedStep } from "./loop";
import { type InputFrame, type State, step } from "./sim";
import { box, level, standing, syntheticWorld, wall } from "./testworld";

const ground = syntheticWorld(level(0, -200, 200, -200, 200));
const idle: InputFrame = { forward: 0, right: 0, run: false, yaw: 0, pitch: 0 };
const W = { ...idle, forward: 1 };
const S = { ...idle, forward: -1 };
const A = { ...idle, right: -1 };
const D = { ...idle, right: 1 };
const WD = { ...idle, forward: 1, right: 1 };
const running = (input: InputFrame): InputFrame => ({ ...input, run: true });
const RIGHT = -Math.PI / 2;

const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const heading = ({ vx, vz }: State) => Math.atan2(-vx, -vz);

class Walk {
  state: State = standing([0, 0, 0]);
  readonly follow = new Follow();
  readonly #world: SimWorld;

  constructor(world = ground) {
    this.#world = world;
  }

  /** The states of `seconds` of holding `input`. */
  hold(input: InputFrame, seconds: number, turns = true): State[] {
    return Array.from({ length: Math.round(seconds / DT) }, () => {
      this.state = step(
        this.state,
        this.follow.steer(input, this.state, DT, turns),
        DT,
        this.#world,
      );
      return this.state;
    });
  }
}

/** How much the view turned in each step, radians per second. */
const rates = (states: readonly State[]) =>
  states.slice(1).map((s, i) => (s.yaw - (states[i]?.yaw ?? s.yaw)) / DT);

test("a key held to the side runs straight, not in a circle, while the view swings behind it and rests", () => {
  for (const [input, way] of [
    [D, RIGHT],
    [A, -RIGHT],
    [WD, RIGHT / 2],
    [running(D), RIGHT],
  ] as const) {
    const walk = new Walk();
    const states = walk.hold(input, 5);
    for (const s of states)
      expect(Math.abs(wrap(heading(s) - way)), "the way bent with the view").toBeLessThan(1e-6);
    expect(Math.abs(wrap(walk.state.yaw - way)), "the view is not behind").toBeLessThan(2e-3);
    expect(
      rates(walk.hold(input, 1)).every((r) => r === 0),
      "the view does not rest",
    ).toBe(true);
  }
});

test("the view speeds up and slows down smoothly, within its limit, and never swings past", () => {
  for (const input of [D, WD, S, running(D), running(S)]) {
    const walk = new Walk();
    const turned = rates(walk.hold(input, 6)).map((r) => -r);
    expect(Math.min(...turned), "it swung back").toBeGreaterThanOrEqual(-1e-9);
    expect(Math.max(...turned)).toBeLessThanOrEqual(FOLLOW.run_max + 1e-9);
    const jolts = turned.slice(1).map((r, i) => Math.abs(r - (turned[i] ?? r)) / DT);
    expect(Math.max(...jolts), "radians per second squared").toBeLessThan(16);
  }
});

test("a run is followed sooner than a walk", () => {
  const at = (input: InputFrame) =>
    new Walk().hold(input, 5).findIndex((s) => Math.abs(s.yaw - RIGHT) < 0.1);
  expect(at(running(D))).toBeLessThan(0.8 * at(D));
});

test("tapping a side key steers a little each time, and the view does not swing back after it", () => {
  const walk = new Walk();
  walk.hold(W, 1);
  for (let tap = 0; tap < 4; tap++) {
    const before = walk.state.yaw;
    const states = [...walk.hold(WD, 0.25), ...walk.hold(W, 0.6)];
    expect(Math.max(...rates(states)), "it swung back").toBeLessThanOrEqual(1e-9);
    expect(before - walk.state.yaw).toBeGreaterThan(0.03);
    expect(before - walk.state.yaw).toBeLessThan(-RIGHT / 2);
  }
  walk.hold(W, 1.5);
  expect(Math.abs(wrap(heading(walk.state) - walk.state.yaw))).toBeLessThan(5e-3);
});

test("a player standing still, or pushing at a wall, is not turned", () => {
  const still = new Walk();
  still.hold(idle, 3);
  expect(still.state.yaw).toBe(0);
  expect(still.follow.steer(idle, still.state, DT)).toBe(idle);

  const walled = new Walk(
    syntheticWorld(level(0, -20, 20, -20, 20), wall(0.32, -20, 0.32, 20, 0, 3)),
  );
  walled.hold(D, 3);
  expect(Math.abs(walled.state.yaw)).toBeLessThan(0.02);
});

test("letting go of the keys brings a turning view to rest within a few tenths of a second", () => {
  const walk = new Walk();
  walk.hold(D, 0.7);
  const from = walk.state.yaw;
  const states = walk.hold(idle, 1.6);
  expect(Math.abs(walk.state.yaw - from)).toBeLessThan(0.35);
  expect(rates(states.slice(-20)).every((r) => r === 0)).toBe(true);
});

test("a step back leaves the view; going on back brings it round one way, and the player runs on straight", () => {
  const short = new Walk();
  short.hold(S, FOLLOW.back_s);
  short.hold(idle, 1);
  expect(short.state.yaw).toBe(0);

  const long = new Walk();
  long.hold(W, 1);
  const states = long.hold(S, 6);
  const later = states.slice(30);
  for (const s of later) expect(Math.abs(wrap(heading(s) - Math.PI))).toBeLessThan(1e-6);
  expect(Math.abs(wrap(long.state.yaw - Math.PI))).toBeLessThan(2e-3);
  const signs = new Set(
    rates(states)
      .filter((r) => r !== 0)
      .map(Math.sign),
  );
  expect(signs.size, "it changed its mind on the way round").toBe(1);
});

test("the mouse takes the view at once, bends the way with it, and gets it to itself until it has rested", () => {
  const walk = new Walk();
  walk.hold(D, 0.8);
  const before = walk.state;
  const turning = Math.abs(rates(walk.hold(D, 0.1))[0] ?? 0);
  expect(turning, "the view is turning by itself").toBeGreaterThan(0.3);
  const from = walk.state.yaw;
  const way = heading(walk.state);
  walk.hold({ ...D, yaw: 0.02 }, 0.5);
  expect(walk.state.yaw - from, "nothing is added to the hand").toBeCloseTo(0.6, 9);
  walk.hold({ ...D, pitch: 0.001 }, 0.2);
  const left = walk.state.yaw;
  walk.hold(D, FOLLOW.rest_s - 0.05);
  expect(walk.state.yaw).toBe(left);
  expect(wrap(heading(walk.state) - way), "the way bent by the hand's turn").toBeCloseTo(0.6, 2);
  expect(before.yaw).not.toBe(left);

  const resumed = rates(walk.hold(D, 4));
  const jolts = resumed.slice(1).map((r, i) => Math.abs(r - (resumed[i] ?? r)) / DT);
  expect(Math.max(...jolts), "it takes the view back gently").toBeLessThan(6);
  expect(Math.abs(wrap(walk.state.yaw - heading(walk.state)))).toBeLessThan(5e-3);
});

test("a vault in the middle of a turn goes over and on the same way, and the view still gets behind", () => {
  const world = syntheticWorld(level(0, -20, 60, -20, 20), box([5, 0, -10], [5.4, 0.9, 10]));
  const walk = new Walk(world);
  while (walk.state.position[0] < 4) walk.hold(running(D), DT);
  expect(walk.state.yaw).toBeGreaterThan(RIGHT * 0.95);
  const over = walk.hold({ ...running(D), jump: true, hold: true }, DT);
  expect(over.at(-1)?.traverse?.kind).toBe("vault");
  const states = walk.hold(running(D), 3);
  expect(walk.state.position[0]).toBeGreaterThan(10);
  expect(Math.max(...states.map((s) => Math.abs(s.position[2])))).toBeLessThan(1e-3);
  expect(Math.abs(walk.state.yaw - RIGHT)).toBeLessThan(5e-3);
});

test("walking ahead with the mouse is what it was without following, to the last bit", () => {
  const follow = new Follow();
  let state = standing([0, 0, 0]);
  let plain = state;
  for (let i = 0; i < 300; i++) {
    const input = { ...running(W), yaw: i % 7 === 0 ? 0.013 : 0, jump: i === 90 };
    state = step(state, follow.steer(input, state, DT), DT, ground);
    plain = step(plain, input, DT, ground);
  }
  expect(state).toEqual(plain);
});

test("30, 60, 120 and uneven frames all walk and turn the same", () => {
  const at = (frames: () => number) => {
    const follow = new Follow();
    const loop = new FixedStep(standing([0, 0, 0]));
    let steps = 0;
    while (steps < 400)
      loop.advance(frames(), (state) => {
        const input = steps < 60 ? W : steps < 200 ? running(D) : steps < 300 ? S : WD;
        if (steps >= 400) return state;
        steps++;
        return step(state, follow.steer(input, state, DT), DT, ground);
      });
    return loop.current;
  };
  const usual = at(() => 1 / 60);
  let n = 0;
  for (const frames of [() => 1 / 30, () => 1 / 120, () => (n++ % 3) / 50 + 0.004])
    expect(at(frames)).toEqual(usual);
});

test("whatever is pressed, the way only changes with the keys or the mouse, and the view turns within its limits", () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const axis = () => Math.floor(random() * 3) - 1;
  for (let run = 0; run < 40; run++) {
    const walk = new Walk();
    for (let press = 0; press < 12; press++) {
      const input = { ...idle, forward: axis(), right: axis(), run: random() < 0.5 };
      const keyed = input.forward !== 0 || input.right !== 0;
      let way: number | undefined;
      for (let i = 0; i < 10 + random() * 90; i++) {
        const before = walk.state;
        const frame = walk.follow.steer(input, before, DT);
        const turn = frame.yaw;
        expect(Math.abs(turn) / DT).toBeLessThanOrEqual(FOLLOW.run_max + 1e-9);
        if (keyed) {
          const now = before.yaw + turn + Math.atan2(-frame.right, frame.forward);
          way ??= now;
          expect(Math.abs(wrap(now - way)), "the way fed on the view").toBeLessThan(1e-6);
        }
        walk.state = step(before, frame, DT, ground);
      }
    }
  }
});

test("a key held into the eye's own view keeps its way there, and the next key is the player's own again", () => {
  for (const seconds of [0.9, 4]) {
    const walk = new Walk();
    walk.hold(D, seconds);
    const { yaw } = walk.state;
    for (const s of walk.hold(D, 1, false)) {
      expect(Math.abs(wrap(heading(s) - RIGHT)), "the way jumped with the view").toBeLessThan(1e-6);
      expect(s.yaw, "the eye's own view turned by itself").toBe(yaw);
    }
    expect(walk.follow.steer(W, walk.state, DT, false)).toBe(W);
    expect(walk.follow.steer(D, walk.state, DT, false)).toBe(D);
  }
});

test("following makes no garbage: each step's frame is the same object", () => {
  const follow = new Follow();
  let state = standing([0, 0, 0]);
  const frames = new Set<InputFrame>();
  for (let i = 0; i < 120; i++) {
    const frame = follow.steer(D, state, DT);
    if (frame !== D) frames.add(frame);
    state = step(state, frame, DT, ground);
  }
  expect(frames.size).toBe(1);
});
