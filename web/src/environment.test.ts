import { BoxGeometry, DirectionalLight, Mesh, MeshStandardMaterial, Texture, Vector3 } from "three";
import { expect, test } from "vitest";
import { prepareMeshes, shadowFollower } from "./environment";
import { parseStop, percentile } from "./perf";
import { NEAR_BOX_M, NEAR_MAP_PX, NEAR_STEP_TEXELS, SUN, shadowCentre } from "./sun";

const STEP = (NEAR_STEP_TEXELS * NEAR_BOX_M) / NEAR_MAP_PX;

test("the shadow map is marked for one re-render when the box moves a cell, not while the view stays in it", () => {
  const sun = new DirectionalLight();
  const shadowMap = { needsUpdate: false };
  const follow = shadowFollower(sun, shadowMap);
  const at = new Vector3(5, 0, 5);
  follow(at);
  expect(shadowMap.needsUpdate).toBe(true);
  expect(sun.shadow.needsUpdate).toBe(shadowMap.needsUpdate);
  expect(sun.target.position.equals(shadowCentre(at))).toBe(true);
  expect(sun.position.clone().sub(sun.target.position).normalize().dot(SUN.direction)).toBeCloseTo(
    1,
    9,
  );
  shadowMap.needsUpdate = false;
  sun.shadow.needsUpdate = false;
  follow(at.clone());
  follow(new Vector3(5.5, 0.2, 4.6));
  expect(shadowMap.needsUpdate).toBe(false);
  expect(sun.shadow.needsUpdate).toBe(shadowMap.needsUpdate);
  follow(at.clone().addScaledVector(SUN.across, STEP));
  expect(shadowMap.needsUpdate).toBe(true);
  expect(sun.shadow.needsUpdate).toBe(shadowMap.needsUpdate);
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
