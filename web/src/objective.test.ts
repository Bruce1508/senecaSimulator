import { describe, expect, test } from "vitest";
import type { Gameplay } from "./contracts";
import { DT } from "./loop";
import { begin, formatDistance, formatTime, type Play, play } from "./objective";
import type { InputFrame } from "./sim";
import { feetOf, level, standing, syntheticWorld } from "./testworld";

/** Flat ground, the player at the origin looking north (−Z), the goal 5 m ahead. */
const world = syntheticWorld(level(0, -20, 20, -20, 20));
const gameplay: Gameplay = {
  spawn: { osm_node: "1", position: [0, 0, 0] },
  goal: { osm_node: "2", position: [0, 0, -5] },
  passages: [],
  acceptance: {
    start_error_m: 1,
    endpoint_error_m: 1,
    construction_m: 0,
    building_m: 0,
    clearance_tol_m: 0.01,
  },
  arrival_m: 2,
};
const walk: InputFrame = { forward: 1, right: 0, run: false, yaw: 0, pitch: 0 };
const stand: InputFrame = { forward: 0, right: 0, run: false, yaw: 0, pitch: 0 };

/** Every play state from the start through `steps` steps of `input`. */
function run(input: InputFrame, steps: number, g: Gameplay | undefined): Play[] {
  const states = [begin(standing([0, 0, 0]), world.agent, g)];
  for (let i = 0; i < steps; i++) {
    const last = states[states.length - 1] as Play;
    states.push(play(last, input, DT, world, g));
  }
  return states;
}

describe("play", () => {
  test("arrives on the first step whose feet are within arrival_m of the goal, and counts every step", () => {
    const states = run(walk, 300, gameplay);
    const first = states.findIndex((s) => s.distance_m <= 2);
    expect(first).toBeGreaterThan(0);
    expect((states[first - 1] as Play).distance_m).toBeGreaterThan(2);
    states.forEach((s, i) => {
      expect(s.steps).toBe(i);
      expect(s.arrived_step).toBe(i < first ? undefined : first);
    });
    const [x, y, z] = feetOf((states[first] as Play).player);
    expect((states[first] as Play).distance_m).toBeCloseTo(Math.hypot(x, y, z + 5), 12);
  });

  test("keeps the arrival step after walking on past the goal", () => {
    const states = run(walk, 600, gameplay);
    const last = states[states.length - 1] as Play;
    expect(last.distance_m).toBeGreaterThan(2);
    expect(last.arrived_step).toBe(states.findIndex((s) => s.distance_m <= 2));
  });

  test("does not arrive outside the radius, nor without arrival_m (a schema 1.1 world) or gameplay", () => {
    expect(
      run(stand, 120, gameplay).every((s) => s.arrived_step === undefined && s.distance_m > 4.9),
    ).toBe(true);
    const { arrival_m: _, ...older } = gameplay;
    expect(run(walk, 300, older).every((s) => s.arrived_step === undefined)).toBe(true);
    const none = run(walk, 10, undefined);
    expect(none.every((s) => s.arrived_step === undefined && s.distance_m === Infinity)).toBe(true);
  });

  test("arrives at exactly arrival_m: the radius is inclusive", () => {
    const at = { ...gameplay, goal: { ...gameplay.goal, position: [0, 0, -2] as const } };
    const [start, after] = run(stand, 1, at);
    expect(start?.distance_m).toBe(2);
    expect(after?.distance_m).toBe(2);
    expect(after?.arrived_step).toBe(1);
  });

  test("replays to the same states and the same arrival", () => {
    expect(run(walk, 300, gameplay)).toEqual(run(walk, 300, gameplay));
  });
});

test("formatDistance shows whole metres from 10 m and rounds tenths up below", () => {
  expect(formatDistance(193.6)).toBe("194 m");
  expect(formatDistance(10)).toBe("10 m");
  expect(formatDistance(2.01)).toBe("2.1 m");
  expect(formatDistance(2)).toBe("2.0 m");
  expect(formatDistance(0.243)).toBe("0.3 m");
});

test("formatTime shows steps as minutes, seconds and hundredths", () => {
  expect(formatTime(0, DT)).toBe("0:00.00");
  expect(formatTime(3902, DT)).toBe("1:05.03");
  expect(formatTime(3599, DT)).toBe("0:59.98");
  expect(formatTime(3600, DT)).toBe("1:00.00");
  expect(formatTime(60 * 60 * 61, DT)).toBe("61:00.00");
});
