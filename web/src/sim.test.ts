import { expect, test } from "vitest";
import type { Vec3 } from "./contracts";
import { DT } from "./loop";
import {
  GRAVITY_MPS2,
  type InputFrame,
  JUMP_MPS,
  RUN_MPS,
  type SimWorld,
  type State,
  step,
  WALK_MPS,
} from "./sim";
import { AGENT, box, feetOf, level, standing, syntheticWorld, wall } from "./testworld";

const IDLE: InputFrame = { forward: 0, right: 0, run: false, yaw: 0, pitch: 0 };
const WALK: InputFrame = { ...IDLE, forward: 1 };
const RUN: InputFrame = { ...WALK, run: true };
const FLOOR = level(0, -50, 50, -50, 50);
const FLAT = syntheticWorld(FLOOR);

/** Runs `steps` steps of `input` from `from`; `each` sees every state. */
function hold(
  world: SimWorld,
  input: InputFrame,
  steps: number,
  from: State = standing([0, 0, 0]),
  each: (state: State) => void = () => {},
): State {
  let state = from;
  for (let n = 0; n < steps; n++) {
    state = step(state, input, DT, world);
    each(state);
  }
  return state;
}

const seconds = (s: number) => Math.round(s / DT);

const expectFeet = (state: State, [x, y, z]: Vec3, digits = 6) => {
  const [fx, fy, fz] = feetOf(state);
  expect(fx).toBeCloseTo(x, digits);
  expect(fy).toBeCloseTo(y, digits);
  expect(fz).toBeCloseTo(z, digits);
};

test("the cases below are written for agent.json's player", () => {
  expect(AGENT).toStrictEqual({
    radius_m: 0.3,
    height_m: 1.75,
    eye_height_m: 1.62,
    step_height_m: 0.35,
    max_slope_deg: 40,
  });
});

test("walks north (−Z) at 2.0 m/s and runs at 8.0 m/s, grounded", () => {
  const walked = hold(FLAT, WALK, 60);
  expectFeet(walked, [0, 0, -WALK_MPS]);
  expect(walked.grounded).toBe(true);
  expectFeet(hold(FLAT, RUN, 60), [0, 0, -RUN_MPS]);
});

test("moving diagonally is no faster than straight", () => {
  const [x, , z] = feetOf(hold(FLAT, { ...WALK, right: 1 }, 60));
  expect(Math.hypot(x, z)).toBeCloseTo(WALK_MPS, 6);
  expect(x).toBeGreaterThan(0);
});

test("turning right a quarter turn walks east (+X)", () => {
  const turned = step(standing([0, 0, 0]), { ...IDLE, yaw: -Math.PI / 2 }, DT, FLAT);
  expectFeet(hold(FLAT, WALK, 60, turned), [WALK_MPS, 0, 0]);
});

test("looking up does not lift the walk off the ground", () => {
  const up = step(standing([0, 0, 0]), { ...IDLE, pitch: Math.PI / 6 }, DT, FLAT);
  expectFeet(hold(FLAT, WALK, 60, up), [0, 0, -WALK_MPS]);
});

test("keeps pitch short of straight up or down", () => {
  expect(step(standing([0, 0, 0]), { ...IDLE, pitch: 10 }, DT, FLAT).pitch).toBeLessThan(
    Math.PI / 2,
  );
  expect(step(standing([0, 0, 0]), { ...IDLE, pitch: -10 }, DT, FLAT).pitch).toBeGreaterThan(
    -Math.PI / 2,
  );
});

test("idle on level ground stays put and grounded", () => {
  const idle = hold(FLAT, IDLE, 600);
  expectFeet(idle, [0, 0, 0], 9);
  expect(idle.grounded).toBe(true);
});

test("falls under gravity and lands", () => {
  const landed = hold(FLAT, IDLE, seconds(2), standing([0, 3, 0], false));
  expectFeet(landed, [0, 0, 0]);
  expect(landed.grounded).toBe(true);
  expect(landed.vy).toBe(0);
});

// docs/TEST_STRATEGY.md, controller cases. The player starts at the origin, faces north (−Z) and meets the obstacle
// at z = −1.

/** A block of height `h` across the way, from z = −1 to −6. */
const stepOf = (h: number) => syntheticWorld(FLOOR, box([-5, 0, -6], [5, h, -1]));

test("step 0.35 m: climbs", () => {
  const top = hold(stepOf(0.35), WALK, seconds(3));
  expect(feetOf(top)[1]).toBeCloseTo(0.35, 6);
  expect(feetOf(top)[2]).toBeLessThan(-3);
  expect(top.grounded).toBe(true);
});

test("step 0.40 m: blocked", () => {
  const world = stepOf(0.4);
  const end = hold(world, WALK, seconds(5), standing([0, 0, 0]), (s) => {
    expect(feetOf(s)[2]).toBeGreaterThan(-1);
  });
  expect(feetOf(end)[1]).toBeCloseTo(0, 6);
});

/** Level floor to z = −1, a ramp at `deg` up to 2 m, then a level top. */
function rampOf(deg: number): SimWorld {
  const end = -1 - 2 / Math.tan((deg * Math.PI) / 180);
  const ramp: Vec3[] = [
    [-5, 0, -1],
    [5, 0, -1],
    [5, 2, end],
    [-5, 0, -1],
    [5, 2, end],
    [-5, 2, end],
  ];
  return syntheticWorld(level(0, -5, 5, -1, 5), ramp, level(2, -5, 5, end - 10, end));
}

test("ramp 40°: walks up", () => {
  const top = hold(rampOf(40), WALK, seconds(5));
  expect(feetOf(top)[1]).toBeCloseTo(2, 6);
  expect(top.grounded).toBe(true);
});

test("ramp 45°: never climbs it, and slides back down while walking up it", () => {
  const world = rampOf(45);
  let highest = 0;
  hold(world, WALK, seconds(5), standing([0, 0, 0]), (s) => {
    highest = Math.max(highest, feetOf(s)[1]);
  });
  expect(highest).toBeLessThan(0.35);
  const slid = hold(world, WALK, seconds(3), standing([0, 1.1, -2], false));
  expect(feetOf(slid)[1]).toBeLessThan(0.05);
  expect(feetOf(slid)[2]).toBeGreaterThan(-1.3);
});

/** A wall across z = −1 with an opening `w` wide into a 5 m corridor of the same width. */
function corridorOf(w: number): SimWorld {
  const h = w / 2;
  return syntheticWorld(
    FLOOR,
    wall(-5, -1, -h, -1, 0, 3),
    wall(h, -1, 5, -1, 0, 3),
    wall(-h, -1, -h, -6, 0, 3),
    wall(h, -1, h, -6, 0, 3),
  );
}

test("corridor 0.62 m wide: passes", () => {
  expect(feetOf(hold(corridorOf(0.62), WALK, seconds(6)))[2]).toBeLessThan(-6.5);
});

test("corridor 0.58 m wide: blocked", () => {
  hold(corridorOf(0.58), WALK, seconds(6), standing([0, 0, 0]), (s) => {
    expect(feetOf(s)[2]).toBeGreaterThan(-1);
  });
});

/** A slab of no thickness at height `h`, over z = −1 to −6. */
const slabOf = (h: number) => syntheticWorld(FLOOR, level(h, -5, 5, -6, -1));

test("slab at 1.80 m: walks under", () => {
  const out = hold(slabOf(1.8), WALK, seconds(6));
  expect(feetOf(out)[2]).toBeLessThan(-6.5);
  expect(feetOf(out)[1]).toBeCloseTo(0, 6);
});

test("slab at 1.70 m: blocked", () => {
  hold(slabOf(1.7), WALK, seconds(6), standing([0, 0, 0]), (s) => {
    expect(feetOf(s)[2]).toBeGreaterThan(-1);
  });
});

test("fence 2.5 m: never crossed by a 10 s push at run speed, head-on or slanted", () => {
  // Long enough that the slanted push, which slides along the fence, does not run past its end.
  const world = syntheticWorld(level(0, -100, 100, -50, 50), wall(-100, -1, 100, -1, 0, 2.5));
  for (const yaw of [0, 0.6, -1.2]) {
    hold(world, RUN, seconds(10), { ...standing([0, 0, 0]), yaw }, (s) => {
      expect(feetOf(s)[2]).toBeGreaterThan(-1 + AGENT.radius_m - 1e-3);
    });
  }
});

test("drop 0.3 m while walking: stays grounded (snap)", () => {
  const world = syntheticWorld(
    level(0, -5, 5, -1, 5),
    wall(-5, -1, 5, -1, -0.3, 0),
    level(-0.3, -5, 5, -10, -1),
  );
  const end = hold(world, WALK, seconds(3), standing([0, 0, 0]), (s) => {
    expect(s.grounded).toBe(true);
  });
  expect(feetOf(end)[1]).toBeCloseTo(-0.3, 6);
});

// Guards beyond the table: sliding along walls, and no tunnelling when falling fast.

test("walking slantwise into a wall slides along it", () => {
  const world = syntheticWorld(FLOOR, wall(-50, -1, 50, -1, 0, 3));
  const end = hold(world, WALK, seconds(3), { ...standing([0, 0, 0]), yaw: -Math.PI / 4 });
  const [x, , z] = feetOf(end);
  expect(z).toBeCloseTo(-1 + AGENT.radius_m, 3);
  expect(x).toBeGreaterThan(2);
});

test("a capsule whose axis crosses a floor rises onto it instead of freezing", () => {
  const settled = hold(FLAT, IDLE, 60, standing([0, -0.5, 0], false));
  expectFeet(settled, [0, 0, 0], 3);
  expect(settled.grounded).toBe(true);
});

test("a fall from 40 m stops on a roof of no thickness", () => {
  const world = syntheticWorld(level(0, -5, 5, -5, 5));
  const landed = hold(world, IDLE, seconds(5), standing([0, 40, 0], false));
  expectFeet(landed, [0, 0, 0]);
  expect(landed.grounded).toBe(true);
});

test("a fall at 55 m/s (0.92 m a step) stops on a roof of no thickness from every starting height", () => {
  const world = syntheticWorld(level(0, -5, 5, -5, 5));
  for (let k = 1; k <= 24; k++) {
    const landed = hold(world, IDLE, seconds(1), { ...standing([0, 0.05 * k, 0], false), vy: -55 });
    expectFeet(landed, [0, 0, 0]);
    expect(landed.grounded).toBe(true);
  }
});

test("a jump from the ground rises 0.46 m and lands where it took off, grounded, after 0.61 s", () => {
  let state = standing([0, 0, 0]);
  state = step(state, { ...IDLE, jump: true }, DT, FLAT);
  expect(state.grounded).toBe(false);
  let apex = 0;
  let steps = 1;
  while (!state.grounded && steps < 120) {
    state = step(state, IDLE, DT, FLAT);
    apex = Math.max(apex, feetOf(state)[1]);
    steps++;
  }
  expect(apex).toBeCloseTo((JUMP_MPS * JUMP_MPS) / (2 * GRAVITY_MPS2), 1);
  expect(steps * DT).toBeCloseTo((2 * JUMP_MPS) / GRAVITY_MPS2, 1);
  expectFeet(state, [0, 0, 0], 6);
  expect(state.vy).toBe(0);
});

test("a running jump up the steepest walkable slope leaves the ground", () => {
  const ramp = rampOf(40);
  const halfway = hold(ramp, WALK, seconds(1.5));
  expect(halfway.grounded).toBe(true);
  expect(feetOf(halfway)[1]).toBeGreaterThan(0.3);
  const off = step(halfway, { ...RUN, jump: true }, DT, ramp);
  expect(off.grounded, "the slope took the jump away").toBe(false);
  expect(off.vy).toBeGreaterThan(0);
  const landed = hold(ramp, IDLE, seconds(1), off);
  expect(landed.grounded).toBe(true);
});

test("jump does nothing in the air, and a jump at run speed keeps the run's pace", () => {
  const falling = standing([0, 3, 0], false);
  expect(step(falling, { ...IDLE, jump: true }, DT, FLAT).vy).toBeLessThan(0);
  const run = step(standing([0, 0, 0]), { ...RUN, jump: true }, DT, FLAT);
  expect(-feetOf(run)[2] / DT).toBeCloseTo(RUN_MPS, 6);
});

test("a jump that meets a ceiling falls at once: keeping its speed, it would hang there by the head", () => {
  const under = syntheticWorld([...FLOOR, ...level(1.9, -5, 5, -5, 5)]);
  let state = step(standing([0, 0, 0]), { ...IDLE, jump: true }, DT, under);
  let steps = 1;
  while (!state.grounded && steps < 120) {
    state = step(state, IDLE, DT, under);
    steps++;
  }
  // Up 0.15 m at 3 m/s and down again takes a quarter of a second.
  expect(steps * DT, "the head stuck to the ceiling").toBeLessThan(0.3);
  expectFeet(state, [0, 0, 0], 6);
});
