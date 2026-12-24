import { Vector3 } from "three";
import { expect, test } from "vitest";
import { fits, type SimWorld } from "./capsule";
import type { Vec3 } from "./contracts";
import { DT } from "./loop";
import {
  GRAVITY_MPS2,
  type InputFrame,
  JOG_MPS,
  JUMP_MPS,
  RUN_MPS,
  type State,
  step,
  WALK_MPS,
} from "./sim";
import { AGENT, box, feetOf, level, quad, standing, syntheticWorld, wall } from "./testworld";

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

/** The distance walked in the second after the first, at pace. */
const paceOf = (world: SimWorld, input: InputFrame, from = standing([0, 0, 0])): Vec3 => {
  const a = hold(world, input, 60, from);
  const [x0, y0, z0] = feetOf(a);
  const [x, y, z] = feetOf(hold(world, input, 60, a));
  return [x - x0, y - y0, z - z0];
};
const expectPace = (moved: Vec3, want: Vec3) => {
  moved.forEach((v, i) => {
    expect(v).toBeCloseTo(want[i] ?? Number.NaN, 6);
  });
};

test("walks north (−Z) at 2.0 m/s, jogs at 4.5 and runs at 8.0, grounded", () => {
  expect(hold(FLAT, WALK, 60).grounded).toBe(true);
  expectPace(paceOf(FLAT, WALK), [0, 0, -WALK_MPS]);
  expectPace(paceOf(FLAT, { ...WALK, jog: true }), [0, 0, -JOG_MPS]);
  expectPace(paceOf(FLAT, RUN), [0, 0, -RUN_MPS]);
  expectPace(paceOf(FLAT, { ...RUN, jog: true }), [0, 0, -RUN_MPS]);
});

test("moving diagonally is no faster than straight", () => {
  const [x, , z] = paceOf(FLAT, { ...WALK, right: 1 });
  expect(Math.hypot(x, z)).toBeCloseTo(WALK_MPS, 6);
  expect(x).toBeGreaterThan(0);
});

test("turning right a quarter turn walks east (+X)", () => {
  const turned = step(standing([0, 0, 0]), { ...IDLE, yaw: -Math.PI / 2 }, DT, FLAT);
  expectPace(paceOf(FLAT, WALK, turned), [WALK_MPS, 0, 0]);
});

test("looking up does not lift the walk off the ground", () => {
  const up = step(standing([0, 0, 0]), { ...IDLE, pitch: Math.PI / 6 }, DT, FLAT);
  expectPace(paceOf(FLAT, WALK, up), [0, 0, -WALK_MPS]);
});

const speedOf = (state: State) => Math.hypot(state.vx, state.vz);
/** Steps of `input` until `done`, at most ten seconds. */
function stepsUntil(from: State, input: InputFrame, done: (state: State) => boolean): number {
  let state = from;
  for (let n = 1; n <= 600; n++) {
    state = step(state, input, DT, FLAT);
    if (done(state)) return n;
  }
  return Number.POSITIVE_INFINITY;
}

test("moves on the very step a key goes down", () => {
  expect(feetOf(step(standing([0, 0, 0]), WALK, DT, FLAT))[2]).toBeLessThan(-0.003);
});

test("is at a walk within 0.2 s and at a run within 0.6 s, never past the pace", () => {
  const from = standing([0, 0, 0]);
  expect(stepsUntil(from, WALK, (s) => speedOf(s) >= WALK_MPS - 1e-9)).toBeLessThanOrEqual(12);
  expect(stepsUntil(from, RUN, (s) => speedOf(s) >= RUN_MPS - 1e-9)).toBeLessThanOrEqual(36);
  hold(FLAT, RUN, 120, from, (s) => expect(speedOf(s)).toBeLessThanOrEqual(RUN_MPS + 1e-9));
});

test("stops without a key within 0.15 s from a walk and 0.35 s and 1.1 m from a run", () => {
  const walking = hold(FLAT, WALK, 60);
  const running = hold(FLAT, RUN, 60);
  expect(stepsUntil(walking, IDLE, (s) => speedOf(s) === 0)).toBeLessThanOrEqual(9);
  expect(stepsUntil(running, IDLE, (s) => speedOf(s) === 0)).toBeLessThanOrEqual(21);
  expect(feetOf(running)[2] - feetOf(hold(FLAT, IDLE, 60, running))[2]).toBeLessThan(1.1);
});

test("turning about at a run passes through a standstill within 0.35 s and does not swing wide", () => {
  const running = hold(FLAT, RUN, 60);
  const back = { ...RUN, forward: -1 } as const;
  expect(stepsUntil(running, back, (s) => s.vz > 0)).toBeLessThanOrEqual(21);
  hold(FLAT, back, 60, running, (s) => expect(Math.abs(feetOf(s)[0])).toBeLessThan(1e-9));
});

test("a wall takes the speed that runs into it: turning away starts from rest", () => {
  const world = syntheticWorld(FLOOR, wall(-50, -1, 50, -1, 0, 3));
  const pressed = hold(world, RUN, 120);
  expect(speedOf(pressed)).toBeLessThan(0.05);
  const away = step(pressed, { ...RUN, forward: -1 }, DT, world);
  expect(speedOf(away)).toBeLessThan(1);
});

test("climbing costs pace and going down a little, and neither depends on standing still first", () => {
  const long = (deg: number) => {
    const rise = 60 * Math.tan((deg * Math.PI) / 180);
    const ramp: Vec3[] = [
      [-5, 0, 0],
      [5, 0, 0],
      [5, rise, -60],
      [-5, 0, 0],
      [5, rise, -60],
      [-5, rise, -60],
    ];
    return syntheticWorld(ramp);
  };
  const up = hold(long(20), RUN, 120, standing([0, 0.4, -1], false));
  const slope = Math.tan((20 * Math.PI) / 180);
  expect(up.slope[1]).toBeCloseTo(-slope, 6);
  expect(speedOf(up)).toBeCloseTo(RUN_MPS * (1 - 0.55 * slope), 6);
  const down = hold(long(20), { ...RUN, forward: -1 }, 90, standing([0, 22, -58], false));
  expect(speedOf(down)).toBeCloseTo(RUN_MPS * (1 - 0.2 * slope), 6);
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

/** Presses jump on the first step, holds it for `held` more and plays until the feet are down. */
function jumpFor(held: number, world = FLAT, from = standing([0, 0, 0]), move = IDLE) {
  let state = step(from, { ...move, jump: true, hold: held > 0 }, DT, world);
  let apex = 0;
  let steps = 1;
  while (!state.grounded && steps < 240) {
    state = step(state, { ...move, hold: steps < held }, DT, world);
    apex = Math.max(apex, feetOf(state)[1]);
    steps++;
  }
  return { state, apex, seconds: steps * DT };
}

test("a held jump rises 0.59 m and lands where it took off, grounded, after 0.69 s", () => {
  const { state, apex, seconds: up } = jumpFor(120);
  expect(apex).toBeCloseTo((JUMP_MPS * JUMP_MPS) / (2 * GRAVITY_MPS2), 1);
  expect(up).toBeCloseTo((2 * JUMP_MPS) / GRAVITY_MPS2, 1);
  expectFeet(state, [0, 0, 0], 6);
  expect(state.vy).toBe(0);
});

test("the longer the key is held, the higher the jump; a tap is a hop of about half", () => {
  const heights = [0, 4, 8, 12, 120].map((held) => jumpFor(held).apex);
  for (let i = 1; i < heights.length; i++)
    expect(heights[i]).toBeGreaterThan(heights[i - 1] ?? Number.NaN);
  expect(heights[0]).toBeGreaterThan(0.2);
  expect(heights[0]).toBeLessThan(0.32);
});

test("there is no second jump in the air, however often the key is pressed", () => {
  let state = step(standing([0, 0, 0]), { ...IDLE, jump: true, hold: true }, DT, FLAT);
  let apex = 0;
  for (let n = 0; n < 30 && !state.grounded; n++) {
    state = step(state, { ...IDLE, jump: true, hold: true }, DT, FLAT);
    apex = Math.max(apex, feetOf(state)[1]);
  }
  expect(apex).toBeLessThan((JUMP_MPS * JUMP_MPS) / (2 * GRAVITY_MPS2) + 0.01);
});

test("a held key jumps once: landing does not bounce", () => {
  const { state } = jumpFor(1000);
  const after = hold(FLAT, { ...IDLE, hold: true }, 60, state, (s) =>
    expect(s.grounded).toBe(true),
  );
  expectFeet(after, [0, 0, 0], 6);
});

/** A level floor that ends at z = −1, 3 m above another. */
const CLIFF = syntheticWorld(
  level(0, -5, 5, -1, 5),
  wall(-5, -1, 5, -1, -3, 0),
  level(-3, -20, 20, -30, -1),
);

test("a jump pressed up to 0.1 s after walking off an edge still happens, later it does not", () => {
  const pressedAfter = (steps: number) => {
    let state = standing([0, 0, 4]);
    while (state.grounded) state = step(state, RUN, DT, CLIFF);
    for (let n = 0; n < steps; n++) state = step(state, RUN, DT, CLIFF);
    return step(state, { ...RUN, jump: true, hold: true }, DT, CLIFF).vy;
  };
  expect(pressedAfter(0)).toBeGreaterThan(3);
  expect(pressedAfter(4)).toBeGreaterThan(3);
  expect(pressedAfter(8)).toBeLessThan(0);
});

test("a jump pressed up to 0.12 s before landing happens on landing, earlier it does not", () => {
  const pressedAt = (height: number) => {
    let state: State = { ...standing([0, height, 0], false), vy: -2 };
    state = step(state, { ...IDLE, jump: true, hold: true }, DT, FLAT);
    let rose = false;
    for (let n = 0; n < 40; n++) {
      state = step(state, { ...IDLE, hold: true }, DT, FLAT);
      rose ||= state.vy > 2;
    }
    return rose;
  };
  expect(pressedAt(0.15)).toBe(true);
  expect(pressedAt(0.8)).toBe(false);
});

test("the air lets the player lean but not turn about, and keeps the run without a key", () => {
  const off = step(hold(FLAT, RUN, 60), { ...RUN, jump: true, hold: true }, DT, FLAT);
  const coasting = hold(FLAT, { ...IDLE, hold: true }, 30, off);
  expect(coasting.grounded).toBe(false);
  expect(speedOf(coasting)).toBeCloseTo(RUN_MPS, 6);
  const back = hold(FLAT, { ...RUN, forward: -1, hold: true }, 30, off);
  expect(back.vz).toBeLessThan(-RUN_MPS + 5 * 0.5 + 0.2);
  expect(back.vz).toBeGreaterThan(-RUN_MPS + 1);
});

test("a fall of 3 m staggers, a jump does not, and the stagger passes", () => {
  expect(jumpFor(120).state.recover).toBe(0);
  let landed: State = standing([0, 3, 0], false);
  while (!landed.grounded) landed = step(landed, WALK, DT, FLAT);
  expect(landed.recover).toBeGreaterThan(0.2);
  const slowed = hold(FLAT, RUN, 6, landed);
  expect(speedOf(slowed)).toBeLessThan(RUN_MPS * 0.4);
  expect(hold(FLAT, IDLE, 60, landed).recover).toBe(0);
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

test("jump does nothing in a fall, and a jump at run speed keeps the run's pace", () => {
  const falling = standing([0, 3, 0], false);
  expect(step(falling, { ...IDLE, jump: true }, DT, FLAT).vy).toBeLessThan(0);
  const run = step(hold(FLAT, RUN, 60), { ...RUN, jump: true }, DT, FLAT);
  expect(speedOf(run)).toBeCloseTo(RUN_MPS, 6);
});

test("a jump that meets a ceiling falls at once: keeping its speed, it would hang there by the head", () => {
  const under = syntheticWorld([...FLOOR, ...level(1.9, -5, 5, -5, 5)]);
  let state = step(standing([0, 0, 0]), { ...IDLE, jump: true }, DT, under);
  let steps = 1;
  while (!state.grounded && steps < 120) {
    state = step(state, IDLE, DT, under);
    steps++;
  }
  // Up 0.15 m at 3.4 m/s and down again takes a quarter of a second.
  expect(steps * DT, "the head stuck to the ceiling").toBeLessThan(0.3);
  expectFeet(state, [0, 0, 0], 6);
});

/** Two walls meeting at `deg` degrees, open towards the player: the corner is at z = −3. */
function cornerOf(deg: number): SimWorld {
  const a = (deg * Math.PI) / 360;
  const at = (side: number) => [side * 8 * Math.sin(a), -3 + 8 * Math.cos(a)] as const;
  const [lx, lz] = at(-1);
  const [rx, rz] = at(1);
  return syntheticWorld(FLOOR, wall(0, -3, lx, lz, 0, 3), wall(0, -3, rx, rz, 0, 3));
}

test.each([20, 45, 90, 135])(
  "a %i° corner holds a running, jumping player and lets them go",
  (deg) => {
    const world = cornerOf(deg);
    const stuck = hold(world, RUN, 120, standing([0, 0, 2]));
    expect(stuck.grounded).toBe(true);
    // Straight up and down in the corner: it neither hangs there nor climbs out.
    const { state, apex, seconds: up } = jumpFor(120, world, stuck, RUN);
    expect(state.grounded, "hung in the corner").toBe(true);
    expect(apex).toBeCloseTo((JUMP_MPS * JUMP_MPS) / (2 * GRAVITY_MPS2), 1);
    expect(up).toBeLessThan(0.8);
    const out = hold(world, { ...RUN, forward: -1 }, 60, state);
    expect(feetOf(out)[2] - feetOf(state)[2], "stuck in the corner").toBeGreaterThan(4);
  },
);

test("a wall followed around an outer corner does not catch the player", () => {
  const world = syntheticWorld(FLOOR, box([-3, 0, -4], [0, 3, -1]));
  const past = hold(world, { ...WALK, right: 1 }, 180, standing([-2, 0, 0]));
  expect(feetOf(past)[2]).toBeLessThan(-2);
});

/** A small deterministic generator (mulberry32), so a failing seed can be played again. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Boxes, thin walls and ramps strewn over a floor with a wall around it. */
function clutter(rnd: () => number): SimWorld {
  const shapes: Vec3[][] = [
    level(0, -12, 12, -12, 12),
    wall(-12, -12, 12, -12, 0, 6),
    wall(-12, 12, 12, 12, 0, 6),
    wall(-12, -12, -12, 12, 0, 6),
    wall(12, -12, 12, 12, 0, 6),
  ];
  for (let k = 0; k < 30; k++) {
    const x = -11 + 20 * rnd();
    const z = -11 + 20 * rnd();
    if (Math.hypot(x, z) < 3) continue;
    const w = 0.2 + 2 * rnd();
    const d = 0.2 + 2 * rnd();
    const h = 0.1 + 2.2 * rnd() ** 2;
    if (k % 3 === 0) shapes.push(wall(x, z, x + w, z + d, 0, h));
    else if (k % 3 === 1) shapes.push(box([x, 0, z], [x + w, h, z + d]));
    else shapes.push(quad([x, 0, z], [x + w, 0, z], [x + w, h, z + d], [x, h, z + d]));
  }
  return syntheticWorld(...shapes);
}

test("no input leads through a wall, out of the world, or to a speed nothing gave", () => {
  for (let seed = 1; seed <= 24; seed++) {
    const rnd = random(seed);
    const world = clutter(rnd);
    let state = standing([0, 0, 0]);
    let input: InputFrame = IDLE;
    for (let n = 0; n < 600; n++) {
      if (n % 20 === 0) {
        const axis = () => ([-1, 0, 1, 1] as const)[Math.floor(rnd() * 4)] ?? 0;
        input = { ...IDLE, forward: axis(), right: axis(), run: rnd() < 0.6, hold: rnd() < 0.5 };
      }
      state = step(state, { ...input, jump: rnd() < 0.04, yaw: (rnd() - 0.5) * 0.2 }, DT, world);
      const [x, y, z] = feetOf(state);
      const at = `seed ${seed} step ${n}`;
      expect(Math.max(Math.abs(x), Math.abs(z)), at).toBeLessThan(12 - AGENT.radius_m + 2e-3);
      expect(y, at).toBeGreaterThan(-2e-3);
      expect(y, at).toBeLessThan(4);
      expect(speedOf(state), at).toBeLessThanOrEqual(RUN_MPS * 1.01);
      // A step is shorter than the capsule is wide, so one that overlaps nothing has crossed no wall either.
      const clear = fits(new Vector3(x, y, z), AGENT.height_m * state.height, world);
      expect(clear, `${at}: inside something`).toBe(true);
    }
  }
});

test("a stair's lag takes up what the stair moved the eye, and wears off, but a slope or a jump leaves none", () => {
  const stairs = syntheticWorld(level(0, -50, 50, -50, 50), box([-5, 0, -20], [5, 0.17, -1]));
  let state = standing([0, 0, 0]);
  let [largest, most] = [0, 0];
  let drawn = state.position[1] + state.lag;
  for (let i = 0; i < 90; i++) {
    state = step(state, { forward: 1, right: 0, run: false, yaw: 0, pitch: 0 }, DT, stairs);
    const now = state.position[1] + state.lag;
    most = Math.max(most, Math.abs(now - drawn));
    largest = Math.max(largest, Math.abs(state.lag));
    drawn = now;
  }
  expect(state.position[1]).toBeCloseTo(AGENT.eye_height_m + 0.17, 6);
  expect(largest, "the stair moved the feet at once").toBeGreaterThan(0.1);
  expect(most, "the drawn eye jumped with the stair").toBeLessThan(0.04);
  expect(Math.abs(state.lag)).toBeLessThan(0.002);

  let jumper = step(
    standing([0, 0, 5]),
    { forward: 0, right: 0, run: false, yaw: 0, pitch: 0, jump: true, hold: true },
    DT,
    stairs,
  );
  for (let i = 0; i < 60; i++) {
    expect(Math.abs(jumper.lag)).toBeLessThan(1e-9);
    jumper = step(jumper, { forward: 0, right: 0, run: false, yaw: 0, pitch: 0 }, DT, stairs);
  }
});
