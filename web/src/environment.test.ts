import { BoxGeometry, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Vector3 } from "three";
import { expect, test } from "vitest";
import { forest, SHADOW_BOX_M, SHADOW_MAP_PX, SUN, snapToTexel } from "./environment";
import { gpuBytes, percentile } from "./perf";

const TEXEL = SHADOW_BOX_M / SHADOW_MAP_PX;

test("the shadow box moves across the light in whole texels and keeps its depth along it", () => {
  const across = new Vector3(0, 1, 0).cross(SUN).normalize();
  const along = SUN.clone().cross(across);
  for (const at of [
    new Vector3(0, 0, 0),
    new Vector3(12.345, 3.2, -98.76),
    new Vector3(-61.3, 11, 140.02),
  ]) {
    const centre = snapToTexel(at);
    for (const axis of [across, along]) {
      const texels = centre.dot(axis) / TEXEL;
      expect(Math.abs(texels - Math.round(texels))).toBeLessThan(1e-6);
      expect(Math.abs(centre.dot(axis) - at.dot(axis))).toBeLessThanOrEqual(TEXEL / 2 + 1e-9);
    }
    expect(centre.dot(SUN)).toBeCloseTo(at.dot(SUN), 9);
  }
  const a = snapToTexel(new Vector3(5, 0, 5));
  expect(
    snapToTexel(new Vector3(5, 0, 5).addScaledVector(SUN, 3))
      .sub(a)
      .dot(across),
  ).toBeCloseTo(0, 9);
});

test("forest places one trunk per tree and a round or conical crown, scaled by the measured height", () => {
  const records = new Float32Array(
    Array.from({ length: 9 }, (_, i) => [i * 10, 2, -i, 5 + i]).flat(),
  );
  const [trunk, round, cone] = forest(records).children;
  if (
    !(
      trunk instanceof InstancedMesh &&
      round instanceof InstancedMesh &&
      cone instanceof InstancedMesh
    )
  )
    throw new Error("forest must be three instanced meshes");
  expect([trunk.count, round.count, cone.count]).toEqual([9, 6, 3]);
  expect([trunk, round, cone].every((m) => m.castShadow)).toBe(true);
  const m = new Matrix4();
  const at = new Vector3();
  trunk.getMatrixAt(4, m);
  expect(at.setFromMatrixPosition(m).toArray()).toEqual([40, 2, -4]);
  expect(new Vector3().setFromMatrixScale(m).x).toBeCloseTo(9, 5);
  cone.getMatrixAt(1, m);
  expect(at.setFromMatrixPosition(m).toArray()).toEqual([40, 2, -4]);
  trunk.geometry.computeBoundingBox();
  round.geometry.computeBoundingBox();
  expect(trunk.geometry.boundingBox?.min.y).toBeCloseTo(0, 6);
  expect(round.geometry.boundingBox?.max.y).toBeCloseTo(0.98, 2);
});

test("percentile is the nearest rank", () => {
  const values = Array.from({ length: 100 }, (_, i) => 100 - i);
  expect(percentile(values, 95)).toBe(95);
  expect(percentile(values, 99)).toBe(99);
  expect(percentile(values, 100)).toBe(100);
  expect(percentile(values, 0)).toBe(1);
  expect(percentile([7], 50)).toBe(7);
  expect(percentile([], 95)).toBeNaN();
});

test("gpuBytes counts each geometry once and the instance matrices of each instanced mesh", () => {
  const box = new BoxGeometry();
  const bytes =
    Object.values(box.attributes).reduce((n, a) => n + a.array.byteLength, 0) +
    (box.index?.array.byteLength ?? 0);
  const material = new MeshBasicMaterial();
  const root = new Mesh(box, material).add(
    new Mesh(box, material),
    new InstancedMesh(box, material, 5),
  );
  expect(gpuBytes(root)).toEqual({ geometry: bytes + 5 * 16 * 4, shadow_maps: 0 });
});
