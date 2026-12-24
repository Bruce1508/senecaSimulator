import { Box3, Line3, Vector3 } from "three";
import { describe, expect, test } from "vitest";
import type { SimWorld } from "./capsule";
import { DT } from "./loop";
import { CROUCH_MPS, CROUCHED, type InputFrame, RUN_MPS, type State, step } from "./sim";
import { AGENT, box, feetOf, level, standing, syntheticWorld, wall } from "./testworld";

const IDLE: InputFrame = { forward: 0, right: 0, run: false, yaw: 0, pitch: 0 };
const WALK: InputFrame = { ...IDLE, forward: 1 };
const RUN: InputFrame = { ...WALK, run: true };
const FLOOR = level(0, -50, 50, -50, 50);

/** How deep the player, as tall as they are now, is in the world. */
function overlap(state: State, world: SimWorld): number {
  const r = AGENT.radius_m;
  const [x, y, z] = feetOf(state);
  // While the legs are drawn up the drawn height still eases down: the simulated capsule is the tucked one.
  const tall = AGENT.height_m * (state.traverse === undefined ? state.height : CROUCHED);
  const axis = new Line3(new Vector3(x, y + r, z), new Vector3(x, y + tall - r, z));
  const reach = new Box3().setFromPoints([axis.start, axis.end]).expandByScalar(r);
  let closest = r;
  world.collider.shapecast({
    intersectsBounds: (b) => b.intersectsBox(reach),
    intersectsTriangle: (t) => {
      closest = Math.min(closest, t.closestPointToSegment(axis));
      return false;
    },
  });
  return r - closest;
}

/** Plays `input` for `steps`, checking every one: nothing is passed through, and nothing jumps in place. */
function go(world: SimWorld, input: InputFrame, steps: number, from: State): State[] {
  const states = [from];
  for (let n = 0; n < steps; n++) {
    const was = states[n] as State;
    const now = step(was, input, DT, world);
    expect(overlap(now, world), `step ${n}: inside the obstacle`).toBeLessThan(2e-3);
    const moved = Math.hypot(...now.position.map((v, i) => v - (was.position[i] ?? 0)));
    expect(moved, `step ${n}: moved in a jump`).toBeLessThan(0.2);
    states.push(now);
  }
  return states;
}
const last = (states: State[]): State => states[states.length - 1] as State;
const press = (world: SimWorld, input: InputFrame, from: State): State =>
  step(from, { ...input, jump: true, hold: true }, DT, world);
const at = (z: number, speed = 0): State => ({ ...standing([0, 0, z]), vz: -speed });
/** A wall `h` high and `deep` thick, its near face at z = −1. */
const wallOf = (h: number, deep = 0.3) =>
  syntheticWorld(FLOOR, box([-5, 0, -1 - deep], [5, h, -1]));

describe("vaulting", () => {
  test.each([
    [0.45, 0.5],
    [0.8, 0.2],
    [0.92, 0.1],
    [1.1, 0.6],
  ])("a run carries over a %f m wall %f m thick and lands behind it, still running", (h, deep) => {
    const world = wallOf(h, deep);
    const over = press(world, RUN, at(0.6, RUN_MPS));
    expect(over.traverse?.kind).toBe("vault");
    const states = go(world, RUN, 60, over);
    const landed = states.find((s) => s.grounded) as State;
    expect(feetOf(landed)[1]).toBeCloseTo(0, 6);
    expect(feetOf(landed)[2]).toBeLessThan(-1 - deep);
    expect(Math.hypot(landed.vx, landed.vz)).toBeGreaterThan(5);
    expect(last(states).height).toBe(1);
  });

  test("a wall with no room behind it is not vaulted", () => {
    const world = syntheticWorld(
      FLOOR,
      box([-5, 0, -1.3], [5, 0.9, -1]),
      box([-5, 0, -3], [5, 4, -1.7]),
    );
    expect(press(world, RUN, at(0.4, RUN_MPS)).traverse).toBeUndefined();
  });

  test("a wall over a drop is not vaulted into it", () => {
    const world = syntheticWorld(
      level(0, -5, 5, -1.3, 5),
      box([-5, -4, -1.3], [5, 0.9, -1]),
      level(-4, -5, 5, -20, -1.3),
    );
    expect(press(world, RUN, at(0.4, RUN_MPS)).traverse?.kind).not.toBe("vault");
  });

  test("a wall under a low roof is not vaulted into the roof", () => {
    const world = syntheticWorld(FLOOR, box([-5, 0, -1.3], [5, 0.9, -1]), level(1.8, -5, 5, -4, 0));
    expect(press(world, RUN, at(0.4, RUN_MPS)).traverse).toBeUndefined();
  });
});

describe("climbing", () => {
  test.each([0.45, 0.8, 1.2, 1.3])("a jump at a %f m block ends standing on it", (h) => {
    const world = wallOf(h, 5);
    const up = press(world, WALK, at(-0.65));
    expect(up.traverse?.kind).toBe("climb");
    const states = go(world, WALK, 90, up);
    expect(feetOf(last(states))[1]).toBeCloseTo(h, 3);
    expect(last(states)).toMatchObject({ grounded: true, height: 1 });
    // Once up, the player walks on: no second rise, no drop back.
    const top = states.findIndex((s) => s.grounded);
    for (const s of states.slice(top)) expect(feetOf(s)[1]).toBeCloseTo(h, 3);
  });

  test("works facing the block without a key held", () => {
    expect(press(wallOf(1, 5), IDLE, at(-0.65)).traverse?.kind).toBe("climb");
  });

  test.each([1.4, 2, 2.5])("a %f m wall is a wall: the player jumps, and stays in front", (h) => {
    const world = wallOf(h, 5);
    let state = press(world, RUN, at(-0.6));
    expect(state.traverse).toBeUndefined();
    for (let n = 0; n < 300; n++) {
      state = step(state, { ...RUN, jump: n % 7 === 0, hold: true }, DT, world);
      expect(feetOf(state)[2]).toBeGreaterThan(-1);
    }
  });

  test("a ledge with no room to stand on it ends in a crouch, or not at all", () => {
    const under = (gap: number) =>
      syntheticWorld(FLOOR, box([-5, 0, -6], [5, 1, -1]), box([-5, 1 + gap, -6], [5, 4, -1]));
    expect(press(under(0.9), WALK, at(-0.65)).traverse).toBeUndefined();
    const low = under(1.3);
    const states = go(low, WALK, 90, press(low, WALK, at(-0.65)));
    expect(feetOf(last(states))[1]).toBeCloseTo(1, 3);
    expect(last(states).height).toBeCloseTo(CROUCHED, 9);
  });

  test("a kerb and a walkable ramp are walked, not climbed", () => {
    expect(press(wallOf(0.3, 5), WALK, at(-0.65)).traverse).toBeUndefined();
    const ramp = syntheticWorld(FLOOR, [
      [-5, 0, -1],
      [5, 0, -1],
      [5, 4, -6],
      [-5, 0, -1],
      [5, 4, -6],
      [-5, 4, -6],
    ]);
    expect(press(ramp, RUN, at(-0.6, RUN_MPS)).traverse).toBeUndefined();
  });

  test("facing away from the block, the player jumps", () => {
    const away = { ...standing([0, 0, -0.65]), yaw: Math.PI };
    const state = press(wallOf(1, 5), IDLE, away);
    expect(state.traverse).toBeUndefined();
    expect(state.vy).toBeGreaterThan(0);
  });
});

describe("crouching", () => {
  const CROUCH: InputFrame = { ...WALK, crouch: true };
  /** A slab 1.3 m over the floor, from z = −1 to −4. */
  const tunnel = syntheticWorld(FLOOR, box([-5, 1.3, -4], [5, 3, -1]));

  test("goes under what a standing player cannot, more slowly", () => {
    expect(feetOf(last(go(tunnel, WALK, 120, at(0))))[2]).toBeGreaterThan(-1);
    const states = go(tunnel, CROUCH, 360, at(0));
    expect(feetOf(last(states))[2]).toBeLessThan(-5);
    expect(-last(states).vz).toBeCloseTo(CROUCH_MPS, 6);
    for (const s of states) expect(s.grounded).toBe(true);
  });

  test("does not stand up, or jump, into what is overhead; it waits until it is clear", () => {
    const inside = last(go(tunnel, CROUCH, 130, at(0)));
    expect(feetOf(inside)[2]).toBeLessThan(-1.5);
    const kept = last(go(tunnel, IDLE, 60, inside));
    expect(kept.height).toBe(CROUCHED);
    expect(press(tunnel, IDLE, kept).grounded).toBe(true);
    expect(last(go(tunnel, WALK, 300, kept)).height).toBe(1);
  });

  test("keeps the feet where they are, down and up again in 0.2 s", () => {
    const flat = syntheticWorld(FLOOR);
    const down = last(go(flat, { ...IDLE, crouch: true }, 12, at(0)));
    expect(down.height).toBe(CROUCHED);
    expect(feetOf(down)).toEqual(feetOf(at(0)));
    expect(last(go(flat, IDLE, 12, down)).height).toBe(1);
  });
});

test("no traverse leads across a thin high wall, whatever stands beside it", () => {
  const world = syntheticWorld(
    FLOOR,
    box([-2, 0, -1], [2, 1.2, 0]),
    wall(-50, -1.2, 50, -1.2, 0, 40),
  );
  let state = at(1);
  for (let n = 0; n < 600; n++) {
    state = step(state, { ...RUN, jump: n % 11 === 0, hold: n % 11 < 8 }, DT, world);
    expect(feetOf(state)[2]).toBeGreaterThan(-1.2);
  }
  expect(feetOf(state)[1]).toBeGreaterThan(1);
});
