import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";
import type { Appearance } from "./appearance";
import {
  add,
  armDirection,
  type Body,
  type BoneName,
  body,
  eyeCentre,
  type Part,
  proportions,
  SIDES,
  smoothstep,
} from "./body";
import { headSurface } from "./head";
import {
  connect,
  type Field,
  layersOf,
  merge,
  type Region,
  type Sheet,
  type Surface,
  sample,
  sinkUnder,
  type V3,
} from "./sdf";
import { type Garment, type Layer, type Outfit, outfit, ZONES } from "./wardrobe";

/**
 * The avatar's meshes as plain arrays: the skin and every garment, skinned and painted with colour zones. Nothing
 * here touches three.js or the DOM, so it runs in a worker (`worker.ts`) while the page stays responsive.
 */

/** The skin's resolution per region, in metres: fine where the neck and hands are read, coarse on hidden torso. */
const CELL = {
  body: 0.011,
  neck: 0.005,
  hand: 0.003,
} as const;

/** The neck and the top of the chest and shoulders: its edges with the coarse body lie under every top. */
const NECK_BOX = { min: [-0.1, 1.39, -0.125] as V3, max: [0.1, 1.49, 0.135] as V3 };
/** From here up the baked head takes over from the sculpted neck, which sinks under it. */
const HEAD_FROM_M = 1.458;
const inBox = (b: { min: V3; max: V3 }, x: number, y: number, z: number, margin = 0) =>
  x > b.min[0] + margin &&
  x < b.max[0] - margin &&
  y > b.min[1] + margin &&
  y < b.max[1] - margin &&
  z > b.min[2] + margin &&
  z < b.max[2] - margin;

function handBox(b: Body, side: "L" | "R") {
  const wrist = b.at(`hand${side}`);
  const d = armDirection(side);
  const points = [add(wrist, d, -0.012), add(wrist, d, 0.185)];
  const lo = (a: 0 | 1 | 2) => Math.min(...points.map((p) => p[a])) - (a === 2 ? 0.035 : 0.03);
  const hi = (a: 0 | 1 | 2) => Math.max(...points.map((p) => p[a])) + (a === 2 ? 0.045 : 0.03);
  return { min: [lo(0), lo(1), lo(2)] as V3, max: [hi(0), hi(1), hi(2)] as V3 };
}

/** The skin's regions: the neck and hands finely, the rest coarsely, overlapping by a couple of coarse cells. */
export function skinRegions(b: Body): Region[] {
  const hands = SIDES.map((s) => handBox(b, s));
  const OVERLAP = 0.012;
  const skipBody = (x: number, y: number, z: number) =>
    y > NECK_BOX.max[1] ||
    inBox(NECK_BOX, x, y, z, OVERLAP) ||
    hands.some((h) => inBox(h, x, y, z, 0.022));
  const sinkBody = sinkUnder([NECK_BOX, ...hands], CELL.body);
  return [
    {
      min: [-0.8, -0.01, -0.22],
      max: [0.8, 1.54, 0.24],
      cell: CELL.body,
      skip: skipBody,
      sink: sinkBody,
    },
    {
      ...NECK_BOX,
      cell: CELL.neck,
      sink: (_x, y) => smoothstep(HEAD_FROM_M, HEAD_FROM_M + 0.008, y) * 0.003,
    },
    ...hands.map((h) => ({ ...h, cell: CELL.hand })),
  ];
}

/** Influences on a vertex: up to four bones and weights summing to 1. */
export interface Influence {
  readonly bones: readonly [number, number, number, number];
  readonly weights: readonly [number, number, number, number];
}

function segmentDistance(x: number, y: number, z: number, a: V3, b: V3): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const along =
    ((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / (dx * dx + dy * dy + dz * dz);
  const t = Math.max(0, Math.min(1, along));
  return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t, z - a[2] - dz * t);
}

/** How sharply a vertex between two parts goes to the nearer: a few millimetres of blend. */
const PART_SOFTNESS_M = 0.006;

/**
 * The bones a point follows: each part that is near (by its own field) shares in, and within a part the bones of its
 * chain share by inverse distance to the fourth power, so a joint's crease blends over a few centimetres. Upper lids
 * follow their lid bone; lower lids stay with the head.
 */
export function influence(
  b: Body,
  boneIndex: ReadonlyMap<BoneName, number>,
  x: number,
  y: number,
  z: number,
  only?: readonly Part[],
): Influence {
  const names = only ?? (Object.keys(b.parts) as Part[]);
  const distances = names.map((part) => b.parts[part](x, y, z));
  const nearest = Math.min(...distances);
  const sums = new Map<BoneName, number>();
  names.forEach((part, p) => {
    const m = Math.exp(-((distances[p] ?? 0) - nearest) / PART_SOFTNESS_M);
    if (m < 1e-4) return;
    const chain = b.chains[part];
    const raw = chain.map((s) => (segmentDistance(x, y, z, s.from, s.to) + 0.004) ** -4);
    const sum = raw.reduce((a, c) => a + c, 0);
    chain.forEach((s, i) => {
      let w = (m * (raw[i] ?? 0)) / sum;
      if (s.bone === "lidL" || s.bone === "lidR") {
        const upper = smoothstep(-0.002, 0.003, y - eyeCentre(s.bone === "lidL" ? "L" : "R")[1]);
        sums.set("head", (sums.get("head") ?? 0) + w * (1 - upper));
        w *= upper;
      }
      sums.set(s.bone, (sums.get(s.bone) ?? 0) + w);
    });
  });
  const top = [...sums.entries()].sort((p, q) => q[1] - p[1]).slice(0, 4);
  const kept = top.reduce((a, [, w]) => a + w, 0) || 1;
  const bones: [number, number, number, number] = [0, 0, 0, 0];
  const weights: [number, number, number, number] = [0, 0, 0, 0];
  top.forEach(([bone, w], i) => {
    bones[i] = boneIndex.get(bone) ?? 0;
    weights[i] = w / kept;
  });
  return { bones, weights };
}

/** A skinned, painted mesh ready to upload: positions in the reference frame (1.75 m tall, facing +Z). */
export interface Piece {
  readonly name: string;
  readonly layer: Layer | "skin";
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly index: Uint32Array;
  readonly skinIndex: Uint16Array;
  readonly skinWeight: Float32Array;
  /** Per vertex: an index into `ZONES`. */
  readonly zone: Uint8Array;
  /** Per vertex: a brightness on the zone's colour. */
  readonly shade: Float32Array;
  /** Per vertex: where the face's, the print's or the hair's texture lands (outside 0–1 where it does not). */
  readonly uv?: Float32Array;
}

/** The bones' order in the skeleton: the joints' order. */
export function boneIndex(b: Body): ReadonlyMap<BoneName, number> {
  return new Map(b.joints.map((j, i) => [j.name, i]));
}

function weigh(
  surface: Surface,
  f: (x: number, y: number, z: number) => Influence,
): { skinIndex: Uint16Array; skinWeight: Float32Array } {
  const n = surface.positions.length / 3;
  const skinIndex = new Uint16Array(n * 4);
  const skinWeight = new Float32Array(n * 4);
  const p = surface.positions;
  for (let v = 0; v < n; v++) {
    const { bones, weights } = f(p[3 * v] ?? 0, p[3 * v + 1] ?? 0, p[3 * v + 2] ?? 0);
    skinIndex.set(bones, 4 * v);
    skinWeight.set(weights, 4 * v);
  }
  return { skinIndex, skinWeight };
}

/** Drops triangles whose three corners are all under clothing, and the vertices only they used. */
function uncovered(surface: Surface, covers: Field): Surface {
  const p = surface.positions;
  const n = p.length / 3;
  const hidden = new Uint8Array(n);
  for (let v = 0; v < n; v++)
    hidden[v] = covers(p[3 * v] ?? 0, p[3 * v + 1] ?? 0, p[3 * v + 2] ?? 0) < -0.003 ? 1 : 0;
  const keep: number[] = [];
  const idx = surface.index;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] ?? 0;
    const b = idx[t + 1] ?? 0;
    const c = idx[t + 2] ?? 0;
    if (hidden[a] === 1 && hidden[b] === 1 && hidden[c] === 1) continue;
    keep.push(a, b, c);
  }
  const remap = new Int32Array(n).fill(-1);
  const positions: number[] = [];
  const normals: number[] = [];
  const index = new Uint32Array(keep.length);
  keep.forEach((v, i) => {
    if (remap[v] === -1) {
      remap[v] = positions.length / 3;
      positions.push(p[3 * v] ?? 0, p[3 * v + 1] ?? 0, p[3 * v + 2] ?? 0);
      normals.push(
        surface.normals[3 * v] ?? 0,
        surface.normals[3 * v + 1] ?? 0,
        surface.normals[3 * v + 2] ?? 1,
      );
    }
    index[i] = remap[v] ?? 0;
  });
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), index };
}

/** The rectangle the face's texture covers, seen from the front (x and y, metres). */
export const FACE = { min: [-0.075, 1.495], max: [0.075, 1.715] } as const;

/**
 * Texture coordinates of a front-facing rectangle. Vertices behind `front` land clear of the picture, on their own side
 * and so far below it that no triangle, reaching round from the front or spanning the back, sweeps across it. A head
 * is closed over the top (`crown`), so there those higher than the rectangle land over it; on cloth the one triangle
 * that must sweep across lies in the neck's opening, under the skin.
 */
function projected(
  positions: Float32Array,
  {
    min,
    max,
  }: { readonly min: readonly [number, number]; readonly max: readonly [number, number] },
  front: number,
  crown: boolean,
): Float32Array {
  const n = positions.length / 3;
  const uv = new Float32Array(n * 2);
  for (let v = 0; v < n; v++) {
    const [x, y, z] = [positions[3 * v] ?? 0, positions[3 * v + 1] ?? 0, positions[3 * v + 2] ?? 0];
    const across = (x - min[0]) / (max[0] - min[0]);
    const up = (y - min[1]) / (max[1] - min[1]);
    uv.set(
      z > front ? [across, up] : crown && up > 1 ? [2, up] : [across > 0.5 ? 12 : -12, -9],
      2 * v,
    );
  }
  return uv;
}

/** The skin, without what the outfit hides. */
export function skinPiece(b: Body, surface: Surface, covers: Field): Piece {
  const shown = uncovered(surface, covers);
  const bones = boneIndex(b);
  const n = shown.positions.length / 3;
  return {
    name: "skin",
    layer: "skin",
    ...shown,
    ...weigh(shown, (x, y, z) => influence(b, bones, x, y, z)),
    zone: new Uint8Array(n),
    shade: new Float32Array(n).fill(1),
    uv: projected(shown.positions, FACE, 0.03, true),
  };
}

interface Painted extends Surface {
  readonly zone: Uint8Array;
  readonly shade: Float32Array;
  /** 1 where two colours meet. */
  readonly seam: Uint8Array;
}

/**
 * Colours a surface and cuts its triangles where the colour changes, so a stripe's or a collar's edge is a clean line
 * and not the saw teeth of the triangles under it. Each point on the line is there twice, once in each colour.
 */
export function painted(surface: Surface, paint: Garment["paint"]): Painted {
  const count = surface.positions.length / 3;
  const positions = [...surface.positions];
  const normals = [...surface.normals];
  const zone: number[] = [];
  const shade: number[] = [];
  const at = (a: readonly number[], v: number): V3 => [
    a[3 * v] ?? 0,
    a[3 * v + 1] ?? 0,
    a[3 * v + 2] ?? 0,
  ];
  for (let v = 0; v < count; v++) {
    const p = paint(...at(positions, v));
    zone.push(ZONES.indexOf(p.zone));
    shade.push(p.shade);
  }
  const cuts = new Map<number, readonly [number, number]>();
  /** Where the edge from `a` to `b` leaves `a`'s colour: that point in `a`'s colour and in `b`'s. */
  const cut = (a: number, b: number): readonly [number, number] => {
    if (a > b) {
      const [q, p] = cut(b, a);
      return [p, q];
    }
    const known = cuts.get(a * count + b);
    if (known !== undefined) return known;
    const [pa, pb] = [at(positions, a), at(positions, b)];
    let lo = 0;
    let hi = 1;
    let [near, far] = [shade[a] ?? 1, shade[b] ?? 1];
    for (let i = 0; i < 7; i++) {
      const t = (lo + hi) / 2;
      const p = paint(...mix(pa, pb, t));
      if (ZONES.indexOf(p.zone) === zone[a]) {
        lo = t;
        near = p.shade;
      } else {
        hi = t;
        far = p.shade;
      }
    }
    const n = mix(at(normals, a), at(normals, b), hi);
    const length = Math.hypot(...n) || 1;
    const made = zone.length;
    for (const [z, s] of [
      [zone[a] ?? 0, near],
      [zone[b] ?? 0, far],
    ] as const) {
      positions.push(...mix(pa, pb, hi));
      normals.push(n[0] / length, n[1] / length, n[2] / length);
      zone.push(z);
      shade.push(s);
    }
    const pair = [made, made + 1] as const;
    cuts.set(a * count + b, pair);
    return pair;
  };
  const index: number[] = [];
  const idx = surface.index;
  for (let t = 0; t < idx.length; t += 3) {
    const v = [idx[t] ?? 0, idx[t + 1] ?? 0, idx[t + 2] ?? 0] as const;
    const z = v.map((q) => zone[q]);
    // The corner whose colour the other two do not have; three different colours stay as they are.
    const lone = [0, 1, 2].find(
      (i) => z[i] !== z[(i + 1) % 3] && z[(i + 1) % 3] === z[(i + 2) % 3],
    );
    if (lone === undefined) {
      index.push(...v);
      continue;
    }
    const a = v[lone] ?? 0;
    const b = v[(lone + 1) % 3] ?? 0;
    const c = v[(lone + 2) % 3] ?? 0;
    const [p, p2] = cut(a, b);
    const [q, q2] = cut(a, c);
    index.push(a, p, q, p2, b, c, p2, c, q2);
  }
  const seam = new Uint8Array(zone.length);
  seam.fill(1, count);
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    index: Uint32Array.from(index),
    zone: Uint8Array.from(zone),
    shade: Float32Array.from(shade),
    seam,
  };
}

const mix = (a: V3, b: V3, t: number): V3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** How far above a top's lowest point its cut edge can tilt the surface: two cells of its mesh. */
const HEM_M = 0.0125;

/** The garment from its field's surface: painted, without what is hidden, and hung on the bones. */
function garmentPiece(b: Body, g: Garment, meshed: Surface): { piece: Piece; seam: Uint8Array } {
  const { zone, shade, seam, ...surface } = painted(
    g.hidden === undefined ? meshed : uncovered(meshed, g.hidden),
    g.paint,
  );
  const bones = boneIndex(b);
  const p = surface.positions;
  if (g.layer === "top") levelHem(p, surface.normals);
  const own = g.bones;
  const weights = weigh(surface, (x, y, z) => {
    const list = own?.(x, y, z) ?? [];
    if (list.length === 0) return influence(b, bones, x, y, z, g.parts);
    const ids: [number, number, number, number] = [0, 0, 0, 0];
    const ws: [number, number, number, number] = [0, 0, 0, 0];
    list.slice(0, 4).forEach(([bone, w], i) => {
      ids[i] = bones.get(bone) ?? 0;
      ws[i] = w;
    });
    return { bones: ids, weights: ws };
  });
  const piece: Piece = {
    name: g.name,
    layer: g.layer,
    ...surface,
    ...weights,
    zone,
    shade,
    ...(g.uv !== undefined
      ? { uv: mapped(p, g.uv) }
      : g.print !== undefined
        ? { uv: projected(p, g.print, 0, false) }
        : {}),
  };
  return { piece, seam };
}

/**
 * Turns the normals at a top's hem level. They tip down round the cut, and once the mesh is thinned out one long
 * triangle would carry that tilt, a dark wedge, up the cloth.
 */
export function levelHem(positions: Float32Array, normals: Float32Array): void {
  let hem = Number.POSITIVE_INFINITY;
  for (let i = 1; i < positions.length; i += 3) hem = Math.min(hem, positions[i] ?? hem);
  for (let i = 0; i < positions.length; i += 3) {
    if ((positions[i + 1] ?? 0) > hem + HEM_M) continue;
    const out = Math.hypot(normals[i] ?? 0, normals[i + 2] ?? 0);
    // What faces straight down is the underside of the cut.
    if (out < 0.35) continue;
    normals.set([(normals[i] ?? 0) / out, 0, (normals[i + 2] ?? 0) / out], i);
  }
}

function mapped(
  positions: Float32Array,
  f: (x: number, y: number, z: number) => readonly [number, number],
): Float32Array {
  const uv = new Float32Array((positions.length / 3) * 2);
  for (let v = 0; v < uv.length / 2; v++)
    uv.set(f(positions[3 * v] ?? 0, positions[3 * v + 1] ?? 0, positions[3 * v + 2] ?? 0), 2 * v);
  return uv;
}

/** The choices that change a mesh; colours change none. */
export const SHAPE = [
  "frame",
  "build",
  "face",
  "hair",
  "top",
  "bottom",
  "shoes",
  "bag",
  "hat",
] as const;

/** The choices each layer's mesh depends on, besides the body: what it is, and what it is worn over. */
const DEPENDS: Record<Layer, readonly (typeof SHAPE)[number][]> = {
  shoes: ["shoes"],
  bottom: ["bottom", "shoes"],
  top: ["top", "bottom", "shoes"],
  bag: ["bag", "top", "bottom", "shoes"],
  hair: ["hair", "hat"],
  hat: ["hat"],
};

/**
 * Fewer triangles where the surface is flat and evenly shaded, at most `error` metres off the meshed surface.
 * Vertices set in `lock` stay: colour seams keep their lines and the face its features.
 */
export function simplify(piece: Piece, error: number, lock: Uint8Array): Piece {
  const n = piece.zone.length;
  const width = 4;
  const attributes = new Float32Array(n * width);
  for (let v = 0; v < n; v++) {
    attributes.set(piece.normals.subarray(3 * v, 3 * v + 3), width * v);
    attributes[width * v + 3] = piece.shade[v] ?? 1;
  }
  const idx = piece.index;
  // Normals bend within `error` over a few millimetres; a shade step of 0.1 counts as 1 mm.
  const bend = piece.layer === "skin" || piece.layer === "hair" ? 0.009 : 0.004;
  const weights = [bend, bend, bend, 0.01];
  const [kept] = MeshoptSimplifier.simplifyWithAttributes(
    idx,
    piece.positions,
    3,
    attributes,
    width,
    weights,
    lock,
    0,
    error,
    ["ErrorAbsolute"],
  );
  return compact(piece, kept);
}

/** `piece` with only the vertices `index` uses, renumbered in first-use order. */
function compact(piece: Piece, index: Uint32Array): Piece {
  const n = piece.zone.length;
  const remap = new Int32Array(n).fill(-1);
  const order: number[] = [];
  const out = new Uint32Array(index.length);
  index.forEach((v, i) => {
    if (remap[v] === -1) {
      remap[v] = order.length;
      order.push(v);
    }
    out[i] = remap[v] ?? 0;
  });
  const pick = <T extends Float32Array | Uint16Array | Uint8Array>(a: T, k: number): T => {
    const b = new (a.constructor as new (length: number) => T)(order.length * k);
    order.forEach((v, i) => {
      b.set(a.subarray(k * v, k * v + k), k * i);
    });
    return b;
  };
  return {
    ...piece,
    positions: pick(piece.positions, 3),
    normals: pick(piece.normals, 3),
    index: out,
    skinIndex: pick(piece.skinIndex, 4),
    skinWeight: pick(piece.skinWeight, 4),
    zone: pick(piece.zone, 1),
    shade: pick(piece.shade, 1),
    ...(piece.uv === undefined ? {} : { uv: pick(piece.uv, 2) }),
  };
}

/** How far each piece may stray from its meshed surface, metres: least on the face, most on boots and bags. */
const TOLERANCE: Record<Piece["layer"], number> = {
  skin: 0.0003,
  hair: 0.0006,
  hat: 0.0008,
  top: 0.001,
  bottom: 0.001,
  shoes: 0.0008,
  bag: 0.0012,
};

/** The face keeps every vertex it was modelled with: its lips, lids and creases are a few millimetres across. */
function faceLock(positions: Float32Array): Uint8Array {
  const lock = new Uint8Array(positions.length / 3);
  for (let v = 0; v < lock.length; v++) {
    const [x, y, z] = [positions[3 * v] ?? 0, positions[3 * v + 1] ?? 0, positions[3 * v + 2] ?? 0];
    lock[v] = y > 1.5 && y < 1.69 && z > 0.03 && Math.abs(x) < 0.075 ? 1 : 0;
  }
  return lock;
}

/** A run of layers of one region of a look's solid: the skin, or the garment of that name. */
export interface Run {
  readonly look: Appearance;
  readonly solid: string;
  readonly region: number;
  readonly from: number;
  readonly to: number;
}

/** Layers in a run: few enough that the largest garment is shared evenly between cores. */
const RUN_LAYERS = 2;
const SKIN = "skin";

/** What of a look its meshes depend on. */
export const shapeOf = (look: Appearance) => SHAPE.map((c) => look[c]).join(".");
const bodyOf = (look: Appearance) => `${look.frame}.${look.build}.${look.face}`;

function dressed(look: Appearance, cache: Map<string, unknown>): { b: Body; worn: Outfit } {
  const b = remember(cache, `body:${bodyOf(look)}`, () => body(proportions(look)));
  return { b, worn: remember(cache, `worn:${shapeOf(look)}`, () => outfit(b, look)) };
}

/** Samples one run: nearly all of the work of making an avatar, and no run needs another's result. */
export function sampleRun(run: Run, cache: Map<string, unknown>): Sheet {
  const { b, worn } = dressed(run.look, cache);
  const solid =
    run.solid === SKIN
      ? { field: b.field, regions: skinRegions(b) }
      : worn.garments.find((g) => g.name === run.solid);
  const region = solid?.regions[run.region];
  if (solid === undefined || region === undefined) throw new Error(`no solid ${run.solid}`);
  return sample(solid.field, region, run.from, run.to);
}

/**
 * Every mesh of the avatar for `look`, reusing `cache` across calls for pieces whose choices did not change.
 * `sampled` may work out the runs elsewhere and in any order: the meshes are the same to the bit.
 */
export async function pieces(
  look: Appearance,
  cache: Map<string, unknown> = new Map(),
  sampled: (run: Run) => Sheet | Promise<Sheet> = (run) => sampleRun(run, cache),
): Promise<Piece[]> {
  await MeshoptSimplifier.ready;
  const { b, worn } = dressed(look, cache);
  const surfaces = (solid: string, regions: readonly Region[]): Promise<Surface[]> =>
    Promise.all(
      regions.map(async (region, r) => {
        const runs: (Sheet | Promise<Sheet>)[] = [];
        const layers = layersOf(region);
        for (let from = 0; from < layers; from += RUN_LAYERS)
          runs.push(
            sampled({ look, solid, region: r, from, to: Math.min(from + RUN_LAYERS, layers) }),
          );
        return connect(region, await Promise.all(runs));
      }),
    );
  const bodyKey = bodyOf(look);
  const keyOf = (g: Garment) =>
    `${bodyKey}:${g.name}:${DEPENDS[g.layer].map((c) => look[c]).join(".")}`;
  const garments = worn.garments.map((g) =>
    rememberMade(cache, `piece:${keyOf(g)}`, async () => {
      const { piece, seam } = garmentPiece(b, g, merge(await surfaces(g.name, g.regions)));
      return simplify(piece, TOLERANCE[g.layer], seam);
    }),
  );
  const shownSkin = rememberMade(cache, `shown:${shapeOf(look)}`, async () => {
    // The skin before anything covers it is kept while only clothes change.
    const skin = await rememberMade(cache, `skin:${bodyKey}`, async () =>
      merge([...(await surfaces(SKIN, skinRegions(b))), headSurface(b)]),
    );
    const piece = skinPiece(b, skin, worn.covers);
    return simplify(piece, TOLERANCE.skin, faceLock(piece.positions));
  });
  return Promise.all([shownSkin, ...garments]);
}

function remember<T>(cache: Map<string, unknown>, key: string, make: () => T): T {
  if (cache.has(key)) return cache.get(key) as T;
  const value = make();
  cache.set(key, value);
  // Keep the cache to the latest few looks: a creator session cycles through many.
  if (cache.size > 40) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  return value;
}

/** `remember` for what takes a while to make: kept once it is made, so a failure is not. */
async function rememberMade<T>(
  cache: Map<string, unknown>,
  key: string,
  make: () => Promise<T>,
): Promise<T> {
  if (cache.has(key)) return cache.get(key) as T;
  const value = await make();
  return remember(cache, key, () => value);
}
