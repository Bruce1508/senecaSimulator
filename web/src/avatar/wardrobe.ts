import type { Appearance } from "./appearance";
import {
  armDirection,
  type Body,
  type BoneName,
  FOREARM,
  hairline,
  mirror,
  type Part,
  SIDES,
  type Side,
  sign,
  smoothstep,
  UPPER_ARM,
} from "./body";
import {
  axes,
  blend,
  box,
  capsule,
  ellipsoid,
  type Field,
  type Region,
  roundCone,
  sinkUnder,
  smax,
  smin,
  sphere,
  torus,
  type V3,
} from "./sdf";

/**
 * Clothes, hair, hats and bags, sculpted as fields around the body's own parts: each garment is its parts inflated
 * by the fabric's ease, cut at hems, cuffs and necklines. Layers never cross: a garment worn over another takes in
 * that one inflated by `GAP`, so a top always clears the waistband under it, trousers clear the shoe collars, and a
 * hat clears the hair. The parts a garment follows give its skin weights, so cloth and skin bend alike.
 */

/** The colour slots of the avatar's vertices: the main thread turns them into colours from the appearance. */
export const ZONES = [
  "skin",
  "hair",
  "top",
  "topTrim",
  "topAccent",
  "print",
  "bottom",
  "bottomStitch",
  "bottomTrim",
  "bottomTurnup",
  "shoe",
  "sole",
  "shoeAccent",
  "sock",
  "bag",
  "bagTrim",
  "metal",
  "hat",
  "hatTrim",
] as const;
export type Zone = (typeof ZONES)[number];

export interface Paint {
  readonly zone: Zone;
  /** Brightness on the zone's colour: seams, ribbing, wear and strands. */
  readonly shade: number;
}

export type Layer = "shoes" | "bottom" | "top" | "bag" | "hair" | "hat";

export interface Garment {
  readonly name: string;
  /** What the garment is: it decides which choices its mesh depends on. */
  readonly layer: Layer;
  /** Negative inside the garment's solid (which includes the body inside it). */
  readonly field: Field;
  readonly regions: readonly Region[];
  /** Negative where the garment's surface is hidden inside what it is worn over: those triangles are dropped. */
  readonly hidden?: Field;
  readonly paint: (x: number, y: number, z: number) => Paint;
  /** The body parts whose bones the garment follows. */
  readonly parts?: readonly Part[];
  /** Bones and weights for a garment that follows its own (a ponytail, a pack); empty to fall back on `parts`. */
  readonly bones?: (x: number, y: number, z: number) => readonly (readonly [BoneName, number])[];
  /** Texture coordinates along the strands, for hair. */
  readonly uv?: (x: number, y: number, z: number) => readonly [number, number];
  /** A front-facing rectangle (x and y, metres) that carries the print texture. */
  readonly print?: {
    readonly min: readonly [number, number];
    readonly max: readonly [number, number];
  };
}

/** The clearance between layers: thicker than the skinning error, thin enough not to show. */
export const GAP = 0.004;
/** The rounding of a cut edge (a hem, a cuff). */
const EDGE = 0.003;

/** Cheap value noise from sines: fabric and hair variation that is the same on every build. */
const wobble = (x: number, y: number, z: number, f: number): number =>
  Math.sin(x * f + Math.sin(y * f * 0.7) * 2) *
  Math.sin(y * f * 1.3 + 1.7) *
  Math.sin(z * f * 0.9 + 0.4);

/** `points` with `n` evenly spaced points on each segment between them. */
function densify(points: readonly V3[], n: number): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < points.length; i++) {
    const q = points[i] ?? [0, 0, 0];
    const next = points[i + 1];
    if (next === undefined) {
      out.push(q);
      break;
    }
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push([
        q[0] + (next[0] - q[0]) * t,
        q[1] + (next[1] - q[1]) * t,
        q[2] + (next[2] - q[2]) * t,
      ]);
    }
  }
  return out;
}

/** `q` moved along `f`'s gradient until it lies `offset` outside `f`'s surface. */
function onto(f: Field, q: V3, offset: number): V3 {
  let [x, y, z] = q;
  const h = 0.0005;
  for (let i = 0; i < 12; i++) {
    const d = f(x, y, z) - offset;
    const gx = (f(x + h, y, z) - f(x - h, y, z)) / (2 * h);
    const gy = (f(x, y + h, z) - f(x, y - h, z)) / (2 * h);
    const gz = (f(x, y, z + h) - f(x, y, z - h)) / (2 * h);
    const g2 = Math.max(gx * gx + gy * gy + gz * gz, 1e-6);
    x -= (d * gx) / g2;
    y -= (d * gy) / g2;
    z -= (d * gz) / g2;
  }
  return [x, y, z];
}

const rib = (u: number, period: number): number =>
  0.86 + 0.14 * Math.abs(Math.sin((u / period) * Math.PI));

/** How far along the arm a point is from the shoulder joint, in metres. */
function along(b: Body, side: Side): Field {
  const s = b.at(`arm${side}`);
  const d = armDirection(side);
  return (x, y, z) => (x - s[0]) * d[0] + (y - s[1]) * d[1] + (z - s[2]) * d[2];
}

const ARM = UPPER_ARM + FOREARM;
const upperParts: readonly Part[] = ["torso", "armL", "armR"];
const lowerParts: readonly Part[] = ["torso", "legL", "legR"];

const smin3 =
  (a: Field, b: Field, c: Field): Field =>
  (x, y, z) =>
    smin(smin(a(x, y, z), b(x, y, z), 0.02), c(x, y, z), 0.02);

/** 1 at `at`, falling to nothing about two `wide`s away. */
const near = (v: number, at: number, wide: number): number => Math.exp(-(((v - at) / wide) ** 2));

/** Creases across a sleeve, a leg or a waist: rounded folds `period` apart, wandering and breaking as they go round. */
const crease = (along: number, turn: number, period: number, seed: number): number => {
  const wander = 1.9 * Math.sin(turn + seed) + 0.9 * Math.sin(turn * 2 + seed * 2.3);
  const broken = 0.55 + 0.45 * Math.sin(turn * 2 + along * 21 + seed * 1.7);
  return (Math.abs(Math.sin((along / period) * Math.PI + wander)) ** 0.8 - 0.6) * broken;
};

interface TopCut {
  /** Ease over the torso and over the arms, metres. */
  readonly ease: number;
  readonly armEase: number;
  /** Sleeve length from the shoulder joint. */
  readonly sleeve: number;
  /** A tighter band at the end of the sleeve, this long (0 for an open sleeve). */
  readonly cuff: number;
  readonly hem: number;
  /** A tighter band above the hem, this tall. */
  readonly band: number;
  /** The neckline's height at the back of the neck. */
  readonly neck: number;
  /** How far the neckline drops per metre towards the front. */
  readonly scoop: number;
  /** How deep the fabric creases, metres. */
  readonly fold: number;
}

const neckline = (c: TopCut) => (z: number) => c.neck - Math.max(0, z + 0.02) * c.scoop;

/** How far the body reaches from its axis at height `y`: to the side, to the front and to the back. */
function girth(f: Field, y: number): { side: number; front: number; back: number } {
  const reach = (dx: number, dz: number) => {
    for (let r = 0.3; r > 0; r -= 0.001) if (f(dx * r, y, dz * r) < 0) return r;
    return 0;
  };
  return { side: reach(1, 0), front: reach(0, 1), back: reach(0, -1) };
}

/**
 * Cloth hangs from the chest instead of following the waist in: a rounded column as wide as the body's widest point
 * between `hem` and `top`, which a top takes in with the torso and fills the waist with. It narrows to the chest on its
 * way up: as wide as the hips all the way, it would stand out under the arms as a shelf.
 */
function drape(b: Body, hem: number, top: number, under: Field): Field {
  const trunk: Field = (x, y, z) =>
    Math.min(b.parts.torso(x, y, z), b.parts.legL(x, y, z), b.parts.legR(x, y, z), under(x, y, z));
  let side = 0;
  let front = 0;
  let back = 0;
  for (let y = hem; y <= top; y += 0.02) {
    const g = girth(trunk, y);
    side = Math.max(side, g.side);
    front = Math.max(front, g.front);
    back = Math.max(back, g.back);
  }
  const chest = Math.min(side, girth(trunk, top - 0.02).side);
  const rz = (front + back) / 2;
  const zc = (front - back) / 2;
  const p = 2.6;
  return (x, y, z) => {
    const w =
      (side + (chest - side) * smoothstep(1.01, top, y)) *
      (1 - 0.13 * (b.proportions.fem ? 1 : 0.25) * near(y, 1.09, 0.1));
    const rho = (Math.abs(x / w) ** p + Math.abs((z - zc) / rz) ** p) ** (1 / p);
    return smax((rho - 1) * Math.min(side, rz), y - top, 0.05);
  };
}

/** The rib round a neckline: a ring lying where the neckline's height meets the neck, all the way round. */
interface Collar {
  readonly rib: Field;
  /** Negative over the ring, where the neck comes out. */
  readonly open: Field;
  /** Whether a point on the top is on the rib: down to a level line, which stays clean where the ring runs out. */
  readonly on: (x: number, y: number, z: number) => boolean;
}

/** The furthest a neckline lies from the neck's axis. */
const NECK_RING_M = 0.086;

function collar(b: Body, c: TopCut): Collar {
  const neckY = neckline(c);
  const torso = b.parts.torso;
  const axis = -0.012;
  const count = 64;
  // Where the shoulders slope up through the neckline's height, the ring climbs onto them and stays near the neck.
  const ring = Array.from({ length: count }, (_, i) => {
    const a = (i / count) * Math.PI * 2;
    const at = (r: number, y: number) => torso(Math.sin(a) * r, y, axis + Math.cos(a) * r);
    let r = 0.03;
    while (r < NECK_RING_M && at(r, neckY(axis + Math.cos(a) * r)) <= 0) r += 0.0005;
    let y = neckY(axis + Math.cos(a) * r);
    while (y < 1.52 && at(r, y) < 0) y += 0.0005;
    return [r, y] as const;
  });
  const smooth = (k: 0 | 1) =>
    ring.map((_, i) => {
      let sum = 0;
      for (let j = -3; j <= 3; j++) sum += ring[(i + j + count) % count]?.[k] ?? 0;
      return sum / 7;
    });
  const [radii, heights] = [smooth(0), smooth(1)];
  const around = (values: number[], x: number, z: number) => {
    const at = ((Math.atan2(x, z - axis) / (Math.PI * 2) + 1) % 1) * count;
    const i = Math.floor(at);
    const [p, q] = [values[i % count] ?? 0, values[(i + 1) % count] ?? 0];
    return p + (q - p) * (at - i);
  };
  const reach = (x: number, z: number) => Math.hypot(x, z - axis) - around(radii, x, z);
  const over = (x: number, y: number, z: number) => y - around(heights, x, z);
  return {
    rib: (x, y, z) => Math.hypot(reach(x, z) - 0.003, over(x, y, z) * 0.75) - 0.009,
    open: (x, y, z) => Math.max(-over(x, y, z), reach(x, z) - 0.012),
    on: (x, y, z) => over(x, y, z) > -0.012 && reach(x, z) < 0.024,
  };
}

/** A letter jacket's stripes above a hem or cuff edge: wider than a cell of its mesh, or parts of one would be missed. */
const STRIPES = [0.0135, 0.0295];
const STRIPE_HALF = 0.0037;

/** The solid of a top with `c`'s cut, worn over `under` (the trousers). */
function topSolid(b: Body, c: TopCut, under: Field): Field {
  const neck = collar(b, c);
  const torso = b.parts.torso;
  const hang = drape(b, c.hem, 1.27, (x, y, z) => under(x, y, z) + c.ease - GAP);
  const bandEase = c.ease * 0.75;
  const body: Field = (x, y, z) => {
    const e =
      c.ease - (c.ease - bandEase) * (1 - smoothstep(c.hem + c.band - 0.02, c.hem + c.band, y));
    const turn = Math.atan2(x, z);
    const slack = c.hem + c.band + 0.045;
    // Cloth gathers over the band and bends at the waist; the chest stays smooth under it.
    const fold =
      c.fold *
      (1 - 0.7 * smoothstep(0.15, 0.1, Math.abs(x)) * smoothstep(0, 0.06, z)) *
      (c.band > 0 ? 1 : 0.25) *
      (near(y, slack, 0.04) * (0.9 + 0.5 * crease(y, turn, 0.036, 0.4)) +
        near(y, slack + 0.09, 0.06) * 0.7 * crease(y, turn, 0.05, 2.1));
    const d = smin(torso(x, y, z), hang(x, y, z), 0.02) - e - fold;
    // The neckline opens only around the neck: past it the shoulders rise over its height and stay covered.
    const cut = smax(smax(d, c.hem - y, EDGE), -neck.open(x, y, z), EDGE);
    return smin(cut, neck.rib(x, y, z), 0.016);
  };
  const arms = SIDES.map((side) => {
    const s = along(b, side);
    const a = b.parts[`arm${side}`];
    const s0 = b.at(`arm${side}`);
    const d0 = armDirection(side);
    const cuffEase = c.cuff > 0 ? c.armEase * 0.45 : c.armEase * 1.25;
    return (x: number, y: number, z: number) => {
      const t = s(x, y, z);
      const e =
        c.armEase +
        (cuffEase - c.armEase) * smoothstep(c.sleeve - c.cuff - 0.03, c.sleeve - c.cuff, t);
      const turn = Math.atan2(z - s0[2], (x - s0[0]) * -d0[1] + (y - s0[1]) * d0[0] * sign(side));
      const fold =
        c.fold *
        (near(t, UPPER_ARM, 0.055) * 0.55 * crease(t, turn, 0.034, 1.1) +
          near(t, 0.1, 0.05) * 0.3 * crease(t, turn, 0.045, 3.2) +
          (c.cuff > 0
            ? near(t, c.sleeve - c.cuff - 0.035, 0.035) * (0.7 + 1.2 * crease(t, turn, 0.028, 0.2))
            : 0));
      return smax(a(x, y, z) - e - fold, t - c.sleeve, EDGE);
    };
  });
  return (x, y, z) => {
    const d = smin(body(x, y, z), Math.min(arms[0]?.(x, y, z) ?? 1, arms[1]?.(x, y, z) ?? 1), 0.02);
    return smax(smin(d, under(x, y, z) - GAP, 0.02), c.hem - y, EDGE);
  };
}

const TOP_REGION: Region = { min: [-0.72, 0.76, -0.22], max: [0.72, 1.55, 0.2], cell: 0.0062 };
/** The neckline's rib is little wider than a cell of the rest; a hood fits in whole, so no seam crosses it. */
const NECK_REGION: Region = {
  min: [-0.14, 1.385, -0.165],
  max: [0.14, 1.525, 0.1],
  cell: 0.0036,
};

/** A top's meshes: `fine` regions and, around them, the rest of it. */
function topRegions(...fine: Region[]): Region[] {
  // Two coarse cells of overlap: less leaves hairline gaps where the coarse mesh stops short.
  const inset = 2 * TOP_REGION.cell;
  return [
    {
      ...TOP_REGION,
      skip: (x, y, z) =>
        fine.some(
          ({ min, max }) =>
            x > min[0] + inset &&
            x < max[0] - inset &&
            y > min[1] + inset &&
            y < max[1] - inset &&
            z > min[2] + inset &&
            z < max[2] - inset,
        ),
      sink: sinkUnder(fine, TOP_REGION.cell),
    },
    ...fine,
  ];
}

interface Where {
  readonly trim: boolean;
  readonly onArm: boolean;
  /** Around the band, for ribbing. */
  readonly u: number;
}

/** Which part of a top a point is on: the neck, hem or cuff bands, a sleeve, or the body. */
function topPaint(b: Body, c: TopCut) {
  const s = SIDES.map((side) => along(b, side));
  const neck = collar(b, c);
  return (x: number, y: number, z: number): Where => {
    const t = Math.max(s[0]?.(x, y, z) ?? 0, s[1]?.(x, y, z) ?? 0);
    // The torso's sides lie as far along the arm as its sleeve does, but not as near to it.
    const arm = Math.min(b.parts.armL(x, y, z), b.parts.armR(x, y, z));
    const onArm = t > 0.03 && arm < c.armEase + 0.012;
    const u = Math.atan2(x, z);
    if (onArm && c.cuff > 0 && t > c.sleeve - c.cuff) return { trim: true, onArm, u: t };
    if (!onArm && y < c.hem + c.band) return { trim: true, onArm, u: u * 0.12 };
    if (y > 1.35 && neck.on(x, y, z)) return { trim: true, onArm, u: u * 0.05 };
    return { trim: false, onArm, u };
  };
}

function tee(b: Body, under: Field): Garment {
  const c: TopCut = {
    ease: 0.009,
    armEase: 0.012,
    sleeve: 0.16,
    cuff: 0,
    hem: 0.9,
    band: 0,
    neck: 1.476,
    scoop: 0.66,
    fold: 0.0022,
  };
  const where = topPaint(b, c);
  return {
    name: "tee",
    layer: "top",
    field: topSolid(b, c, under),
    regions: topRegions(NECK_REGION),
    parts: upperParts,
    print: { min: [0.03, 1.2], max: [0.1, 1.3] },
    paint: (x, y, z) => {
      const w = where(x, y, z);
      const n = 0.98 + 0.02 * wobble(x, y, z, 160);
      if (w.trim) return { zone: "topTrim", shade: rib(w.u, 0.002) };
      if (x > 0.03 && x < 0.1 && z > 0.06 && y > 1.2 && y < 1.3) return { zone: "print", shade: n };
      return { zone: "top", shade: n };
    },
  };
}

function hoodie(b: Body, under: Field): Garment {
  const c: TopCut = {
    ease: 0.0135,
    armEase: 0.0165,
    sleeve: ARM - 0.012,
    cuff: 0.05,
    hem: 0.885,
    band: 0.055,
    neck: 1.486,
    scoop: 0.52,
    fold: 0.003,
  };
  const where = topPaint(b, c);
  const base = topSolid(b, c, under);
  // The hood lies folded on the upper back; its edges come round the neck to the front.
  const hood = SIDES.map((s) =>
    smin3(
      capsule(mirror([0.0, 1.472, -0.112], s), mirror([0.068, 1.466, -0.088], s), 0.034),
      capsule(mirror([0.066, 1.466, -0.088], s), mirror([0.078, 1.452, -0.02], s), 0.021),
      capsule(mirror([0.078, 1.452, -0.02], s), mirror([0.046, 1.408, 0.066], s), 0.016),
    ),
  );
  const hooded: Field = (x, y, z) => {
    let d = base(x, y, z);
    for (const h of hood) d = smin(d, h(x, y, z), 0.02);
    return d;
  };
  // The pocket is raised over the fabric, so it follows it wherever it lies: slanted openings, straight top and foot.
  const pocket = (x: number, y: number) => {
    const w = 0.112 - Math.max(0, y - 0.985) * 0.52;
    return Math.max(Math.abs(x) - w, Math.abs(y - 1.0) - 0.06);
  };
  const front = (x: number, y: number, z: number) => z > 0 && Math.abs(x) < 0.15 && y < 1.1;
  const field: Field = (x, y, z) =>
    hooded(x, y, z) - (front(x, y, z) ? 0.0042 * smoothstep(0.002, -0.002, pocket(x, y)) : 0);
  const POCKET_REGION: Region = {
    min: [-0.125, 0.925, 0.05],
    max: [0.125, 1.075, 0.16],
    cell: 0.0032,
  };
  return {
    name: "hoodie",
    layer: "top",
    field,
    regions: topRegions(NECK_REGION, POCKET_REGION),
    parts: upperParts,
    print: { min: [-0.1, 1.13], max: [0.1, 1.31] },
    paint: (x, y, z) => {
      const n = 0.97 + 0.03 * wobble(x, y, z, 120);
      const w = where(x, y, z);
      if (w.trim) return { zone: "topTrim", shade: rib(w.u, 0.003) };
      const p = pocket(x, y);
      if (front(x, y, z) && p < 0.0035) return { zone: "top", shade: p > -0.001 ? 0.9 : n * 0.98 };
      for (const h of hood) if (h(x, y, z) < 0.004) return { zone: "top", shade: n * 0.94 };
      return { zone: "top", shade: n };
    },
  };
}

/** The hoodie's drawstrings, hanging from the neckline on the chest, with a knot at each end. */
function drawstrings(outer: Field): Garment {
  const ropes = SIDES.flatMap((s) => {
    const long = s === "L" ? 1.292 : 1.305;
    const laid = densify(
      [
        mirror([0.03, 1.452, 0.075], s),
        mirror([0.036, 1.39, 0.12], s),
        mirror([0.034, 1.34, 0.13], s),
        mirror([0.037, long, 0.13], s),
      ],
      4,
    ).map((q) => onto(outer, q, 0.0022));
    const end = laid[laid.length - 1] ?? [0, 0, 0];
    return [
      ...laid.slice(1).map((q, i) => capsule(laid[i] ?? q, q, 0.0028)),
      capsule(end, [end[0], end[1] - 0.011, end[2]], 0.0038),
    ];
  });
  return {
    name: "drawstrings",
    layer: "top",
    field: (x, y, z) => {
      let d = 1;
      for (const r of ropes) d = Math.min(d, r(x, y, z));
      return d;
    },
    hidden: outer,
    regions: [{ min: [-0.055, 1.26, 0.03], max: [0.055, 1.47, 0.16], cell: 0.0022 }],
    parts: ["torso"],
    paint: (_x, y) => ({
      zone: "topAccent",
      shade: y < 1.3 ? 0.8 : 0.92 + 0.08 * Math.sin(y * 1400),
    }),
  };
}

function varsity(b: Body, under: Field): Garment {
  const c: TopCut = {
    ease: 0.014,
    armEase: 0.0165,
    sleeve: ARM - 0.014,
    cuff: 0.045,
    hem: 0.88,
    band: 0.045,
    neck: 1.49,
    scoop: 0.56,
    fold: 0.0045,
  };
  const where = topPaint(b, c);
  const snaps = [1.36, 1.27, 1.18, 1.09, 0.99];
  return {
    name: "varsity",
    layer: "top",
    field: topSolid(b, c, under),
    regions: topRegions(NECK_REGION),
    parts: upperParts,
    print: { min: [0.025, 1.2], max: [0.105, 1.3] },
    paint: (x, y, z) => {
      const n = 0.97 + 0.03 * wobble(x, y, z, 140);
      const w = where(x, y, z);
      if (w.trim) {
        // Two stripes of the body colour through the hem and cuff ribbing, as on a letter jacket.
        const at = w.onArm ? w.u - (c.sleeve - c.cuff) : y - c.hem;
        const stripe = STRIPES.some((s) => Math.abs(at - s) < STRIPE_HALF);
        return {
          zone: stripe ? "top" : "topTrim",
          shade: rib(w.onArm ? Math.atan2(x, z) * 0.05 : w.u, 0.003),
        };
      }
      if (z > 0.05 && Math.abs(x) < 0.0035) return { zone: "topTrim", shade: 0.7 };
      if (z > 0.05 && Math.abs(x) < 0.011 && snaps.some((s) => Math.abs(y - s) < 0.007)) {
        return { zone: "metal", shade: 1 };
      }
      if (x > 0.025 && x < 0.105 && y > 1.2 && y < 1.3 && z > 0.07)
        return { zone: "print", shade: n };
      return { zone: w.onArm ? "topAccent" : "top", shade: n };
    },
  };
}

function sweater(b: Body, under: Field): Garment {
  const c: TopCut = {
    ease: 0.015,
    armEase: 0.016,
    sleeve: ARM - 0.01,
    cuff: 0.055,
    hem: 0.88,
    band: 0.05,
    neck: 1.482,
    scoop: 0.56,
    fold: 0.0035,
  };
  const where = topPaint(b, c);
  return {
    name: "sweater",
    layer: "top",
    field: topSolid(b, c, under),
    regions: topRegions(NECK_REGION),
    parts: upperParts,
    paint: (x, y, z) => {
      const w = where(x, y, z);
      if (w.trim) return { zone: "topTrim", shade: rib(w.u, 0.0028) };
      // A cable down the front and knit ribs elsewhere.
      const cable =
        Math.abs(x) < 0.035 && z > 0 && !w.onArm
          ? 0.82 + 0.18 * Math.abs(Math.sin((y * 70 + Math.abs(x) * 90) * Math.PI))
          : rib(w.u * 0.1, 0.004);
      return { zone: "top", shade: cable * (0.98 + 0.02 * wobble(x, y, z, 200)) };
    },
  };
}

interface BottomCut {
  readonly ease: number;
  /** Ease at the hem: a taper (joggers) or a straight leg. */
  readonly hemEase: number;
  readonly hem: number;
  /** A tighter cuff above the hem, this tall (0 for none). */
  readonly cuff: number;
  /** A turned-up hem, this tall (0 for none). */
  readonly turnup: number;
  /** How deep the fabric creases, metres. */
  readonly fold: number;
  readonly waist: number;
  readonly band: number;
}

const waistline = (c: BottomCut) => (z: number) => c.waist - Math.max(0, z) * 0.12;

function bottomSolid(b: Body, c: BottomCut, under: Field): Field {
  const waistY = waistline(c);
  const torso = b.parts.torso;
  const g = b.proportions.girth;
  // A cut leg hangs straight past the knee and calf instead of hugging them.
  const legs = SIDES.map((s) => {
    const knee = b.at(`shin${s}`);
    const foot = b.at(`foot${s}`);
    const upper = roundCone(mirror([0.094, 0.8, 0.004], s), knee, 0.07 * g, 0.0535 * g);
    const lower = roundCone(knee, [foot[0], foot[1], foot[2] + 0.004], 0.0535 * g, 0.043 * g);
    const leg = b.parts[`leg${s}`];
    return (x: number, y: number, z: number) =>
      smin(leg(x, y, z), smin(upper(x, y, z), lower(x, y, z), 0.03), 0.02);
  });
  return (x, y, z) => {
    const knee = smoothstep(0.1, 0.7, y);
    const cuffed = c.cuff > 0 ? 1 - smoothstep(c.hem + c.cuff - 0.008, c.hem + c.cuff, y) : 0;
    const e = c.hemEase + (c.ease - c.hemEase) * knee;
    const turned = c.turnup > 0 ? 1 - smoothstep(c.hem + c.turnup - 0.004, c.hem + c.turnup, y) : 0;
    const legEase = e + (c.hemEase * 0.6 - e) * cuffed + 0.0045 * turned;
    const hips = smax(torso(x, y, z) - c.ease, y - waistY(z), EDGE);
    const side = x > 0 ? 1 : -1;
    const turn = Math.atan2(x - side * 0.098, z);
    const gather = c.hem + c.cuff + c.turnup + 0.04;
    const fold =
      c.fold *
      (near(y, gather, 0.045) * (0.6 + 1.2 * crease(y, turn, 0.03, side)) +
        near(y, 0.5, 0.07) * 0.35 * crease(y, turn, 0.042, side * 2.2) +
        near(y, 0.85, 0.05) * 0.7 * crease(y + Math.abs(x) * 0.6, turn, 0.04, 0.8));
    const leg = Math.min(legs[0]?.(x, y, z) ?? 1, legs[1]?.(x, y, z) ?? 1) - legEase - fold;
    const d = smax(smin(hips, smax(leg, y - waistY(z), EDGE), 0.015), c.hem - y, EDGE);
    // Only the shoe's collar inside the leg pushes the cloth out: the laces and toes in front of it stay clear.
    const inside = Math.max(under(x, y, z) - GAP, leg - 0.012);
    return smax(Math.min(d, inside), c.hem - y, EDGE);
  };
}

const BOTTOM_REGION: Region = { min: [-0.3, 0.04, -0.2], max: [0.3, 1.06, 0.19], cell: 0.006 };

function bottoms(b: Body, look: Appearance, under: Field): Garment {
  const fem = b.proportions.fem ? 1 : 0;
  const kind = look.bottom;
  // Long legs end over the shoe's collar, so high shoes show what they are.
  const hem = { sneakers: 0.078, hightops: 0.118, boots: 0.158 }[look.shoes];
  const c: BottomCut = {
    jeans: {
      ease: 0.009,
      hemEase: 0.012,
      fold: 0.0035,
      hem,
      cuff: 0,
      turnup: 0.034,
      waist: 0.995 + fem * 0.01,
      band: 0.036,
    },
    joggers: {
      ease: 0.018,
      hemEase: 0.016,
      fold: 0.005,
      hem: hem - 0.006,
      cuff: 0.045,
      turnup: 0,
      waist: 1.0 + fem * 0.01,
      band: 0.045,
    },
    shorts: {
      ease: 0.018,
      hemEase: 0.024,
      fold: 0.003,
      hem: 0.47,
      cuff: 0,
      turnup: 0,
      waist: 0.995 + fem * 0.01,
      band: 0.04,
    },
  }[kind];
  const waistY = waistline(c);
  const thigh = SIDES.map((s) => b.at(`thigh${s}`));
  return {
    name: kind,
    layer: "bottom",
    field: bottomSolid(b, c, under),
    regions: [BOTTOM_REGION],
    parts: lowerParts,
    paint: (x, y, z) => {
      const n = 0.97 + 0.03 * wobble(x, y, z, 150);
      const around = Math.atan2(x, z);
      if (y > waistY(z) - c.band) {
        if (kind === "joggers") return { zone: "bottomTrim", shade: rib(around * 0.1, 0.004) };
        const loop =
          kind === "jeans" &&
          [0.6, 1.4, 2.2, 3.0].some((a) => Math.abs(Math.abs(around) - a) < 0.05);
        return { zone: loop ? "bottomStitch" : "bottomTrim", shade: loop ? 0.8 : n * 0.92 };
      }
      if (c.cuff > 0 && y < c.hem + c.cuff)
        return { zone: "bottomTrim", shade: rib(around * 0.05, 0.003) };
      // The inside of the cloth shows on a turned-up hem: paler than its face.
      if (y < c.hem + c.turnup)
        return { zone: "bottomTurnup", shade: y > c.hem + c.turnup - 0.007 ? 0.8 : n };
      const t = thigh[x >= 0 ? 0 : 1] ?? [0, 0, 0];
      const a = Math.atan2(Math.abs(x) - Math.abs(t[0]), z - t[2]);
      if (kind === "joggers") {
        const stripe = Math.abs(a - Math.PI / 2) < 0.2 && y < 0.92;
        return { zone: stripe ? "bottomStitch" : "bottom", shade: n };
      }
      // Seams and pocket edges are narrower than a cell, so they only darken the cloth: a colour would look ragged.
      const seam = Math.abs(Math.abs(a) - Math.PI / 2) < 0.09 && y < 0.92;
      const fly = z > 0.05 && Math.abs(x + 0.012) < 0.004 && y > 0.86;
      const off = Math.max(Math.abs(Math.abs(x) - 0.072) - 0.036, Math.abs(y - 0.905) - 0.055);
      const pocketed = z < -0.05 && Math.abs(off) < 0.004;
      const slash = z > 0.02 && Math.abs(Math.hypot(Math.abs(x) - 0.13, y - 1.0) - 0.075) < 0.004;
      if (seam || fly || pocketed || slash) return { zone: "bottom", shade: n * 0.72 };
      // Denim fades where it wears: the fronts of the thighs and the knees.
      const fade =
        kind === "jeans"
          ? smoothstep(0.03, 0.09, z - t[2]) * (1 - smoothstep(0.78, 0.9, y)) * 0.14
          : 0;
      return { zone: "bottom", shade: n * (1 + fade) };
    },
  };
}

function shoes(b: Body, look: Appearance): Garment {
  const kind = look.shoes;
  const c = {
    sneakers: { ease: 0.0085, sole: 0.026, flare: 0.0125, collar: 0.09, toe: 0 },
    hightops: { ease: 0.009, sole: 0.025, flare: 0.0125, collar: 0.16, toe: 0.001 },
    boots: { ease: 0.0125, sole: 0.036, flare: 0.0175, collar: 0.2, toe: 0.006 },
  }[kind];
  const sock = kind === "sneakers";
  const sides = SIDES.map((s) => {
    const foot = b.parts[`foot${s}`];
    const leg = b.parts[`leg${s}`];
    const ankle = b.at(`foot${s}`);
    const ball = b.at(`toes${s}`);
    // Room over the toes: a shoe is rounder and taller there than a foot.
    const box = ellipsoid(
      [ball[0] - sign(s) * 0.003, 0.036, ball[2] + 0.027],
      [0.042, kind === "boots" ? 0.034 : 0.029, 0.051],
    );
    const last: Field = (x, y, z) =>
      smin(smin(foot(x, y, z), leg(x, y, z), 0.015), box(x, y, z) + 0.004 - c.toe, 0.02);
    // Laces cross the tongue from the ankle down to the toes, lying on the upper.
    const rows = kind === "sneakers" ? 5 : 7;
    const laces = Array.from({ length: rows }, (_, i) => {
      const t = i / (rows - 1);
      const high = kind === "sneakers" ? 0.084 : c.collar - 0.022;
      const y = high + (0.066 - high) * Math.min(1, t * 1.15) - 0.006 * t;
      const z = ankle[2] + 0.05 + 0.062 * t ** 1.3;
      const x = ankle[0] + (ball[0] - ankle[0]) * t;
      const half = 0.019 - 0.003 * t;
      const tilt = i % 2 === 0 ? 0.003 : -0.003;
      const l = onto(last, [x - half, y - 0.008, z - tilt], c.ease + 0.0015);
      const m = onto(last, [x, y + 0.012, z + 0.012], c.ease + 0.0035);
      const r = onto(last, [x + half, y - 0.008, z + tilt], c.ease + 0.0015);
      const [one, two] = [capsule(l, m, 0.0027), capsule(m, r, 0.0027)];
      return (px: number, py: number, pz: number) => Math.min(one(px, py, pz), two(px, py, pz));
    });
    return { last, ankle, ball, laces, s: sign(s) };
  });
  const laced = (x: number, y: number, z: number) => {
    let d = 1;
    for (const l of sides[x >= 0 ? 0 : 1]?.laces ?? []) d = Math.min(d, l(x, y, z));
    return d;
  };
  const collarY = (z: number, ankleZ: number) =>
    c.collar +
    0.02 * smoothstep(0.0, -0.05, z - ankleZ) +
    (kind === "sneakers" ? 0.016 * smoothstep(0.02, 0.05, z - ankleZ) : 0);
  // The midsole's top edge rises at the toe and the heel.
  const soleY = (z: number, ankleZ: number) =>
    c.sole +
    0.007 * smoothstep(0.15, 0.21, z - ankleZ) +
    0.006 * smoothstep(-0.02, -0.06, z - ankleZ);
  const field: Field = (x, y, z) => {
    let d = 1;
    for (const s of sides) {
      const f = s.last(x, y, z);
      const az = s.ankle[2];
      const upper = smax(f - c.ease, y - collarY(z, az), 0.005);
      const flare = c.flare - 0.003 * smoothstep(0.012, 0, y);
      const sole = smax(smax(f - flare, y - soleY(z, az), 0.004), -y, 0.003);
      d = Math.min(d, smin(upper, sole, 0.002));
      if (sock) d = Math.min(d, smax(f - 0.006, y - 0.137, EDGE));
    }
    return smin(d, laced(x, y, z), 0.0012);
  };
  return {
    name: kind,
    layer: "shoes",
    field,
    regions: [{ min: [-0.2, -0.008, -0.13], max: [0.2, 0.23, 0.26], cell: 0.0034 }],
    parts: ["legL", "legR", "footL", "footR"],
    paint: (x, y, z) => {
      const s = sides[x >= 0 ? 0 : 1];
      const ankle = s?.ankle ?? [0, 0, 0];
      const f = s?.last(x, y, z) ?? 0;
      if (laced(x, y, z) < 0.0012) return { zone: "topAccent", shade: 1 };
      if (sock && f < 0.0085 && y > collarY(z, ankle[2]) - 0.004)
        return { zone: "sock", shade: rib(Math.atan2(x - ankle[0], z - ankle[2]) * 0.03, 0.002) };
      const rim = soleY(z, ankle[2]);
      if (y < rim + 0.001) {
        if (y < 0.009) return { zone: "sole", shade: 0.42 + 0.2 * Math.abs(Math.sin(z * 260)) };
        return { zone: "sole", shade: y > rim - 0.005 ? 0.82 : 1 };
      }
      const dz = z - ankle[2];
      const dx = Math.abs(x - ankle[0] - (dz > 0 ? dz * 0.027 * (s?.s ?? 1) : 0));
      const n = 0.98 + 0.02 * wobble(x, y, z, 220);
      const tongue = dx < 0.017 && dz > 0.028 && dz < 0.12 && y > rim + 0.02;
      if (tongue) return { zone: "shoeAccent", shade: 0.86 };
      const stay = dx < 0.027 && dz > 0.028 && dz < 0.125 && y > rim + 0.016;
      if (stay) return { zone: "shoe", shade: 0.86 * n };
      if (kind === "boots") return { zone: "shoe", shade: (dz > 0.135 ? 0.8 : 1) * n };
      const heel = dz < -0.022 - Math.max(0, y - 0.07) * 0.3;
      const toe = dz > 0.15 - dx * 0.6;
      if (heel || (kind === "hightops" && y > c.collar - 0.014))
        return { zone: "shoeAccent", shade: n };
      if (toe) return { zone: kind === "hightops" ? "sole" : "shoe", shade: 0.9 * n };
      // A slanting bar on the outside and inside of the quarter.
      const bar = Math.abs(dz - 0.052 - (y - rim) * 0.75);
      return { zone: bar < 0.008 && y < 0.082 ? "shoeAccent" : "shoe", shade: n };
    },
  };
}

/** Round the left ear, clear of the cheek and the skull beside it. */
const ear = ellipsoid([0.085, 1.604, -0.018], [0.022, 0.082, 0.06]);

const HAIR_REGION: Region = { min: [-0.125, 1.44, -0.215], max: [0.125, 1.81, 0.135], cell: 0.003 };

/**
 * What hair and hats are thickened from: the head's loft field understates distance away from its surface, so a
 * thick offset of it swells far out; an ellipsoid over the cranium takes the thick layer, the head only a thin one.
 */
function scalp(b: Body): (x: number, y: number, z: number, t: number) => number {
  const head = b.parts.head;
  const fem = b.proportions.fem ? 1 : 0;
  const cranium = ellipsoid([0, 1.655, -0.0075], [0.0735 - fem * 0.002, 0.1035, 0.0985]);
  // Thicker over and before the ears, where the baked skin stands a few millimetres proud of the sculpt.
  const root = (x: number, y: number, z: number) =>
    0.0045 * (1 - smoothstep(0.02, 0.046, Math.hypot(Math.abs(x) - 0.076, y - 1.648, z - 0.01)));
  return (x, y, z, t) =>
    Math.min(cranium(x, y, z) - t, head(x, y, z) - Math.min(t, 0.0025) - root(x, y, z));
}

/** Where a point lies on hair combed outwards from a whorl: the turn about the whorl, and metres along the strand. */
type Comb = (x: number, y: number, z: number) => { readonly turn: number; readonly run: number };

/** Hair combed from a whorl `back` radians behind the top of the head. */
function combed(back: number): Comb {
  const c = Math.cos(back);
  const s = Math.sin(back);
  return (x, y, z) => {
    const dy = y - 1.675;
    const dz = z + 0.012;
    const up = dy * c - dz * s;
    const front = dy * s + dz * c;
    const flat = Math.hypot(x, front);
    // Below the middle of the head strands hang straight, so length counts by height there.
    return {
      turn: Math.atan2(x, front),
      run: Math.atan2(flat, Math.max(up, 0)) * 0.09 - Math.min(up, 0),
    };
  };
}

/** Locks of hair: ridges along the strands, 0 in the partings between them and 1 on their backs. */
function locks(comb: Comb, count: number, stray: number): Field {
  return (x, y, z) => {
    const { turn: a, run } = comb(x, y, z);
    const bend = Math.sin(a * 3 + 1) * stray + Math.sin(run * 60 + a * 5) * stray * 0.5;
    const wide = Math.abs(Math.sin((a * count) / 2 + bend));
    const fine = Math.abs(Math.sin(a * count + bend * 2 + 0.7));
    return (
      0.7 * wide ** 0.7 * smoothstep(0.015, 0.06, run) + 0.3 * fine * smoothstep(0.045, 0.09, run)
    );
  };
}

/** Round curls: how near a point is to the middle of its closest curl, 0 to 1, from a jittered grid of centres. */
function curls(size: number): Field {
  const jitter = (i: number, j: number, k: number, n: number) => {
    const s = Math.sin(i * 127.1 + j * 311.7 + k * 74.7 + n * 53.3) * 43758.5453;
    return s - Math.floor(s);
  };
  return (x, y, z) => {
    const [gx, gy, gz] = [x / size, y / size, z / size];
    const [i0, j0, k0] = [Math.floor(gx), Math.floor(gy), Math.floor(gz)];
    let near = 4;
    for (let i = i0 - 1; i <= i0 + 1; i++)
      for (let j = j0 - 1; j <= j0 + 1; j++)
        for (let k = k0 - 1; k <= k0 + 1; k++) {
          const dx = i + 0.2 + 0.6 * jitter(i, j, k, 0) - gx;
          const dy = j + 0.2 + 0.6 * jitter(i, j, k, 1) - gy;
          const dz = k + 0.2 + 0.6 * jitter(i, j, k, 2) - gz;
          near = Math.min(near, dx * dx + dy * dy + dz * dz);
        }
    return Math.max(0, 1 - near);
  };
}

function hair(b: Body, look: Appearance): Garment {
  const head = b.parts.head;
  const fem = b.proportions.fem ? 1 : 0;
  const style = look.hair;
  const over = scalp(b);
  const comb = combed({ crop: 0.62, bob: 0.25, ponytail: 1.5, curls: 0.4, buzz: 0.62 }[style]);
  const lock = {
    crop: locks(comb, 24, 0.55),
    bob: locks(comb, 26, 0.12),
    ponytail: locks(comb, 30, 0.05),
    curls: curls(0.021),
    buzz: (() => 0.5) as Field,
  }[style];
  /** The hair's depth over the scalp, before it thins towards the hairline. */
  const depth = (x: number, y: number, z: number): number => {
    const top = smoothstep(1.665, 1.735, y);
    const l = lock(x, y, z);
    switch (style) {
      case "buzz":
        return 0.004;
      case "crop": {
        const quiff = smoothstep(-0.01, 0.07, z) * top;
        return 0.0035 + top * 0.011 + quiff * 0.008 + l * (0.0015 + top * 0.0055);
      }
      case "bob":
        return 0.009 + top * 0.004 + l * 0.002;
      case "ponytail":
        return 0.0045 + top * 0.003 + l * 0.0016;
      case "curls":
        return 0.012 + top * 0.012 + l * 0.011;
    }
  };
  const ragged = { crop: 0.004, bob: 0.001, ponytail: 0.0012, curls: 0.006, buzz: 0 }[style];
  const above = (x: number, y: number, z: number) =>
    y - hairline(x, z, fem) - (0.5 - lock(x, y, z)) * ragged;
  const shell: Field = (x, y, z) => {
    const h = above(x, y, z);
    // It grows out of the skin: as deep at its edge as behind it, it would sit on the head like a cap.
    const t = 0.002 + (depth(x, y, z) - 0.002) * smoothstep(0, 0.03, h);
    return smax(over(x, y, z, t), -h, 0.003);
  };
  let field = shell;
  let bones: Garment["bones"];
  if (style === "bob") {
    // A bell from the crown to the jaw, parted on one side, open over the face, its ends turned in.
    const bell = ellipsoid([0, 1.63, -0.016], [0.0885, 0.121, 0.106]);
    const face = ellipsoid([0, 1.6, 0.1], [0.064, 0.092, 0.082]);
    // A lock down each side of the face: cut there, the hair would end in a sheet too thin to mesh cleanly.
    const frame = blend(
      SIDES.flatMap((s) => {
        const [top, mid, end] = [
          mirror([0.061, 1.688, 0.049], s),
          mirror([0.0715, 1.63, 0.037], s),
          mirror([0.0705, 1.566, 0.027], s),
        ];
        return [roundCone(top, mid, 0.006, 0.0085), roundCone(mid, end, 0.0085, 0.0045)];
      }),
      0.006,
    );
    const sweep = ellipsoid([-0.026, 1.7, 0.06], [0.05, 0.02, 0.024], axes(0.3, -0.35, 0.42));
    const sweep2 = ellipsoid([0.046, 1.694, 0.05], [0.03, 0.02, 0.022], axes(0.3, 0.5, -0.75));
    field = (x, y, z) => {
      const open = face(x, y, z);
      const foot = 1.548 + Math.max(0, -z) * 0.05;
      // The locks lie flat where the hair is cut: a cut across their ridges leaves a jagged edge.
      const l = lock(x, y, z) * smoothstep(0.002, 0.022, Math.min(open, y - foot));
      const ends = foot + 0.003 * Math.sin(Math.atan2(x, z + 0.012) * 9);
      let d = smin(shell(x, y, z), smax(bell(x, y, z) - l * 0.003, ends - y, 0.008), 0.02);
      d = smax(d, -open, 0.012);
      const fringe = smin(sweep(x, y, z), sweep2(x, y, z), 0.008) - l * 0.0025;
      d = smin(smin(d, fringe, 0.014), frame(x, y, z), 0.014);
      const part = Math.hypot(x - 0.021, Math.max(0, -0.05 - z), Math.max(0, 1.7 - y));
      d += 0.003 * (1 - smoothstep(0, 0.006, part)) * smoothstep(0.004, 0.02, open);
      return smax(d, -(head(x, y, z) + 0.0015), 0.002);
    };
  } else if (style === "ponytail") {
    const p0 = b.at("tail0");
    const p1 = b.at("tail1");
    const p2 = b.at("tail2");
    const tie = torus(p0, 0.0135, 0.0055, axes(0.95, 0, 0));
    // One curve: up out of the tie, over, and down to ends of three lengths.
    const along = (t: number, ends: V3): V3 => {
      const [a, c] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2];
      const [d, e] = [3 * t * t * (1 - t), t ** 3];
      const at = (i: 0 | 1 | 2) =>
        a * p0[i] +
        c * (p1[i] + (i === 1 ? 0.045 : -0.022)) +
        d * (p2[i] + (i === 2 ? -0.018 : 0)) +
        e * ends[i];
      return [at(0), at(1), at(2)];
    };
    const STEPS = 9;
    const lockOf = (ends: V3, wide: number): Field => {
      const width = (t: number) =>
        wide * (0.42 + 0.58 * smoothstep(0, 0.4, t)) * (1 - 0.86 * smoothstep(0.6, 1, t));
      return blend(
        Array.from({ length: STEPS }, (_, i) => {
          const [t, u] = [i / STEPS, (i + 1) / STEPS];
          return roundCone(along(t, ends), along(u, ends), width(t), width(u));
        }),
        0.006,
      );
    };
    const strands = [
      lockOf([0.002, p2[1] - 0.11, p2[2] + 0.016], 0.0255),
      lockOf([0.02, p2[1] - 0.088, p2[2] + 0.004], 0.021),
      lockOf([-0.019, p2[1] - 0.075, p2[2] + 0.01], 0.021),
    ];
    const bundle = blend(strands, 0.014);
    const tail: Field = (x, y, z) =>
      bundle(x, y, z) -
      0.0022 *
        smoothstep(p1[1] + 0.012, p1[1] - 0.03, y) *
        Math.abs(Math.sin(Math.atan2(x, z - p2[2]) * 6 + Math.sin(y * 22) * 0.5)) ** 0.7;
    field = (x, y, z) => smin(Math.min(shell(x, y, z), tie(x, y, z)), tail(x, y, z), 0.008);
    bones = (x, y, z) => {
      if (tail(x, y, z) > 0.004 || z > p0[2] + 0.012) return [];
      const t = Math.max(0, p0[1] - y);
      if (t < 0.03) return [["tail0", 1]];
      const a = smoothstep(0.03, 0.07, t);
      if (t < 0.11)
        return [
          ["tail1", a],
          ["tail0", 1 - a],
        ];
      const c = smoothstep(0.11, 0.15, t);
      return [
        ["tail2", c],
        ["tail1", 1 - c],
      ];
    };
  }
  return {
    name: style,
    layer: "hair",
    field,
    regions: [HAIR_REGION],
    parts: ["head"],
    ...(bones === undefined ? {} : { bones }),
    // Mirrored left to right, so the strands meet at the front and the back without a seam.
    uv: (x, y, z) => {
      if (bones !== undefined && bones(x, y, z).length > 0)
        return [Math.abs(Math.atan2(x, z + 0.14)) * 0.7, y * 7];
      const { turn: a, run } = comb(x, y, z);
      return [Math.abs(a) * 1.9, run * 7];
    },
    paint: (x, y, z) => {
      const deep =
        style === "buzz" ? 0.95 + 0.35 * wobble(x, y, z, 420) : 0.62 + 0.5 * lock(x, y, z);
      const lift = 0.85 + 0.15 * smoothstep(0, 0.012, head(x, y, z));
      return { zone: "hair", shade: 1.5 * deep * lift };
    },
  };
}

interface Hat {
  readonly garment: Garment;
  /** Negative where hair is under the hat: it is cut away there, so no style ever pokes through. */
  readonly hides: Field;
}

function hat(b: Body, look: Appearance): Hat | undefined {
  if (look.hat === "none") return undefined;
  const over = scalp(b);
  const hides =
    (edge: (z: number) => number): Field =>
    (x, y, z) =>
      Math.max(over(x, y, z, 0.034), edge(z) + 0.005 - y);
  if (look.hat === "beanie") {
    const edge = (z: number) => 1.661 - Math.max(0, -z) * 0.24;
    const ribs = (x: number, z: number) => Math.abs(Math.sin(Math.atan2(x, z + 0.01) * 30));
    const field: Field = (x, y, z) => {
      const cuff = 1 - smoothstep(edge(z) + 0.034, edge(z) + 0.038, y);
      // Close on the brow: standing off it, the cuff lets a line of light in between itself and its own shadow.
      const brow = smoothstep(0.02, 0.07, z) * (1 - smoothstep(1.7, 1.74, y));
      const slouch = smoothstep(1.72, 1.78, y) * smoothstep(0.05, -0.08, z) * 0.012;
      return smax(
        over(x, y, z, 0.0135 - 0.008 * brow + cuff * 0.005 + slouch + ribs(x, z) * 0.0012),
        edge(z) - y,
        0.005,
      );
    };
    return {
      hides: hides(edge),
      garment: {
        name: "beanie",
        layer: "hat",
        field,
        regions: [{ min: [-0.12, 1.6, -0.15], max: [0.12, 1.82, 0.13], cell: 0.0034 }],
        parts: ["head"],
        paint: (x, y, z) => {
          const shade = 0.78 + 0.22 * ribs(x, z);
          return { zone: y < edge(z) + 0.036 ? "hatTrim" : "hat", shade };
        },
      },
    };
  }
  const edge = (z: number) => 1.683 - Math.max(0, -z) * 0.24;
  // The peak: a thin shell curved down at its sides.
  const peak: Field = (x, y, z) => {
    const drop = x * x * 2.4 + Math.max(0, z - 0.08) * 0.22;
    const plate = Math.abs(y - (1.693 - drop)) - 0.0026;
    return smax(plate, ellipsoid([0, 1.69, 0.082], [0.07, 0.2, 0.078])(x, y, z), 0.003);
  };
  const button = sphere([0, 1.7725, -0.0075], 0.0065);
  const seam = (x: number, z: number) => Math.abs(Math.sin(Math.atan2(x, z + 0.0075) * 3));
  const crown: Field = (x, y, z) =>
    smax(over(x, y, z, 0.0125) + 0.001 * (1 - smoothstep(0, 0.08, seam(x, z))), edge(z) - y, EDGE);
  const field: Field = (x, y, z) =>
    Math.min(smin(crown(x, y, z), smax(peak(x, y, z), 0.05 - z, 0.004), 0.005), button(x, y, z));
  return {
    hides: hides(edge),
    garment: {
      name: "cap",
      layer: "hat",
      field,
      regions: [{ min: [-0.12, 1.6, -0.14], max: [0.12, 1.8, 0.175], cell: 0.0032 }],
      parts: ["head"],
      paint: (x, y, z) => {
        if (peak(x, y, z) < 0.002 && z > 0.085)
          return { zone: "hatTrim", shade: y < 1.693 - x * x * 2.4 - (z - 0.08) * 0.22 ? 0.7 : 1 };
        const stitched = seam(x, z) < 0.07 && y > edge(z) + 0.01;
        return { zone: "hat", shade: stitched ? 0.78 : 0.98 + 0.02 * wobble(x, y, z, 220) };
      },
    },
  };
}

function bag(look: Appearance, outer: Field): Garment[] {
  if (look.bag === "none") return [];
  const roll = look.bag === "rolltop";
  // Narrower at the top, fuller at the foot, with a rounded crown: canvas with books in it, not a case.
  const shaped = (centre: V3, half: V3, r: number): Field => {
    const solid = box([0, 0, 0], half, r);
    return (x, y, z) => {
      const t = (y - centre[1]) / half[1];
      const narrow = 1 - 0.1 * smoothstep(-0.4, 1, t);
      const lean = 0.012 * smoothstep(0, 1, t);
      return solid(x / narrow, y - centre[1], z - centre[2] - lean) * narrow;
    };
  };
  const main = roll
    ? shaped([0, 1.225, -0.196], [0.134, 0.205, 0.07], 0.035)
    : shaped([0, 1.205, -0.194], [0.138, 0.205, 0.072], 0.06);
  const pocket = roll
    ? shaped([0, 1.115, -0.262], [0.098, 0.07, 0.018], 0.016)
    : shaped([0, 1.115, -0.258], [0.108, 0.088, 0.028], 0.026);
  const top = roll
    ? capsule([-0.112, 1.444, -0.19], [0.112, 1.444, -0.19], 0.03)
    : torus([0, 1.413, -0.165], 0.026, 0.006, axes(Math.PI / 2, 0, 0));
  const buckle = box([0, 1.35, -0.264], [0.014, 0.115, 0.0035], 0.002);
  // Zips: a raised track round the crown of the main compartment and over the pocket.
  const zip = (y: number, z: number) =>
    roll || y < 1.13 ? 1 : Math.abs(z + 0.212 - 0.012 * smoothstep(0, 1, (y - 1.205) / 0.205));
  const lid = (x: number, y: number) => Math.abs(y - (roll ? 1.158 : 1.176) + x * x * 1.6);
  const pack: Field = (x, y, z) => {
    const canvas = 0.0014 * crease(y, x * 14, 0.06, 0.7);
    let d = main(x, y, z) - canvas + 0.0022 * (1 - smoothstep(0.002, 0.006, zip(y, z)));
    const front =
      pocket(x, y, z) + 0.002 * (z < -0.27 ? 1 - smoothstep(0.002, 0.005, lid(x, y)) : 0);
    d = smin(d, front, 0.006);
    d = smin(d, top(x, y, z), 0.008);
    if (roll) d = Math.min(d, buckle(x, y, z));
    // The pack's front hugs the wearer's back without entering it.
    return smax(d, -(outer(x, y, z) - 0.004), 0.012);
  };
  // Each strap runs from the top of the pack over the shoulder, down the chest and back under the arm, laid on the
  // top's surface so it never floats off it or sinks into it.
  const path: readonly V3[] = [
    [0.095, 1.37, -0.15],
    [0.128, 1.44, -0.08],
    [0.136, 1.46, -0.01],
    [0.13, 1.43, 0.06],
    [0.107, 1.33, 0.11],
    [0.122, 1.2, 0.09],
    [0.165, 1.12, 0.0],
    [0.118, 1.06, -0.11],
    [0.085, 1.055, -0.13],
  ];
  const segments = SIDES.flatMap((s) => {
    const laid = densify(
      path.map((q) => mirror(q, s)),
      6,
    ).map((q) => onto(outer, q, 0.0025));
    return laid.slice(1).map((q, i) => capsule(laid[i] ?? q, q, 0.021));
  });
  const strap: Field = (x, y, z) => {
    let tube = 1;
    for (const c of segments) tube = Math.min(tube, c(x, y, z));
    return smax(outer(x, y, z) - 0.005, tube, 0.002);
  };
  const region: Region = { min: [-0.24, 0.95, -0.34], max: [0.24, 1.53, 0.17], cell: 0.0058 };
  return [
    {
      name: look.bag,
      layer: "bag",
      field: pack,
      regions: [{ ...region, max: [0.24, 1.53, -0.07] }],
      bones: () => [["pack", 1]],
      paint: (x, y, z) => {
        const n = 0.96 + 0.04 * wobble(x, y, z, 170);
        if (roll && buckle(x, y, z) < 0.002)
          return { zone: Math.abs(y - 1.27) < 0.012 ? "metal" : "bagTrim", shade: 1 };
        if (!roll && top(x, y, z) < 0.003) return { zone: "bagTrim", shade: 1 };
        if (zip(y, z) < 0.004) return { zone: "metal", shade: 0.75 };
        if (pocket(x, y, z) < 0.004) {
          if (z < -0.27 && lid(x, y) < 0.004) return { zone: "bag", shade: 0.55 };
          // A woven label on the pocket.
          if (z < -0.27 && Math.abs(x) < 0.02 && Math.abs(y - 1.115) < 0.011)
            return { zone: "topAccent", shade: 0.9 };
          return { zone: "bag", shade: n * 1.1 };
        }
        if (y < 1.045) return { zone: "bagTrim", shade: 1 };
        return { zone: "bag", shade: roll && y > 1.41 ? n * 0.86 : n };
      },
    },
    {
      name: "straps",
      layer: "bag",
      field: strap,
      hidden: outer,
      regions: [region],
      parts: ["torso"],
      paint: (_x, y, z) => {
        const buckled = z > 0.06 && Math.abs(y - 1.25) < 0.012;
        return { zone: buckled ? "metal" : "bagTrim", shade: 0.95 + 0.05 * Math.sin(y * 300) };
      },
    },
  ];
}

export interface Outfit {
  readonly garments: readonly Garment[];
  /** Negative where a garment or hair covers a point: skin there is never seen. */
  readonly covers: Field;
}

/** Everything the avatar wears, for its body `b` and appearance `look`. */
export function outfit(b: Body, look: Appearance): Outfit {
  const feet = shoes(b, look);
  const legs = bottoms(b, look, feet.field);
  const top = { tee, hoodie, varsity, sweater }[look.top](b, legs.field);
  const hairPiece = hair(b, look);
  const headwear = hat(b, look);
  const shownHair: Garment =
    headwear === undefined
      ? hairPiece
      : {
          ...hairPiece,
          field: (x, y, z) => smax(hairPiece.field(x, y, z), -headwear.hides(x, y, z), 0.002),
        };
  const cords = look.top === "hoodie" ? [drawstrings(top.field)] : [];
  const worn: Garment[] = [feet, legs, top, ...cords, ...bag(look, top.field), shownHair];
  if (headwear !== undefined) worn.push(headwear.garment);
  const covering = [
    feet,
    legs,
    top,
    shownHair,
    ...(headwear === undefined ? [] : [headwear.garment]),
  ];
  return {
    garments: worn,
    covers: (x, y, z) => {
      // Long hair lies over the ears: worn outside it, they would poke through.
      let d = look.hair === "bob" ? Math.min(ear(x, y, z), ear(-x, y, z)) : 1;
      for (const g of covering) d = Math.min(d, g.field(x, y, z));
      return d;
    },
  };
}
