import { expect, test } from "vitest";
import head from "../../../contracts/avatar/head.json";
import { type Appearance, choices, DEFAULT } from "./appearance";
import { body, eyeCentre, faceLines, headKey, proportions } from "./body";
import { headSurface } from "./head";
import type { Surface } from "./sdf";
import { outfit } from "./wardrobe";

const LOOKS = (["masc", "fem"] as const).flatMap((frame) =>
  (choices("face") as Appearance["face"][]).map((face) => ({ ...DEFAULT, frame, face })),
);
const heads = new Map(
  LOOKS.map((look) => {
    const p = proportions(look);
    return [headKey(p), { p, surface: headSurface(body(p)) }] as const;
  }),
);

/** The head's surface seen from the front at (x, y): the z of its nearest vertex there, and how far off it is. */
function front({ positions }: Surface, x: number, y: number): { z: number; off: number } {
  let best = { z: 0, off: Number.POSITIVE_INFINITY };
  for (let i = 0; i < positions.length; i += 3) {
    const z = positions[i + 2] ?? 0;
    const off = Math.hypot((positions[i] ?? 0) - x, (positions[i + 1] ?? 0) - y);
    if (z > 0.05 && off < best.off) best = { z, off };
  }
  return best;
}

test("every frame and face wears its own baked head", () => {
  expect([...heads.keys()].sort()).toEqual(Object.keys(head.offsets).sort());
  expect(Object.keys(head.lines).sort()).toEqual(Object.keys(head.offsets).sort());
  const list = [...heads];
  for (const [i, [a, one]] of list.entries())
    for (const [b, two] of list.slice(i + 1)) {
      let most = 0;
      one.surface.positions.forEach((v, k) => {
        most = Math.max(most, Math.abs(v - (two.surface.positions[k] ?? 0)));
      });
      expect(most, `${a} and ${b} look alike`).toBeGreaterThan(0.004);
    }
});

test("a head is finite, shaded with unit normals and as wide to the left as to the right", () => {
  for (const [key, { surface }] of heads) {
    const { positions, normals, index } = surface;
    expect(Math.max(...index)).toBe(positions.length / 3 - 1);
    expect(positions.every(Number.isFinite), key).toBe(true);
    let [left, right] = [0, 0];
    for (let i = 0; i < positions.length; i += 3) {
      expect(
        Math.hypot(normals[i] ?? 0, normals[i + 1] ?? 0, normals[i + 2] ?? 0),
        key,
      ).toBeCloseTo(1, 3);
      left = Math.max(left, positions[i] ?? 0);
      right = Math.max(right, -(positions[i] ?? 0));
    }
    expect(Math.abs(left - right), key).toBeLessThan(0.002);
  }
});

test("the drawn lids and lips lie on the head's own edges: apart, colour runs onto the cheek or the eye shows a rim", () => {
  for (const [key, { p, surface }] of heads) {
    const { eye, mouth } = faceLines(p);
    const [cx, cy] = eyeCentre("L");
    for (const u of [-0.006, 0, 0.006])
      for (const edge of [eye.upper, eye.lower])
        expect(front(surface, cx + u, cy + edge(u)).off, `${key}: a lid at ${u}`).toBeLessThan(
          0.0025,
        );
    expect(eye.upper(0) - eye.lower(0), `${key}: the eye is open`).toBeGreaterThan(0.006);
    for (const x of [0, 0.01]) {
      expect(mouth.upper(x), key).toBeGreaterThan(mouth.line(x));
      expect(mouth.lower(x), key).toBeLessThan(mouth.line(x));
      expect(front(surface, x, mouth.lower(x)).off, `${key}: a lip at ${x}`).toBeLessThan(0.0035);
    }
  }
});

test("the head lies on the sculpted cranium and neck that hair, hats and collars are fitted to", () => {
  for (const [key, { p, surface }] of heads) {
    const b = body(p);
    let laid = 0;
    for (let i = 0; i < surface.positions.length; i += 3) {
      const [x, y, z] = [0, 1, 2].map((a) => surface.positions[i + a] ?? 0) as [
        number,
        number,
        number,
      ];
      const back = z < -0.075;
      if (y > 1.47 && y < 1.7 && !back) continue;
      laid++;
      expect(Math.abs(b.field(x, y, z)), `${key} at ${x},${y},${z}`).toBeLessThan(0.0015);
    }
    expect(laid, "too few points to compare").toBeGreaterThan(100);
  }
});

test("the shortest hair covers the skin over and before the ears: standing proud, it shows through as patches", () => {
  for (const look of LOOKS)
    for (const hair of ["buzz", "ponytail"] as const) {
      const p = proportions(look);
      const b = body(p);
      const worn = outfit(b, { ...look, hair }).garments.find((g) => g.layer === "hair");
      const positions = heads.get(headKey(p))?.surface.positions ?? new Float32Array();
      let checked = 0;
      for (let i = 0; i < positions.length; i += 3) {
        const [x, y, z] = [positions[i] ?? 0, positions[i + 1] ?? 0, positions[i + 2] ?? 0];
        if (y < 1.64 || z < -0.05 || z > 0.03) continue;
        checked++;
        expect(worn?.field(x, y, z), `${headKey(p)}, ${hair} at ${x} ${y} ${z}`).toBeLessThan(
          -0.0005,
        );
      }
      expect(checked, "too few points to compare").toBeGreaterThan(50);
    }
});
