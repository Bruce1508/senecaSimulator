import { expect, test } from "vitest";
import { Input, LOOK_RAD_PER_PX } from "./input";

test("WASD, arrows and Shift map to the movement axes; opposite keys cancel", () => {
  const input = new Input();
  expect(input.sample()).toEqual({ forward: 0, right: 0, run: false, yaw: 0, pitch: 0 });
  input.key("KeyW", true);
  input.key("KeyD", true);
  input.key("ShiftLeft", true);
  expect(input.sample()).toMatchObject({ forward: 1, right: 1, run: true });
  input.key("ArrowDown", true);
  input.key("ArrowLeft", true);
  expect(input.sample()).toMatchObject({ forward: 0, right: 0 });
  input.key("KeyW", false);
  input.key("KeyD", false);
  input.key("ShiftLeft", false);
  expect(input.sample()).toMatchObject({ forward: -1, right: -1, run: false });
});

test("held keys repeat on every step, the mouse movement goes to the next step only", () => {
  const input = new Input();
  input.key("KeyW", true);
  input.look(10, -5);
  input.look(5, 0);
  expect(input.sample()).toEqual({
    forward: 1,
    right: 0,
    run: false,
    yaw: -15 * LOOK_RAD_PER_PX,
    pitch: 5 * LOOK_RAD_PER_PX,
  });
  expect(input.sample()).toEqual({ forward: 1, right: 0, run: false, yaw: 0, pitch: 0 });
});

test("clear forgets held keys and pending look", () => {
  const input = new Input();
  input.key("KeyW", true);
  input.look(10, 10);
  input.clear();
  expect(input.sample()).toEqual({ forward: 0, right: 0, run: false, yaw: 0, pitch: 0 });
});

test("a jump pressed before the input is cleared is forgotten", () => {
  const input = new Input();
  input.key("Space", true);
  input.clear();
  expect(input.sample().jump).toBeUndefined();
});

test("Space jumps on the next step only, once per press however long it is held", () => {
  const input = new Input();
  input.key("Space", true);
  expect(input.sample().jump).toBe(true);
  expect(input.sample().jump).toBeUndefined();
  input.key("Space", true);
  expect(input.sample().jump).toBeUndefined();
  input.key("Space", false);
  input.key("Space", true);
  expect(input.sample().jump).toBe(true);
});

test("a held Space says so on every step, for the height of the jump", () => {
  const input = new Input();
  input.key("Space", true);
  expect(input.sample()).toMatchObject({ jump: true, hold: true });
  expect(input.sample().hold).toBe(true);
  input.key("Space", false);
  expect(input.sample().hold).toBeUndefined();
});

test("R changes between a walk and a jog, once per press, and losing the mouse keeps it", () => {
  const input = new Input();
  input.key("KeyR", true);
  input.key("KeyR", true);
  expect(input.sample().jog).toBe(true);
  input.clear();
  expect(input.sample().jog).toBe(true);
  input.key("KeyR", true);
  expect(input.sample().jog).toBeUndefined();
});

test("X crouches and stands up again; a jump and a run stand up too", () => {
  const input = new Input();
  const tap = (code: string) => {
    input.key(code, true);
    input.key(code, false);
  };
  tap("KeyX");
  expect(input.sample().crouch).toBe(true);
  tap("KeyX");
  expect(input.sample().crouch).toBeUndefined();
  for (const code of ["Space", "ShiftLeft"]) {
    tap("KeyX");
    expect(input.sample().crouch).toBe(true);
    tap(code);
    expect(input.sample().crouch).toBeUndefined();
  }
});
