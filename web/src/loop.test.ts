import { afterEach, expect, test, vi } from "vitest";
import type { SimWorld } from "./capsule";
import { Input, LOOK_RAD_PER_PX } from "./input";
import { DT, FixedStep, MAX_STEPS } from "./loop";
import { atRest, type InputFrame, interpolate, type State, step } from "./sim";
import { level, standing, syntheticWorld } from "./testworld";
import type { Traverse } from "./traverse";

const WORLD: SimWorld = syntheticWorld(level(0, -500, 500, -500, 500));
const START: State = { ...standing([10, 0, -20]), yaw: 0.3 };

/** A deterministic 20 s recording that walks, strafes, runs and looks around. */
const RECORDING: readonly InputFrame[] = Array.from({ length: 1200 }, (_, i) => ({
  forward: [1, 1, 1, 0, -1][Math.floor(i / 97) % 5] ?? 0,
  right: [0, 1, -1][Math.floor(i / 61) % 3] ?? 0,
  run: Math.floor(i / 233) % 2 === 1,
  ...(i % 131 === 0 ? { jump: true } : {}),
  ...(i % 131 < 9 ? { hold: true } : {}),
  yaw: 0.01 * Math.sin(i / 17),
  pitch: 0.004 * Math.cos(i / 29),
}));

const replay = (frames: readonly InputFrame[]): State =>
  frames.reduce((state, input) => step(state, input, DT, WORLD), START);

/** Plays RECORDING through the loop at the given frame times (cycled); `check` sees every rendered frame. */
function playThroughLoop(
  frameSeconds: readonly number[],
  check: (loop: FixedStep<State>, alpha: number) => void = () => {},
): State {
  const loop = new FixedStep(START);
  let next = 0;
  for (let k = 0; next < RECORDING.length; k++) {
    const alpha = loop.advance(frameSeconds[k % frameSeconds.length] ?? 0, (state) => {
      const input = RECORDING[next++];
      return input === undefined ? state : step(state, input, DT, WORLD);
    });
    check(loop, alpha);
  }
  return loop.current;
}

const JITTER = [0.004, 0.016, 0.033, 0.09, 0.25, 0, 0.0167, 0.051];

afterEach(() => {
  vi.restoreAllMocks();
});

test("runs one step per 1/60 s and carries the remainder to the next frame", () => {
  const loop = new FixedStep(0);
  const count = (state: number) => state + 1;
  expect(loop.advance(DT * 2.5, count)).toBeCloseTo(0.5, 9);
  expect(loop.current).toBe(2);
  expect(loop.advance(DT * 0.75, count)).toBeCloseTo(0.25, 9);
  expect(loop.current).toBe(3);
});

test("a long frame runs at most 5 steps and drops the excess", () => {
  const loop = new FixedStep(0);
  const count = (state: number) => state + 1;
  const alpha = loop.advance(10, count);
  expect(loop.current).toBe(MAX_STEPS);
  expect(alpha).toBeGreaterThanOrEqual(0);
  expect(alpha).toBeLessThan(1);
  loop.advance(0, count);
  expect(loop.current).toBe(MAX_STEPS);
});

test.each([30, 60, 120, 144])("a %i Hz screen plays the recording to the identical state", (hz) => {
  expect(playThroughLoop([1 / hz])).toStrictEqual(replay(RECORDING));
});

test("a frame of 7.25 steps runs 5 and keeps only the quarter step", () => {
  const loop = new FixedStep(0);
  expect(loop.advance(DT * 7.25, (state) => state + 1)).toBeCloseTo(0.25, 9);
  expect(loop.current).toBe(MAX_STEPS);
});

test("replaying a recording twice gives identical states", () => {
  const first = replay(RECORDING);
  expect(replay(RECORDING)).toStrictEqual(first);
  expect(first).not.toStrictEqual(START);
});

test("a recording survives JSON and replays to the identical state", () => {
  const parsed: InputFrame[] = JSON.parse(JSON.stringify(RECORDING));
  expect(replay(parsed)).toStrictEqual(replay(RECORDING));
});

test("plays every recorded step exactly once, whatever the frame timing", () => {
  const expected = replay(RECORDING);
  expect(playThroughLoop([DT])).toStrictEqual(expected);
  expect(playThroughLoop(JITTER)).toStrictEqual(expected);
});

test("a frame that runs 5 steps turns the view by the mouse movement once", () => {
  const input = new Input();
  input.look(100, -50);
  input.key("KeyW", true);
  const loop = new FixedStep(START);
  loop.advance(DT * 5.5, (state) => step(state, input.sample(), DT, WORLD));
  expect(loop.current.yaw).toBe(START.yaw - 100 * LOOK_RAD_PER_PX);
  expect(loop.current.pitch).toBe(START.pitch + 50 * LOOK_RAD_PER_PX);
  const walk = { forward: 1, right: 0, run: false, yaw: 0, pitch: 0 } as const;
  const look = { yaw: -100 * LOOK_RAD_PER_PX, pitch: 50 * LOOK_RAD_PER_PX };
  const frames: InputFrame[] = [{ ...walk, ...look }, walk, walk, walk, walk];
  expect(loop.current).toStrictEqual(replay(frames));
});

test("interpolation is linear in alpha", () => {
  const a: State = { ...atRest([0, 2, -4], 1, -0.2), vy: -1 };
  const b: State = atRest([2, 4, 0], 2, 0.2, true);
  const mid = interpolate(a, b, 0.5);
  expect(mid.position).toEqual([1, 3, -2]);
  expect(mid.yaw).toBe(1.5);
  expect(mid.pitch).toBeCloseTo(0, 15);
  expect(mid.grounded).toBe(true);
});

test("a crouch, the lag of the view and a traverse are drawn between steps too", () => {
  const over: Traverse = {
    kind: "vault",
    time: 0.1,
    rise_s: 0.2,
    over_s: 0.3,
    from: [0, 0, 0],
    edge: [0, 1, -1],
    to: [0, 0, -2],
    dir: [0, -1],
    grip: [0, 1, -1],
    enter_mps: 3,
    exit_mps: 3,
  };
  const a: State = { ...START, height: 1, lag: 0.2, traverse: over };
  const b: State = { ...START, height: 0.8, lag: 0.1, traverse: { ...over, time: 0.2 } };
  const mid = interpolate(a, b, 0.5);
  expect(mid.height).toBeCloseTo(0.9, 12);
  expect(mid.lag).toBeCloseTo(0.15, 12);
  expect(mid.traverse?.time).toBeCloseTo(0.15, 12);
  expect(interpolate({ ...START }, b, 0.5).traverse).toEqual(b.traverse);
  expect(interpolate(a, START, 0.5).traverse).toBeUndefined();
});

test("step reads no clock and no randomness", () => {
  const forbid = () => {
    throw new Error("step() must not read a clock or randomness");
  };
  vi.spyOn(Math, "random").mockImplementation(forbid);
  vi.spyOn(Date, "now").mockImplementation(forbid);
  vi.spyOn(performance, "now").mockImplementation(forbid);
  expect(() => replay(RECORDING)).not.toThrow();
});

test("the drawn pose stays between the previous and current states", () => {
  let frames = 0;
  playThroughLoop(JITTER, (loop, alpha) => {
    frames++;
    expect(alpha).toBeGreaterThanOrEqual(0);
    expect(alpha).toBeLessThan(1);
    const { previous, current } = loop;
    const drawn = interpolate(previous, current, alpha);
    const pairs: [number, number, number][] = [
      [drawn.yaw, previous.yaw, current.yaw],
      [drawn.pitch, previous.pitch, current.pitch],
      ...drawn.position.map((v, i): [number, number, number] => [
        v,
        previous.position[i] ?? Number.NaN,
        current.position[i] ?? Number.NaN,
      ]),
    ];
    for (const [v, a, b] of pairs) {
      expect(v).toBeGreaterThanOrEqual(Math.min(a, b));
      expect(v).toBeLessThanOrEqual(Math.max(a, b));
    }
    const { position, yaw, pitch } = previous;
    expect(interpolate(previous, current, 0)).toMatchObject({ position, yaw, pitch });
  });
  expect(frames).toBeGreaterThan(100);
});

test("a loop that fell behind says how much time it gave up, and one that kept up gave up none", () => {
  const loop = new FixedStep(0);
  for (let n = 0; n < 100; n++) loop.advance(1 / 45, (n) => n + 1);
  expect(loop.dropped).toBeCloseTo(0, 9);
  loop.advance(1, (n) => n + 1);
  expect(loop.dropped).toBeGreaterThan(1 - (MAX_STEPS + 1) * DT);
  expect(loop.dropped).toBeLessThan(1 - (MAX_STEPS - 1) * DT);
});
