import { base, index, kind, offsets, origin, step } from "../../../contracts/avatar/head.json";
import { type Body, headKey } from "./body";
import type { Field, Surface, V3 } from "./sdf";

/**
 * The head as a mesh: one of six baked from MakeHuman's CC0 base (`pipeline/avatar_head.py`), fitted to the sculpted
 * body. Hair, hats, glasses and collars are shaped on the sculpted cranium and neck, so the baked head is laid on those
 * where they are worn, keeps its own face, and eases between the two.
 */

const KEPT = 1;
const LAID = 2;
const AXES = [0, 1, 2] as const;

const bytes = (text: string): ArrayBuffer =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;

function outward(f: Field, [x, y, z]: V3): V3 {
  const h = 0.0008;
  return unit([
    f(x + h, y, z) - f(x - h, y, z),
    f(x, y + h, z) - f(x, y - h, z),
    f(x, y, z + h) - f(x, y, z - h),
  ]);
}

function unit(v: V3): V3 {
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** Moves every vertex that is neither kept nor laid to the mean of its neighbours' moves, until the moves are smooth. */
function ease(move: Float32Array, kinds: Uint8Array, triangles: Uint16Array): void {
  const near: Set<number>[] = Array.from(kinds, () => new Set<number>());
  for (let t = 0; t < triangles.length; t += 3)
    for (const i of AXES)
      for (const j of AXES) if (i !== j) near[triangles[t + i] ?? 0]?.add(triangles[t + j] ?? 0);
  for (let round = 0; round < 200; round++)
    near.forEach((ring, v) => {
      if (kinds[v] === KEPT || kinds[v] === LAID) return;
      for (const a of AXES) {
        let sum = 0;
        for (const u of ring) sum += move[3 * u + a] ?? 0;
        move[3 * v + a] = sum / ring.size;
      }
    });
}

function shaded(positions: Float32Array, triangles: Uint16Array): Float32Array {
  const normals = new Float32Array(positions.length);
  const at = (v: number, a: number) => positions[3 * v + a] ?? 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const [p, q, r] = [triangles[t] ?? 0, triangles[t + 1] ?? 0, triangles[t + 2] ?? 0];
    const cross = AXES.map((a) => {
      const [b, c] = [(a + 1) % 3, (a + 2) % 3];
      return (
        (at(q, b) - at(p, b)) * (at(r, c) - at(p, c)) -
        (at(q, c) - at(p, c)) * (at(r, b) - at(p, b))
      );
    });
    for (const v of [p, q, r])
      for (const a of AXES) normals[3 * v + a] = (normals[3 * v + a] ?? 0) + (cross[a] ?? 0);
  }
  return normals;
}

export function headSurface(b: Body): Surface {
  const rest = new Int16Array(bytes(base));
  const own = new Int16Array(bytes(offsets[headKey(b.proportions)]));
  const kinds = new Uint8Array(bytes(kind));
  const triangles = new Uint16Array(bytes(index));
  const positions = Float32Array.from(
    rest,
    (n, i) => (n + (own[i] ?? 0)) * step + (origin[i % 3] ?? 0),
  );
  const point = (v: number): V3 => [
    positions[3 * v] ?? 0,
    positions[3 * v + 1] ?? 0,
    positions[3 * v + 2] ?? 0,
  ];
  const move = new Float32Array(positions.length);
  kinds.forEach((k, v) => {
    if (k !== LAID) return;
    const from = point(v);
    const to: [number, number, number] = [...from];
    for (let i = 0; i < 6; i++) {
      const d = b.field(...to);
      const n = outward(b.field, to);
      for (const a of AXES) to[a] -= n[a] * d;
    }
    for (const a of AXES) move[3 * v + a] = to[a] - from[a];
  });
  ease(move, kinds, triangles);
  move.forEach((m, i) => {
    positions[i] = (positions[i] ?? 0) + m;
  });
  const normals = shaded(positions, triangles);
  kinds.forEach((k, v) => {
    // On the neck the two skins meet, so there they share the sculpt's shading.
    const p = point(v);
    const n: V3 =
      k === LAID && p[1] < 1.5
        ? outward(b.field, p)
        : unit([normals[3 * v] ?? 0, normals[3 * v + 1] ?? 0, normals[3 * v + 2] ?? 0]);
    normals.set(n, 3 * v);
  });
  return { positions, normals, index: Uint32Array.from(triangles) };
}
