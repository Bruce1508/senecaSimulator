import type { BufferGeometry } from "three";
import { describe, expect, test } from "vitest";
import { CELLS } from "./plantatlas";
import {
  readPlants,
  SHRUB_KINDS,
  SHRUB_VARIANTS,
  shrubByShape,
  shrubModel,
  TREE_KINDS,
  TREE_SIZES,
  treeByShape,
  treeModel,
  treeVariant,
} from "./plants";

const triangles = (g: BufferGeometry) => (g.index?.count ?? 0) / 3;

/** The furthest a model reaches from its axis, its top and its foot, in crown radii and heights. */
function reach(g: BufferGeometry) {
  const at = g.getAttribute("position");
  const points = Array.from({ length: at.count }, (_, i) => i);
  return {
    across: Math.max(...points.map((i) => Math.hypot(at.getX(i), at.getZ(i)))),
    top: Math.max(...points.map((i) => at.getY(i))),
    foot: Math.min(...points.map((i) => at.getY(i))),
  };
}

const trees = TREE_KINDS.flatMap((kind) =>
  TREE_SIZES.map((_, v) => ({ name: `${kind}:${v}`, build: () => treeModel(kind, v) })),
);
const shrubs = SHRUB_KINDS.flatMap((kind) =>
  Array.from({ length: SHRUB_VARIANTS }, (_, v) => ({
    name: `${kind}:${v}`,
    build: () => shrubModel(kind, v),
  })),
);

describe.each([
  { what: "tree", models: trees, near: 5000, mid: 1000 },
  { what: "bed plant", models: shrubs, near: 700, mid: 120 },
])("$what models", ({ models, near, mid }) => {
  test.each(models)("$name stays inside its record and its triangle budget", ({ build }) => {
    const model = build();
    // The bake keeps the recorded radius off the paving and the walk (ground.check_shrubs).
    for (const g of [model.near, model.mid]) {
      const { across, top, foot } = reach(g);
      expect(across).toBeLessThanOrEqual(1.000001);
      expect(across).toBeGreaterThan(0.85);
      expect(top).toBeLessThanOrEqual(1.000001);
      expect(top).toBeGreaterThan(0.85);
      // It starts in the ground, not over it.
      expect(foot).toBeLessThanOrEqual(0.06);
    }
    expect(triangles(model.near)).toBeLessThanOrEqual(near);
    expect(triangles(model.mid)).toBeLessThanOrEqual(mid);
    expect(triangles(model.mid)).toBeLessThan(triangles(model.near) / 2);
  });
});

test("a tree's trunk goes a little into the ground", () => {
  for (const { build } of trees) expect(reach(build().near).foot).toBeLessThan(-0.005);
});

test("the crown of a single-trunk lawn or street tree starts above the ground, over a grown one's people can walk", () => {
  for (const kind of ["maple", "sugar_maple", "honey_locust", "linden", "oak"] as const) {
    TREE_SIZES.forEach((height, v) => {
      const { near } = treeModel(kind, v);
      const [at, plant] = [near.getAttribute("position"), near.getAttribute("plant")];
      const leaves = Array.from({ length: at.count }, (_, i) => i)
        .filter((i) => plant.getZ(i) > 0)
        .map((i) => at.getY(i) * height)
        .sort((a, b) => a - b);
      const start = leaves[Math.floor(leaves.length * 0.02)];
      expect(start, `${kind}, ${height} m: 2 % of its leaves hang lower, m`).toBeGreaterThan(
        height > 6 ? 1.6 : 1.1,
      );
    });
  }
});

test("a model is the same at every load, and its variants differ", () => {
  const position = (v: number) => treeModel("maple", v).near.getAttribute("position").array;
  expect(position(0)).toEqual(position(0));
  expect(position(0)).not.toEqual(position(1));
});

test("a tall tree takes the grown form, a small one either young form", () => {
  expect([treeVariant(12, 0.1), treeVariant(5, 0.1), treeVariant(5, 0.9)]).toEqual([2, 0, 1]);
});

test("a record's kind is a name of `kinds`; without kinds the shape chooses", () => {
  const fields = ["x", "y", "z", "height", "radius", "kind"];
  const data = new Float32Array([1, 2, 3, 8, 3, 1, 4, 5, 6, 9, 2, 0]);
  expect(
    readPlants({ data, fields, kinds: ["pine", "oak"] }, TREE_KINDS, treeByShape).map(
      ({ x, kind }) => [x, kind],
    ),
  ).toEqual([
    [1, "oak"],
    [4, "pine"],
  ]);
  const old = new Float32Array([0, 0, 0, 10, 2, 0, 0, 0, 10, 4]);
  expect(readPlants({ data: old }, TREE_KINDS, treeByShape).map(({ kind }) => kind)).toEqual([
    "spruce",
    "linden",
  ]);
  const beds = new Float32Array([0, 0, 0, 0.5, 0.225, 0, 0, 0, 0.5, 0.4]);
  expect(readPlants({ data: beds }, SHRUB_KINDS, shrubByShape).map(({ kind }) => kind)).toEqual([
    "feather_grass",
    "spirea",
  ]);
});

test("a kind without a model, or an index past the kinds, is an error", () => {
  const fields = ["x", "y", "z", "height", "radius", "kind"];
  const read = (kind: number, kinds: string[]) =>
    readPlants(
      { data: new Float32Array([0, 0, 0, 5, 2, kind]), fields, kinds },
      TREE_KINDS,
      treeByShape,
    );
  expect(() => read(0, ["palm"])).toThrow(/palm/);
  expect(() => read(3, ["oak"])).toThrow();
});

test("no two pictures of the atlas overlap", () => {
  const cells = Object.values(CELLS);
  for (const [i, a] of cells.entries())
    for (const b of cells.slice(i + 1))
      expect(
        a.x + a.size <= b.x || b.x + b.size <= a.x || a.y + a.size <= b.y || b.y + b.size <= a.y,
      ).toBe(true);
});
