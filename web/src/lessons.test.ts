import { expect, test } from "vitest";
import { Lessons } from "./lessons";

const still = { forward: 0, right: 0, run: false, yaw: 0, pitch: 0 } as const;

test("a hint stays through a tap or a nudge and leaves after real use", () => {
  const lessons = new Lessons();
  lessons.practise({ ...still, forward: 1 }, 0.5);
  lessons.practise({ ...still, yaw: 0.1 }, 0);
  expect(lessons.learned).toBe("");
  lessons.practise({ ...still, forward: 1 }, 3);
  expect(lessons.learned).toBe("move");
  lessons.practise({ ...still, yaw: -0.4, pitch: 0.2 }, 0);
  expect(lessons.learned).toBe("move look");
});

test("running also teaches moving; Shift without moving and sliding without a key teach nothing", () => {
  const lessons = new Lessons();
  lessons.practise({ ...still, run: true }, 5);
  lessons.practise(still, 5);
  expect(lessons.learned).toBe("");
  lessons.practise({ ...still, right: -1, run: true }, 5);
  expect(lessons.learned).toBe("run move");
});

test("a hint nobody uses leaves after a minute of play, counted from when it was shown", () => {
  const lessons = new Lessons();
  for (let step = 1; step < 3600; step++) lessons.practise(still, 0);
  expect(lessons.over).toBe(false);
  lessons.practise(still, 0);
  expect(lessons.over).toBe(true);
  expect(new Lessons().over).toBe(false);
});
