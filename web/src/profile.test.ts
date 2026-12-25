import { expect, test } from "vitest";
import { type ProfileFrame, worstIntervals } from "./profile";

const frame = (
  at_ms: number,
  delta_ms: number,
  more: Partial<ProfileFrame> = {},
): ProfileFrame => ({
  at_ms,
  delta_ms,
  phase: "steady",
  mode: "walk",
  cpu_ms: {},
  steps: 1,
  dropped_ms: 0,
  new_patches: 0,
  upload_bytes: 0,
  new_programs: 0,
  shadows: [],
  camera_m: 0,
  camera_deg: 0,
  ...more,
});

test("the worst waits come first, each blamed on the frame before it and the measures it overlaps", () => {
  const frames = [
    frame(100, 16),
    frame(116, 16, { cpu_ms: { vegetation: 30, hud: 0.2 }, new_patches: 4, upload_bytes: 80 }),
    frame(156, 40, { cpu_ms: { render: 2 }, shadows: ["near"] }),
    frame(256, 100),
  ];
  const [longest, next] = worstIntervals(
    frames,
    [
      { name: "avatar", startTime: 200, duration: 500 },
      { name: "sky", startTime: 0, duration: 100 },
    ],
    2,
  );
  expect(longest).toMatchObject({ at_ms: 256, delta_ms: 100 });
  expect(longest?.causes).toEqual([
    "avatar 56.0 ms",
    "render 2.0 ms",
    "shadows redrawn: near",
    "unknown 98.0 ms",
  ]);
  expect(next?.causes, "the page's own work explains this one").toEqual([
    "vegetation 30.0 ms",
    "4 new patches",
    "80 bytes to upload",
  ]);
});

test("the first frame has none before it to blame", () => {
  expect(worstIntervals([frame(20, 20)], [])[0]?.causes).toEqual(["unknown 20.0 ms"]);
});
