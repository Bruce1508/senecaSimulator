import { Group, Mesh, PlaneGeometry } from "three";
import { expect, test } from "vitest";
import { fallenLeaves, Ground, SHED_REACH, TILE_M, tilesAround, tufts } from "./groundcover";
import type { Plant, TreeKind } from "./plants";

/** A flat square of a surface, `size` wide around (x, z) at height y; `tilt` stands it up. */
function slab(name: string, x: number, y: number, z: number, size: number, tilt = 0): Mesh {
  const mesh = new Mesh(new PlaneGeometry(size, size).rotateX(-Math.PI / 2 + tilt));
  mesh.position.set(x, y, z);
  // GLTFLoader drops the slash from `name` and keeps the whole name here.
  mesh.name = name.replace("/", "");
  mesh.userData.name = name;
  return mesh;
}
const world = (...meshes: Mesh[]) => new Ground(new Group().add(...meshes));

const maple: Plant<TreeKind> = { x: 0, y: 1, z: 0, height: 9, radius: 3, kind: "maple" };

test("the topmost ground answers, with its name, height and upward normal; other meshes and walls do not", () => {
  const ground = world(
    slab("ground/grass", 0, 1, 0, 20),
    slab("ground/pavers", 0, 1.15, 0, 4),
    slab("roof", 0, 9, 0, 20),
    slab("ground/works", 5, 1, 0, 3, Math.PI / 2),
  );
  expect(ground.at(0.5, 0.5)?.surface).toBe("pavers");
  expect(ground.at(0.5, 0.5)?.y).toBeCloseTo(1.15, 6);
  expect(ground.at(5, 0)?.surface).toBe("grass");
  expect(ground.at(5, 0)?.normal.y).toBeCloseTo(1, 6);
  expect(ground.at(50, 0)).toBeUndefined();
  expect(world().at(0, 0)).toBeUndefined();
});

test("tufts grow on lawns and meadows only, the same each time a tile is asked for", () => {
  const ground = world(
    slab("ground/grass", 0, 1, 0, 40),
    slab("ground/pavers", TILE_M / 2, 1.1, TILE_M / 2, 2),
  );
  const grown = tufts(ground, 0, 0);
  expect(grown.length).toBeGreaterThan(100);
  expect(grown).toEqual(tufts(ground, 0, 0));
  for (const { x, y, z, size } of grown) {
    expect(ground.at(x, z)?.surface).toBe("grass");
    expect(y).toBeLessThan(1);
    expect(y).toBeGreaterThan(1 - size);
  }
  expect(tufts(world(slab("ground/concrete", 0, 1, 0, 40)), 0, 0)).toEqual([]);
  const meadow = tufts(world(slab("ground/meadow", 0, 1, 0, 40)), 0, 0);
  expect(meadow.every(({ cell }) => cell === "meadow")).toBe(true);
  expect(Math.min(...meadow.map(({ size }) => size))).toBeGreaterThan(
    Math.max(...grown.map(({ size }) => size)),
  );
});

test("leaves lie on the modelled ground around their tree, thicker near the trunk; evergreens drop none", () => {
  const ground = world(slab("ground/grass", 0, 1, 0, 4), slab("ground/concrete", 7, 1, 0, 10));
  const leaves = fallenLeaves(ground, maple);
  expect(leaves.length).toBeGreaterThan(50);
  expect(leaves).toEqual(fallenLeaves(ground, maple));
  for (const { x, y, z } of leaves) {
    expect(ground.at(x, z)).toBeDefined();
    expect(y - 1).toBeGreaterThan(0);
    expect(y - 1).toBeLessThanOrEqual(0.05);
    expect(Math.hypot(x, z)).toBeLessThan((SHED_REACH + 0.25) * maple.radius);
  }
  const lawn = fallenLeaves(world(slab("ground/grass", 0, 1, 0, 40)), maple);
  const within = (r: number) => lawn.filter(({ x, z }) => Math.hypot(x, z) < r).length;
  const [inner, all] = [within(maple.radius), within(2 * maple.radius)];
  expect(inner / maple.radius ** 2).toBeGreaterThan((all - inner) / (3 * maple.radius ** 2));
  expect(fallenLeaves(ground, { ...maple, kind: "spruce" })).toEqual([]);
});

test("paving is swept, except along a curb", () => {
  const paved = world(slab("ground/asphalt", 0, 1, 0, 40));
  const curbed = world(
    slab("ground/asphalt", 0, 1, 0, 40),
    ...Array.from({ length: 13 }, (_, i) => slab("ground/concrete", i - 6, 1.15, 0, 0.3)),
  );
  const low = (g: Ground) =>
    fallenLeaves(g, maple).filter(({ y, z }) => y < 1.1 && Math.abs(z) < 0.35).length;
  expect(low(curbed)).toBeGreaterThan(low(paved));
});

test("the tiles around the eye come nearest first, so a full mesh never leaves the player's own lawn bare", () => {
  const [x, z, reach] = [9.3, -6.1, 16];
  const tiles = tilesAround(x, z, reach);
  const away = ([i, k]: readonly [number, number]) =>
    Math.hypot(
      Math.max(i * TILE_M - x, x - (i + 1) * TILE_M, 0),
      Math.max(k * TILE_M - z, z - (k + 1) * TILE_M, 0),
    );
  const d = tiles.map(away);
  expect(d).toEqual(d.toSorted((a, b) => a - b));
  expect(d.every((v) => v < reach)).toBe(true);
  expect(new Set(tiles.map(String)).size).toBe(tiles.length);
  for (let a = 0; a < 2 * Math.PI; a += 0.1)
    for (const r of [0, 8, 15.9]) {
      const tile = [x + r * Math.cos(a), z + r * Math.sin(a)].map((v) => Math.floor(v / TILE_M));
      expect(tiles.map(String)).toContain(String(tile));
    }
});
