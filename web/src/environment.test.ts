import {
  BoxGeometry,
  DirectionalLight,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Vector3,
} from "three";
import { expect, test } from "vitest";
import {
  forest,
  SHADOW_BOX_M,
  SHADOW_MAP_PX,
  SHADOW_STEP_TEXELS,
  SUN,
  shadowCentre,
  shadowFollower,
} from "./environment";
import { gpuBytes, percentile } from "./perf";

const STEP = (SHADOW_STEP_TEXELS * SHADOW_BOX_M) / SHADOW_MAP_PX;

test("the shadow box moves along the light's axes in whole steps of whole texels, staying within a step of the view", () => {
  const across = new Vector3(0, 1, 0).cross(SUN).normalize();
  const along = SUN.clone().cross(across);
  expect(SHADOW_STEP_TEXELS).toBe(Math.round(SHADOW_STEP_TEXELS));
  for (const at of [
    new Vector3(0, 0, 0),
    new Vector3(12.345, 3.2, -98.76),
    new Vector3(-61.3, 11, 140.02),
  ]) {
    const centre = shadowCentre(at);
    for (const axis of [across, along, SUN]) {
      const steps = centre.dot(axis) / STEP;
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
      expect(Math.abs(centre.dot(axis) - at.dot(axis))).toBeLessThanOrEqual(STEP / 2 + 1e-9);
    }
  }
  const a = shadowCentre(new Vector3(5, 0, 5));
  expect(shadowCentre(new Vector3(5.5, 0.2, 4.6)).equals(a)).toBe(true);
  expect(shadowCentre(new Vector3(5, 0, 5).addScaledVector(across, STEP)).equals(a)).toBe(false);
});

test("the shadow map is marked for one re-render when the box moves a cell, not while the view stays in it", () => {
  const sun = new DirectionalLight();
  const shadowMap = { needsUpdate: false };
  const follow = shadowFollower(sun, shadowMap);
  const at = new Vector3(5, 0, 5);
  follow(at);
  expect(shadowMap.needsUpdate).toBe(true);
  expect(sun.target.position.equals(shadowCentre(at))).toBe(true);
  expect(sun.position.clone().sub(sun.target.position).normalize().dot(SUN)).toBeCloseTo(1, 9);
  shadowMap.needsUpdate = false;
  follow(at.clone());
  follow(new Vector3(5.5, 0.2, 4.6));
  expect(shadowMap.needsUpdate).toBe(false);
  const across = new Vector3(0, 1, 0).cross(SUN).normalize();
  follow(at.clone().addScaledVector(across, STEP));
  expect(shadowMap.needsUpdate).toBe(true);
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
