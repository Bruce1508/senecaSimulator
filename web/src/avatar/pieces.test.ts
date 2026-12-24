import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { beforeAll, expect, test } from "vitest";
import { type Appearance, choices, DEFAULT, parse } from "./appearance";
import { packWeights } from "./build";
import { levelHem, type Piece, painted, pieces } from "./pieces";
import type { Surface } from "./sdf";
import { ZONES } from "./wardrobe";

const TRIANGLE_LIMIT = 80_000;
const cache = new Map<string, unknown>();
const built = new Map<string, Piece[]>();

/** Looks that between them wear every shape there is. */
const LOOKS: Record<string, Partial<Record<keyof Appearance, string>>> = {
  default: {},
  varsity: {
    frame: "fem",
    build: "slim",
    face: "soft",
    hair: "ponytail",
    top: "varsity",
    bottom: "joggers",
    shoes: "hightops",
    bag: "none",
    hat: "cap",
  },
  sweater: {
    frame: "even",
    build: "sturdy",
    face: "round",
    hair: "curls",
    top: "sweater",
    shoes: "boots",
    bag: "rolltop",
    hat: "beanie",
  },
  tee: { frame: "fem", hair: "bob", top: "tee", bottom: "shorts" },
  buzz: { build: "slim", hair: "buzz", top: "tee", bottom: "shorts", bag: "none", shoes: "boots" },
};

beforeAll(async () => {
  for (const [name, change] of Object.entries(LOOKS)) {
    const look = parse({ ...DEFAULT, ...change });
    if (look === undefined) throw new Error(`${name} does not parse`);
    built.set(name, await pieces(look, cache));
  }
}, 600_000);

test("the looks under test wear every shape", () => {
  for (const c of [
    "frame",
    "build",
    "face",
    "hair",
    "top",
    "bottom",
    "shoes",
    "bag",
    "hat",
  ] as const)
    expect(new Set(Object.values(LOOKS).map((l) => l[c] ?? DEFAULT[c])), c).toEqual(
      new Set(choices(c)),
    );
});

test("every mesh is finite, indexes its own vertices, and hangs on bones whose weights sum to 1", () => {
  for (const [look, list] of built)
    for (const p of list) {
      const n = p.positions.length / 3;
      const at = `${look}: ${p.name}`;
      expect(n, at).toBeGreaterThan(0);
      expect(p.positions.every(Number.isFinite), at).toBe(true);
      expect(p.normals.every(Number.isFinite), at).toBe(true);
      expect(
        p.index.every((v) => v < n),
        at,
      ).toBe(true);
      expect(
        p.zone.every((z) => z < ZONES.length),
        at,
      ).toBe(true);
      let worst = 0;
      const packed = packWeights(p.skinWeight);
      for (let v = 0; v < n; v++) {
        const sum = [0, 1, 2, 3].reduce((s, k) => s + (p.skinWeight[4 * v + k] ?? 0), 0);
        worst = Math.max(worst, Math.abs(sum - 1));
        const bytes = [0, 1, 2, 3].reduce((s, k) => s + (packed[4 * v + k] ?? 0), 0);
        if (bytes !== 255) throw new Error(`${at}: packed weights of vertex ${v} sum to ${bytes}`);
      }
      expect(worst, at).toBeLessThan(1e-4);
    }
});

test(`no look draws more than ${TRIANGLE_LIMIT} triangles`, () => {
  for (const [look, list] of built)
    expect(
      list.reduce((s, p) => s + p.index.length / 3, 0),
      look,
    ).toBeLessThan(TRIANGLE_LIMIT);
});

test("no hole shows: from every side, the first surface a ray meets faces it", () => {
  const ray = new Ray();
  for (const [look, list] of built) {
    // Level rays: from above or below they would look into the sleeves, which are open.
    const geometry = new BufferGeometry();
    const positions: number[] = [];
    const index: number[] = [];
    for (const p of list) {
      const base = positions.length / 3;
      for (const v of p.positions) positions.push(v);
      for (const v of p.index) index.push(base + v);
    }
    geometry.setAttribute("position", new BufferAttribute(Float32Array.from(positions), 3));
    geometry.setIndex(index);
    const bvh = new MeshBVH(geometry);
    let hits = 0;
    const holes: string[] = [];
    for (let turn = 0; turn < 24; turn++)
      for (let y = 0.03; y < 1.76; y += 0.0173)
        for (let across = -0.2; across <= 0.2; across += 0.0137) {
          const a = (turn / 24) * Math.PI * 2;
          const out = new Vector3(Math.sin(a), 0, Math.cos(a));
          const side = new Vector3(out.z, 0, -out.x);
          ray.origin.copy(out).multiplyScalar(2).addScaledVector(side, across).setY(y);
          ray.direction.copy(out).negate();
          const hit = bvh.raycastFirst(ray, DoubleSide);
          if (hit?.face == null) continue;
          hits++;
          if (hit.face.normal.dot(ray.direction) > 0.05)
            holes.push([hit.point.x, hit.point.y, hit.point.z].map((v) => v.toFixed(3)).join(" "));
        }
    expect(hits).toBeGreaterThan(20_000);
    expect(holes.length / hits, `${look}: ${holes.slice(0, 12).join(" | ")}`).toBeLessThan(0.0005);
  }
});

test("a top is no wider under the arms than its chest: cloth as wide as the hips up there stands out as a shelf", () => {
  let tops = 0;
  for (const [look, list] of built)
    for (const { layer, positions } of list) {
      if (layer !== "top") continue;
      // The body's own side, not the sleeve that leaves it: the points nearest the middle of the side.
      const width = (y: number) => {
        let w = 0;
        for (let i = 0; i < positions.length; i += 3) {
          const [px = 0, py = 0, pz = 0] = positions.subarray(i, i + 3);
          if (Math.abs(py - y) < 0.01 && Math.abs(pz) < 0.05 && Math.abs(px) < 0.23)
            w = Math.max(w, Math.abs(px));
        }
        return w;
      };
      const [low, high] = [width(1.13), width(1.21)];
      if (low === 0) continue;
      tops++;
      expect(high, `${look}: the side widens on its way up`).toBeLessThan(low + 0.012);
    }
  expect(tops).toBeGreaterThan(3);
});

test("a print shows on the front alone: no triangle at the sides or behind sweeps across its picture", () => {
  // Drawn pixels keep off the picture's border, so only its middle counts.
  const inside = (u: number, v: number) => u > 0.05 && u < 0.95 && v > 0.05 && v < 0.995;
  let prints = 0;
  for (const [look, list] of built)
    for (const { layer, uv, index, positions } of list) {
      if (layer !== "top" || uv === undefined) continue;
      prints++;
      let swept = 0;
      for (let t = 0; t < index.length; t += 3) {
        const v = [0, 1, 2].map((k) => index[t + k] ?? 0);
        if (v.every((q) => (positions[3 * q + 2] ?? 0) > 0)) continue;
        // One must sweep across, as the cloth is a closed surface: it lies in the neck's opening, under the skin.
        if (
          v.every(
            (q) => (positions[3 * q + 1] ?? 0) > 1.44 && Math.abs(positions[3 * q] ?? 0) < 0.085,
          )
        )
          continue;
        const at = (k: number, c: number) => uv[2 * (v[k] ?? 0) + c] ?? 0;
        for (let a = 0; a <= 40; a++)
          for (let b = 0; a + b <= 40; b++) {
            const w = [a / 40, b / 40, 1 - (a + b) / 40];
            const [x, y] = [0, 1].map((c) => w.reduce((sum, f, k) => sum + f * at(k, c), 0));
            if (inside(x ?? 0, y ?? 0)) swept++;
          }
      }
      expect(swept, `${look}: the print smears round the body`).toBe(0);
    }
  expect(prints).toBeGreaterThan(2);
});

test("a colour edge is cut along its line: no triangle keeps two colours, and no area is lost", () => {
  // A 1 m square of two triangles, coloured by a diagonal line.
  const square: Surface = {
    positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1),
    index: Uint32Array.of(0, 1, 2, 0, 2, 3),
  };
  const line = (x: number, y: number) => x + 0.3 * y - 0.6;
  const cut = painted(square, (x, y) => ({ zone: line(x, y) < 0 ? "top" : "topTrim", shade: 1 }));
  let area = 0;
  for (let t = 0; t < cut.index.length; t += 3) {
    const v = [0, 1, 2].map((k) => cut.index[t + k] ?? 0);
    expect(new Set(v.map((q) => cut.zone[q])).size).toBe(1);
    const p = v.map((q) => new Vector3().fromArray(cut.positions, 3 * q));
    const [a, b, c] = p as [Vector3, Vector3, Vector3];
    const cross = b.sub(a).cross(c.sub(a));
    expect(cross.z, "a flipped triangle").toBeGreaterThanOrEqual(0);
    area += cross.length() / 2;
  }
  expect(area).toBeCloseTo(1, 5);
  cut.seam.forEach((s, v) => {
    if (s === 1)
      expect(line(cut.positions[3 * v] ?? 0, cut.positions[3 * v + 1] ?? 0)).toBeCloseTo(0, 1);
  });
});

test("shades a top's hem as upright cloth, so no dark wedge climbs it from the cut", () => {
  // A side point just above the cut, one under it, and one well up the cloth.
  const positions = Float32Array.from([0.1, 0.9, 0, 0, 0.9, 0, 0.1, 1.2, 0]);
  const normals = Float32Array.from([0.8, -0.6, 0, 0.1, -0.99, 0, 0.8, -0.6, 0]);
  levelHem(positions, normals);
  expect([...normals.subarray(0, 3)]).toEqual([1, 0, 0]);
  expect(normals[4], "the underside still faces down").toBeCloseTo(-0.99);
  expect(normals[7], "cloth above the hem is left alone").toBeCloseTo(-0.6);
});
