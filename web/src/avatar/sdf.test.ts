import { expect, test } from "vitest";
import { connect, layersOf, type Region, roundCone, sample } from "./sdf";

test("a surface is the same to the bit however its layers are shared out, and in whatever order they are sampled", () => {
  const field = roundCone([0, 0, -0.1], [0.05, 0.1, 0.12], 0.06, 0.03);
  const region: Region = { min: [-0.1, -0.1, -0.2], max: [0.12, 0.16, 0.2], cell: 0.012 };
  const layers = layersOf(region);
  const whole = connect(region, [sample(field, region, 0, layers)]);
  expect(whole.index.length).toBeGreaterThan(300);
  for (const run of [1, 2, 5]) {
    const starts = Array.from({ length: Math.ceil(layers / run) }, (_, i) => i * run);
    const sheets = starts
      .toReversed()
      .map((from) => sample(field, region, from, Math.min(from + run, layers)))
      .toReversed();
    expect(connect(region, sheets), `runs of ${run} layers`).toEqual(whole);
  }
});
