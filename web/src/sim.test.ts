import { expect, test } from "vitest";
import { DT } from "./loop";
import { type InputFrame, RUN_MPS, type SimWorld, type State, step, WALK_MPS } from "./sim";

const WORLD: SimWorld = { bounds: { min: [-50, -5, -50], max: [50, 20, 50] } };
const START: State = { position: [0, 1.62, 0], yaw: 0, pitch: 0 };
const IDLE: InputFrame = { forward: 0, right: 0, run: false, yaw: 0, pitch: 0 };

function hold(input: InputFrame, steps: number, from = START): State {
  let state = from;
  for (let n = 0; n < steps; n++) state = step(state, input, DT, WORLD);
  return state;
}

test("walks north (−Z) at 1.4 m/s and runs at 3.0 m/s", () => {
  const walked = hold({ ...IDLE, forward: 1 }, 60).position;
  expect(walked[0]).toBeCloseTo(0, 12);
  expect(walked[1]).toBeCloseTo(1.62, 12);
  expect(walked[2]).toBeCloseTo(-WALK_MPS, 12);
  expect(hold({ ...IDLE, forward: 1, run: true }, 60).position[2]).toBeCloseTo(-RUN_MPS, 12);
});

test("moving diagonally is no faster than straight", () => {
  const [x, , z] = hold({ ...IDLE, forward: 1, right: 1 }, 60).position;
  expect(Math.hypot(x, z)).toBeCloseTo(WALK_MPS, 12);
  expect(x).toBeGreaterThan(0);
});

test("turning right a quarter turn walks east (+X)", () => {
  const turned = step(START, { ...IDLE, yaw: -Math.PI / 2 }, DT, WORLD);
  const [x, , z] = hold({ ...IDLE, forward: 1 }, 60, turned).position;
  expect(x).toBeCloseTo(WALK_MPS, 12);
  expect(z).toBeCloseTo(0, 12);
});

test("looking up walks up the view direction", () => {
  const up = step(START, { ...IDLE, pitch: Math.PI / 6 }, DT, WORLD);
  const [, y, z] = hold({ ...IDLE, forward: 1 }, 60, up).position;
  expect(y - 1.62).toBeCloseTo(WALK_MPS / 2, 12);
  expect(z).toBeCloseTo((-WALK_MPS * Math.sqrt(3)) / 2, 12);
});

test("keeps the pose inside the world bounds and pitch short of straight up or down", () => {
  const far = hold({ ...IDLE, forward: 1, right: -1, run: true }, 60 * 60);
  expect(far.position).toEqual([-50, 1.62, -50]);
  expect(step(START, { ...IDLE, pitch: 10 }, DT, WORLD).pitch).toBeLessThan(Math.PI / 2);
  expect(step(START, { ...IDLE, pitch: -10 }, DT, WORLD).pitch).toBeGreaterThan(-Math.PI / 2);
});

test("idle input leaves the pose unchanged", () => {
  expect(hold(IDLE, 600)).toStrictEqual(START);
});
