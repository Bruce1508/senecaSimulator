import {
  Box3,
  BoxGeometry,
  DirectionalLight,
  type Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Texture,
  Vector3,
} from "three";
import { expect, test } from "vitest";
import {
  forest,
  prepareMeshes,
  SHADOW_BOX_M,
  SHADOW_MAP_PX,
  SHADOW_STEP_TEXELS,
  SUN,
  shadowCentre,
  shadowFollower,
  shrubbery,
} from "./environment";
import { gpuBytes, parseStop, percentile } from "./perf";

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

const meshes = (group: Group): InstancedMesh[] =>
  group.children.map((m) => {
    if (!(m instanceof InstancedMesh)) throw new Error("plants must be instanced meshes");
    return m;
  });

const box = (mesh: InstancedMesh) => {
  mesh.geometry.computeBoundingBox();
  return mesh.geometry.boundingBox ?? new Box3();
};

test("forest places one trunk per tree and a crown as wide as measured, conical where it is narrow for its height", () => {
  const records = new Float32Array(
    [
      [0, 2, 0, 5, 2],
      [10, 2, -1, 10, 2],
      [20, 2, -2, 6, 3],
    ].flat(),
  );
  const [trunk, round, cone] = meshes(forest(records)) as [
    InstancedMesh,
    InstancedMesh,
    InstancedMesh,
  ];
  expect([trunk.count, round.count, cone.count]).toEqual([3, 2, 1]);
  expect([trunk, round, cone].every((m) => m.castShadow)).toBe(true);
  const m = new Matrix4();
  const at = new Vector3();
  trunk.getMatrixAt(1, m);
  expect(at.setFromMatrixPosition(m).toArray()).toEqual([10, 2, -1]);
  expect(at.setFromMatrixScale(m).x).toBeCloseTo(10, 5);
  cone.getMatrixAt(0, m);
  expect(at.setFromMatrixPosition(m).toArray()).toEqual([10, 2, -1]);
  round.getMatrixAt(1, m);
  const scale = new Vector3().setFromMatrixScale(m);
  for (const [k, v] of [3, 6, 3].entries()) expect(scale.getComponent(k)).toBeCloseTo(v, 5);
  expect(box(trunk).min.y).toBeCloseTo(0, 6);
  for (const crown of [round, cone]) {
    const { min, max } = box(crown);
    expect(max.y).toBeGreaterThan(0.9);
    expect(max.y).toBeLessThan(1.2);
    expect(Math.max(max.x, max.z, -min.x, -min.z)).toBeLessThan(1.4);
  }
});

test("shrubbery draws narrow plants as grasses and the rest as shrubs, inside their recorded radius", () => {
  const records = new Float32Array(
    [
      [0, 1, 0, 0.5, 0.225],
      [4, 1, 0, 0.5, 0.4],
      [8, 1, 0, 0.6, 0.42],
    ].flat(),
  );
  const [grass, shrub] = meshes(shrubbery(records)) as [InstancedMesh, InstancedMesh];
  expect([grass.count, shrub.count]).toEqual([1, 2]);
  expect([grass, shrub].some((m) => m.castShadow)).toBe(false);
  // The bake keeps the recorded radius off the paving and the walk (ground.check_shrubs); leaves drawn past it reached 1.2 radii.
  for (const { geometry } of [grass, shrub]) {
    const at = geometry.getAttribute("position");
    const reach = Array.from({ length: at.count }, (_, i) => Math.hypot(at.getX(i), at.getZ(i)));
    expect(Math.max(...reach)).toBeLessThanOrEqual(1.000001);
    expect(Math.max(...reach)).toBeGreaterThan(0.9);
  }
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

test("render meshes receive shadows; terrain and nodes with extras.shadow false cast none; only metallic materials get the sky; textures are filtered along the view", () => {
  const box = new BoxGeometry();
  const mesh = (
    name: string,
    material: MeshStandardMaterial,
    userData: Record<string, unknown> = {},
  ) => {
    const m = new Mesh(box, material);
    m.name = name;
    m.userData = userData;
    return m;
  };
  const metal = new MeshStandardMaterial({ metalness: 0.6 });
  const paving = new Texture();
  const wall = new MeshStandardMaterial({ metalness: 0, map: paving });
  const terrain = mesh("terrain", wall);
  const louvre = mesh("louvre", metal, { shadow: false });
  const column = mesh("column", wall, { shadow: true });
  const plain = mesh("building", wall);
  const root = new Mesh().add(terrain, louvre, column, plain);
  const sky = new Texture();
  prepareMeshes(root, sky);
  expect([terrain, louvre, column, plain].map((m) => m.receiveShadow)).toEqual([
    true,
    true,
    true,
    true,
  ]);
  expect([terrain, louvre, column, plain].map((m) => m.castShadow)).toEqual([
    false,
    false,
    true,
    true,
  ]);
  expect(metal.envMap).toBe(sky);
  expect(wall.envMap).toBeNull();
  expect(paving.anisotropy).toBeGreaterThan(1);
});

test("a camera stop is five numbers; anything else is refused, and no stop is no stop", () => {
  expect(parseStop("")).toBeUndefined();
  expect(parseStop("?replay=route.json&stop=1,2.5,-3,0.3,-0.1")).toEqual({
    position: [1, 2.5, -3],
    yaw: 0.3,
    pitch: -0.1,
  });
  for (const bad of ["?stop=1,2,3,4", "?stop=1,2,3,4,x", "?stop=", "?stop=1,2,3,4,5,6"])
    expect(() => parseStop(bad)).toThrow(/expected x,y,z,yaw,pitch/);
});
