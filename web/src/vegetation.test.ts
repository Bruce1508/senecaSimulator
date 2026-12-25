import { BatchedMesh, BoxGeometry, type Camera, MeshLambertMaterial, Vector3 } from "three";
import { expect, test } from "vitest";
import { tilesAround } from "./groundcover";
import type { Plant, TreeKind } from "./plants";
import {
  field,
  type Patch,
  PlantBatch,
  plantTrees,
  REGATHER_M,
  SHRUB_REACH,
  shares,
  TREE_REACH,
} from "./vegetation";

test.each([
  { name: "trees", reach: TREE_REACH, heights: [3, 8, 18] },
  { name: "bed plants", reach: SHRUB_REACH, heights: [0.2, 0.8, 2.5] },
])(
  "$name dissolve from level to level: the shares always make one plant and never jump",
  ({ reach, heights }) => {
    for (const height of heights) {
      let last = shares(reach, height, 0);
      expect(last).toEqual({ near: 1, mid: 0, far: 0 });
      for (let d = 0; d < 300; d += 0.05) {
        const now = shares(reach, height, d);
        expect(now.near + now.mid + now.far).toBeCloseTo(1, 9);
        for (const level of ["near", "mid", "far"] as const) {
          expect(now[level]).toBeGreaterThanOrEqual(0);
          expect(Math.abs(now[level] - last[level])).toBeLessThan(0.06);
        }
        last = now;
      }
      expect(last.far).toBe(1);
    }
  },
);

const tree = (x: number, height = 8): Plant<TreeKind> => ({
  x,
  y: 0,
  z: 0,
  height,
  radius: 3,
  kind: "maple",
});

test("a batch shows every level that has a share, before it is needed; its shadows are the mid models", () => {
  const plants = [5, 20, 40, 68, 200].map((x) => tree(x));
  const { planted, models } = plantTrees(plants);
  const batch = new PlantBatch(planted, models, TREE_REACH, new MeshLambertMaterial());
  const visible = () =>
    plants.map((_, i) => [2 * i, 2 * i + 1].map((id) => batch.getVisibleAt(id)));
  batch.update(new Vector3());
  expect(visible()).toEqual([
    [true, false],
    [true, true],
    [false, true],
    [false, true],
    [false, false],
  ]);
  // Between two updates the eye moves less than the margin the levels are shown ahead by.
  for (const step of [0.9, -0.9])
    plants.forEach((plant, i) => {
      const { near, mid } = shares(TREE_REACH, plant.height, plant.x + step);
      const [shownNear, shownMid] = visible()[i] ?? [];
      if (near > 0) expect(shownNear).toBe(true);
      if (mid > 0) expect(shownMid).toBe(true);
    });

  const before = visible();
  let cast: boolean[][] = [];
  const original = BatchedMesh.prototype.onBeforeShadow;
  BatchedMesh.prototype.onBeforeShadow = () => {
    cast = visible();
  };
  try {
    const camera = {} as Camera;
    const args = [null, null, camera, camera, null, null, null] as unknown as Parameters<
      BatchedMesh["onBeforeShadow"]
    >;
    batch.onBeforeShadow(...args);
  } finally {
    BatchedMesh.prototype.onBeforeShadow = original;
  }
  expect(cast).toEqual(plants.map(() => [false, true]));
  expect(visible()).toEqual(before);
});

test("a tree looks the same whatever its place among the records", () => {
  const [a, b] = [tree(3), tree(9, 14)];
  const look = (plants: Plant<TreeKind>[]) =>
    new Map(plantTrees(plants).planted.map(({ plant, ...rest }) => [plant.x, rest]));
  expect(look([a, b])).toEqual(look([b, a]));
  expect(look([a, b]).get(3)).not.toEqual(look([a, b]).get(9));
});

/** A field over 4 m tiles, one instance each, that counts the patches it makes. */
function tiled() {
  const work = { patches: 0, bytes: 0 };
  const cache = new Map<string, Patch>();
  const { mesh, update } = field(
    "tiles",
    new BoxGeometry(),
    new MeshLambertMaterial(),
    1000,
    14,
    function* (eye, reach) {
      for (const [i, k] of tilesAround(eye.x, eye.z, reach)) {
        const made = cache.get(`${i},${k}`);
        const patch = made ?? {
          count: 1,
          matrix: new Float32Array(16).fill(100 * i + k),
          colour: new Float32Array(3).fill(i),
          shift: new Float32Array(2).fill(k),
        };
        if (made === undefined) {
          cache.set(`${i},${k}`, patch);
          work.patches++;
        }
        yield patch;
      }
    },
    work,
  );
  return { mesh, update, work };
}

test("ground cover ahead of the player is made a patch a frame, so gathering it makes none, and shows the same", () => {
  const walked = tiled();
  const eye = new Vector3();
  walked.update(eye);
  for (let frame = 0; frame < 600; frame++) {
    const { patches, bytes } = walked.work;
    eye.x += 5 / 60;
    walked.update(eye);
    const made = walked.work.patches - patches;
    if (walked.work.bytes === bytes) expect(made).toBeLessThanOrEqual(1);
    else {
      expect(made, "a gathering has nothing left to make").toBe(0);
      const fresh = tiled();
      fresh.update(eye);
      expect(walked.mesh.count).toBe(fresh.mesh.count);
      expect(walked.mesh.instanceMatrix.array.slice(0, 16 * fresh.mesh.count)).toEqual(
        fresh.mesh.instanceMatrix.array.slice(0, 16 * fresh.mesh.count),
      );
    }
  }
  expect(eye.x).toBeGreaterThan(10 * REGATHER_M);
});
