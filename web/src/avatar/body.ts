import { lines } from "../../../contracts/avatar/head.json";
import type { Appearance } from "./appearance";
import {
  axes,
  blend,
  bounded,
  box,
  ellipsoid,
  type Field,
  loft,
  roundCone,
  smax,
  smin,
  sphere,
  type V3,
} from "./sdf";

/**
 * The avatar's rest pose and body, at a reference height of 1.75 m (scaled to agent.json's height when built). The
 * character faces +Z with its left side towards +X, stands on y = 0 between its feet and holds its arms 45° down
 * (an A-pose: arms clear of the torso, so the sculpt does not fuse them and skinning has room at the shoulders).
 */
export const REFERENCE_HEIGHT_M = 1.75;

export type Side = "L" | "R";
export const SIDES: readonly Side[] = ["L", "R"];
export const sign = (side: Side): number => (side === "L" ? 1 : -1);

export type BoneName =
  | "root"
  | "hips"
  | "spine"
  | "chest"
  | "neck"
  | "head"
  | "pack"
  | "tail0"
  | "tail1"
  | "tail2"
  | `${"clav" | "arm" | "fore" | "hand" | "fingers" | "thumb" | "thigh" | "shin" | "foot" | "toes" | "eye" | "lid"}${Side}`;

export interface Joint {
  readonly name: BoneName;
  readonly parent?: BoneName;
  /** Rest position in the character's frame. */
  readonly at: V3;
}

export const add = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const mirror = (p: V3, side: Side): V3 => [p[0] * sign(side), p[1], p[2]];
export const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** The numbers a body is sculpted from. */
export interface Proportions {
  readonly fem: boolean;
  /** Limb and torso girth: 1 for average. */
  readonly girth: number;
  readonly shoulder: number;
  readonly hip: number;
  readonly waist: number;
  readonly chest: number;
  readonly face: Appearance["face"];
}

export function proportions(look: Pick<Appearance, "frame" | "build" | "face">): Proportions {
  const fem = look.frame === "fem";
  const girth = { slim: 0.76, average: 1, sturdy: 1.32 }[look.build];
  const wide = { slim: -0.018, average: 0, sturdy: 0.026 }[look.build];
  return {
    fem,
    girth,
    shoulder: { masc: 0.206, even: 0.16, fem: 0.142 }[look.frame] + wide,
    hip: { masc: 0.132, even: 0.14, fem: 0.17 }[look.frame] * girth ** 0.7,
    waist: { masc: 0.146, even: 0.128, fem: 0.1 }[look.frame] * girth,
    chest: { masc: 0.184, even: 0.143, fem: 0.137 }[look.frame] * girth ** 0.8,
    face: look.face,
  };
}

/** The A-pose arm's direction, from shoulder to hand. */
export const armDirection = (side: Side): V3 => [sign(side) * Math.SQRT1_2, -Math.SQRT1_2, 0];
/** The palm's outward normal in the A-pose: down and in. */
export const palmNormal = (side: Side): V3 => [-sign(side) * Math.SQRT1_2, -Math.SQRT1_2, 0];

export const UPPER_ARM = 0.29;
export const FOREARM = 0.255;
/** The ball of the foot ahead of the ankle. */
export const BALL_AHEAD = 0.128;

/** The eye's centre and radius: the eyeball meshes and the lids are built around it. */
export const EYE_RADIUS = 0.0152;
export const eyeCentre = (side: Side): V3 => mirror([0.0315, 1.622, 0.0645], side);

export function joints(p: Proportions): Joint[] {
  const list: Joint[] = [
    { name: "root", at: [0, 0, 0] },
    { name: "hips", parent: "root", at: [0, 0.955, -0.005] },
    { name: "spine", parent: "hips", at: [0, 1.07, -0.008] },
    { name: "chest", parent: "spine", at: [0, 1.23, -0.012] },
    { name: "neck", parent: "chest", at: [0, 1.44, -0.018] },
    { name: "head", parent: "neck", at: [0, 1.555, -0.008] },
    { name: "pack", parent: "chest", at: [0, 1.25, -0.16] },
    { name: "tail0", parent: "head", at: [0, 1.722, -0.084] },
    { name: "tail1", parent: "tail0", at: [0, 1.7, -0.138] },
    { name: "tail2", parent: "tail1", at: [0, 1.615, -0.162] },
  ];
  for (const side of SIDES) {
    const d = armDirection(side);
    const shoulder: V3 = [sign(side) * p.shoulder, 1.405, -0.02];
    const elbow = add(shoulder, d, UPPER_ARM);
    const wrist = add(elbow, d, FOREARM);
    const n = palmNormal(side);
    list.push(
      { name: `clav${side}`, parent: "chest", at: mirror([0.03, 1.405, 0.01], side) },
      { name: `arm${side}`, parent: `clav${side}`, at: shoulder },
      { name: `fore${side}`, parent: `arm${side}`, at: elbow },
      { name: `hand${side}`, parent: `fore${side}`, at: wrist },
      { name: `fingers${side}`, parent: `hand${side}`, at: add(add(wrist, d, 0.088), n, -0.002) },
      {
        name: `thumb${side}`,
        parent: `hand${side}`,
        at: add(add(add(wrist, d, 0.022), [0, 0, 1], 0.02), n, 0.006),
      },
      { name: `thigh${side}`, parent: "hips", at: mirror([0.09, 0.935, 0], side) },
      { name: `shin${side}`, parent: `thigh${side}`, at: mirror([0.097, 0.51, 0.008], side) },
      { name: `foot${side}`, parent: `shin${side}`, at: mirror([0.102, 0.108, -0.028], side) },
      {
        name: `toes${side}`,
        parent: `foot${side}`,
        at: mirror([0.106, 0.03, BALL_AHEAD - 0.028], side),
      },
      { name: `eye${side}`, parent: "head", at: eyeCentre(side) },
      { name: `lid${side}`, parent: "head", at: eyeCentre(side) },
    );
  }
  return list;
}

/** The parts skin weights are spread over: each draws its weights from its own chain of bones. */
export type Part =
  "torso" | "head" | `${"lid" | "arm" | "hand" | "fingers" | "thumb" | "leg" | "foot"}${Side}`;

/** The parts in a fixed order. */
const PARTS: readonly Part[] = [
  "torso",
  "head",
  "lidL",
  "lidR",
  "armL",
  "armR",
  "handL",
  "handR",
  "fingersL",
  "fingersR",
  "thumbL",
  "thumbR",
  "legL",
  "legR",
  "footL",
  "footR",
];

/** How far each part's surface may lie from its chain of bones, metres. */
const MARGIN: Record<Part, number> = {
  torso: 0.22,
  head: 0.14,
  lidL: 0.03,
  lidR: 0.03,
  armL: 0.08,
  armR: 0.08,
  handL: 0.06,
  handR: 0.06,
  fingersL: 0.04,
  fingersR: 0.04,
  thumbL: 0.04,
  thumbR: 0.04,
  legL: 0.13,
  legR: 0.13,
  footL: 0.08,
  footR: 0.08,
};

/** Wider than every blend radius the body and its clothes use, so a part held off by its box never blends. */
const PAD = 0.08;

/** The box around `segments`, grown by `margin`. */
function reach(segments: readonly Segment[], margin: number): [V3, V3] {
  const lo = [1, 1, 1].map(() => Number.POSITIVE_INFINITY);
  const hi = [1, 1, 1].map(() => Number.NEGATIVE_INFINITY);
  for (const s of segments)
    for (const q of [s.from, s.to])
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i] ?? 0, (q[i] ?? 0) - margin);
        hi[i] = Math.max(hi[i] ?? 0, (q[i] ?? 0) + margin);
      }
  return [
    [lo[0] ?? 0, lo[1] ?? 0, lo[2] ?? 0],
    [hi[0] ?? 0, hi[1] ?? 0, hi[2] ?? 0],
  ];
}

/** A bone segment from its joint towards `to` (its child, or a tip). */
export interface Segment {
  readonly bone: BoneName;
  readonly from: V3;
  readonly to: V3;
}

export interface Body {
  readonly proportions: Proportions;
  readonly joints: readonly Joint[];
  readonly at: (bone: BoneName) => V3;
  /** The whole body. */
  readonly field: Field;
  /** Each part's own field, before the parts are blended: skin weights and garments start from these. */
  readonly parts: Readonly<Record<Part, Field>>;
  /** The bones each part's skin follows. */
  readonly chains: Readonly<Record<Part, readonly Segment[]>>;
}

export function body(p: Proportions, exact = false): Body {
  const list = joints(p);
  const table = new Map(list.map((j) => [j.name, j.at]));
  const at = (bone: BoneName): V3 => {
    const v = table.get(bone);
    if (v === undefined) throw new Error(`no joint ${bone}`);
    return v;
  };
  const g = p.girth;
  const rg = Math.sqrt(g);
  const torso = blend(
    [
      ellipsoid([0, 0.955, -0.012], [p.hip, 0.105, 0.096 * rg]),
      ellipsoid([0, 1.095, -0.004], [p.waist, 0.12, 0.084 * g]),
      ellipsoid([0, 1.265, -0.006], [p.chest, 0.15, 0.104 * rg]),
      ellipsoid([0, 1.37, -0.018], [p.shoulder - 0.02, 0.07, 0.082]),
      ...SIDES.flatMap((s) => [
        p.fem
          ? ellipsoid(mirror([0.058, 1.272, 0.06], s), [0.054, 0.05, 0.048 * rg])
          : ellipsoid(mirror([0.06, 1.302, 0.056], s), [0.062, 0.046, 0.04]),
        roundCone([0, 1.45, -0.03], mirror([p.shoulder - 0.012, 1.415, -0.022], s), 0.044, 0.042),
        ellipsoid(
          mirror([p.shoulder + 0.004, 1.388, -0.014], s),
          [0.056 * rg, 0.058, 0.052 * rg],
          axes(0, 0, sign(s) * -0.5),
        ),
      ]),
    ],
    0.05,
  );
  const slender = p.fem ? 0.87 : 1;
  const neck = roundCone(
    [0, 1.42, -0.014],
    [0, 1.6, -0.014],
    0.057 * rg * slender,
    0.052 * slender,
  );
  const adam = p.fem ? undefined : sphere([0, 1.508, 0.034], 0.011);

  const arm = (side: Side): Field => {
    const d = armDirection(side);
    const shoulder = at(`arm${side}`);
    const elbow = at(`fore${side}`);
    const wrist = at(`hand${side}`);
    const r = axes(0, 0, (sign(side) * -Math.PI) / 4);
    const k = (p.fem ? 0.9 : 1) * g;
    return blend(
      [
        roundCone(shoulder, elbow, 0.047 * k, 0.036 * k),
        ellipsoid(add(add(shoulder, d, 0.13), [0, 0, 0.012]), [0.085, 0.034 * k, 0.034 * k], r),
        roundCone(elbow, add(wrist, d, -0.01), 0.037 * k, 0.025 * k),
        ellipsoid(add(add(elbow, d, 0.075), [0, 0, 0.004]), [0.085, 0.034 * k, 0.036 * k], r),
      ],
      0.03,
    );
  };

  const handParts = (side: Side) => {
    const d = armDirection(side);
    const n = palmNormal(side);
    const thumbSide: V3 = [0, 0, 1];
    const wrist = at(`hand${side}`);
    const m = axes(0, 0, (sign(side) * -Math.PI) / 4);
    const s = p.fem ? 0.93 : 1;
    const palm = blend(
      [
        roundCone(add(wrist, d, -0.02), add(wrist, d, 0.02), 0.026 * s, 0.024 * s),
        box(add(add(wrist, d, 0.05), n, 0.001), [0.04, 0.0135 * s, 0.04 * s], 0.012, m),
      ],
      0.02,
    );
    const curl = (base: V3, length: number, bend: number, r: number): Field => {
      // Each finger bends towards the palm at each of its two joints.
      const dir1 = norm(add(d, n, Math.tan(bend * 0.5)));
      const mid = add(base, dir1, length * 0.55);
      const dir2 = norm(add(d, n, Math.tan(bend * 1.6)));
      const tip = add(mid, dir2, length * 0.45);
      return blend(
        [roundCone(base, mid, r, r * 0.9), roundCone(mid, tip, r * 0.9, r * 0.78)],
        0.004,
      );
    };
    const knuckles = add(add(wrist, d, 0.086), n, -0.003);
    const fingers = blend(
      (
        [
          [0.0285, 0.071],
          [0.0095, 0.08],
          [-0.0095, 0.075],
          [-0.0275, 0.06],
        ] as const
      ).map(([z, l]) => curl(add(knuckles, thumbSide, z * s), l * s, 0.35, 0.0083 * s)),
      0.002,
    );
    const thumbBase = at(`thumb${side}`);
    const thumbDir = norm(add(add(d, thumbSide, 0.85), n, 0.45));
    const thumbMid = add(thumbBase, thumbDir, 0.032 * s);
    const thumbTip = add(thumbMid, norm(add(thumbDir, d, 0.4)), 0.028 * s);
    const thumb = blend(
      [
        roundCone(add(thumbBase, thumbDir, -0.012), thumbMid, 0.0125 * s, 0.0098 * s),
        roundCone(thumbMid, thumbTip, 0.0098 * s, 0.0082 * s),
      ],
      0.004,
    );
    return { palm, fingers, thumb };
  };

  const leg = (side: Side): Field => {
    const hip = at(`thigh${side}`);
    const knee = at(`shin${side}`);
    const ankle = at(`foot${side}`);
    return blend(
      [
        roundCone(add(hip, [0, 0.03, -0.005]), knee, 0.084 * g, 0.047 * g),
        ellipsoid(mirror([0.098, 0.74, 0.03], side), [0.062 * g, 0.15, 0.056 * g]),
        ellipsoid(mirror([0.06, 0.8, 0.0], side), [0.048 * g, 0.12, 0.06 * g]),
        ellipsoid(mirror([0.075, 0.91, -0.056], side), [0.076 * rg, 0.085, 0.062 * g]),
        roundCone(knee, ankle, 0.046 * g, 0.031 * g),
        ellipsoid(add(knee, [0, -0.12, -0.028]), [0.047 * g, 0.1, 0.048 * g]),
      ],
      0.035,
    );
  };
  const foot = (side: Side): Field => {
    const ankle = at(`foot${side}`);
    const ball = at(`toes${side}`);
    return blend(
      [
        sphere(add(ankle, [0, -0.02, 0]), 0.034),
        sphere(add(ankle, [0, -0.07, -0.032]), 0.032),
        roundCone(add(ankle, [0, -0.07, -0.025]), ball, 0.032, 0.029),
        roundCone(
          add(ball, [sign(side) * -0.008, 0, 0]),
          add(ball, [0, -0.006, 0.064]),
          0.03,
          0.02,
        ),
      ],
      0.02,
    );
  };

  const face = faceField(p);
  const neckField = adam === undefined ? neck : blend([neck, adam], 0.01);
  const hands = { L: handParts("L"), R: handParts("R") };
  const raw: Record<Part, Field> = {
    torso: (x, y, z) => smin(torso(x, y, z), neckField(x, y, z), 0.04),
    head: face.field,
    lidL: face.lid("L"),
    lidR: face.lid("R"),
    armL: arm("L"),
    armR: arm("R"),
    handL: hands.L.palm,
    handR: hands.R.palm,
    fingersL: hands.L.fingers,
    fingersR: hands.R.fingers,
    thumbL: hands.L.thumb,
    thumbR: hands.R.thumb,
    legL: leg("L"),
    legR: leg("R"),
    footL: foot("L"),
    footR: foot("R"),
  };
  const seg = (bone: BoneName, to: BoneName | V3): Segment => ({
    bone,
    from: at(bone),
    to: typeof to === "string" ? at(to) : to,
  });
  const chain = (side: Side) => {
    const d = armDirection(side);
    const hand = at(`hand${side}`);
    return {
      arm: [
        seg(`clav${side}`, `arm${side}`),
        seg(`arm${side}`, `fore${side}`),
        seg(`fore${side}`, `hand${side}`),
        seg(`hand${side}`, add(hand, d, 0.07)),
      ],
      hand: [seg(`fore${side}`, `hand${side}`), seg(`hand${side}`, add(hand, d, 0.075))],
      fingers: [
        seg(`hand${side}`, add(hand, d, 0.07)),
        seg(`fingers${side}`, add(at(`fingers${side}`), d, 0.07)),
      ],
      thumb: [
        seg(`hand${side}`, add(hand, d, 0.05)),
        seg(`thumb${side}`, add(at(`thumb${side}`), d, 0.05)),
      ],
      leg: [
        seg("hips", "spine"),
        seg(`thigh${side}`, `shin${side}`),
        seg(`shin${side}`, `foot${side}`),
        seg(`foot${side}`, `toes${side}`),
      ],
      foot: [
        seg(`shin${side}`, `foot${side}`),
        seg(`foot${side}`, `toes${side}`),
        seg(`toes${side}`, add(at(`toes${side}`), [0, 0, 0.08])),
      ],
      lid: [
        seg("head", [0, 1.75, -0.008]),
        seg(`lid${side}`, add(eyeCentre(side), [0, 0.01, 0.01])),
      ],
    };
  };
  const cL = chain("L");
  const cR = chain("R");
  const chains: Record<Part, Segment[]> = {
    torso: [
      seg("hips", "spine"),
      seg("spine", "chest"),
      seg("chest", "neck"),
      seg("clavL", "armL"),
      seg("clavR", "armR"),
      seg("neck", "head"),
    ],
    head: [seg("neck", "head"), seg("head", [0, 1.75, -0.008])],
    lidL: cL.lid,
    lidR: cR.lid,
    armL: cL.arm,
    armR: cR.arm,
    handL: cL.hand,
    handR: cR.hand,
    fingersL: cL.fingers,
    fingersR: cR.fingers,
    thumbL: cL.thumb,
    thumbR: cR.thumb,
    legL: cL.leg,
    legR: cR.leg,
    footL: cL.foot,
    footR: cR.foot,
  };
  // Each part is only evaluated near its bones; farther out a cheap distance to its box stands in, which is enough
  // to keep it out of every blend.
  const parts = Object.fromEntries(
    PARTS.map((k) => [k, exact ? raw[k] : bounded(raw[k], ...reach(chains[k], MARGIN[k]), PAD)]),
  ) as Record<Part, Field>;
  const headBox = reach(chains.head, MARGIN.head);
  const faceAll = exact ? face.field : bounded(face.field, ...headBox, PAD);
  const limb = (side: Side) => {
    const a = parts[`arm${side}`];
    const h = parts[`hand${side}`];
    const f = parts[`fingers${side}`];
    const t = parts[`thumb${side}`];
    return (x: number, y: number, z: number) =>
      smin(smin(smin(a(x, y, z), h(x, y, z), 0.02), f(x, y, z), 0.008), t(x, y, z), 0.012);
  };
  const limbs = [limb("L"), limb("R")];
  const legs = SIDES.map(
    (s) => (x: number, y: number, z: number) =>
      smin(parts[`leg${s}`](x, y, z), parts[`foot${s}`](x, y, z), 0.03),
  );
  const field: Field = (x, y, z) => {
    let d = smin(parts.torso(x, y, z), faceAll(x, y, z), 0.02);
    for (const l of limbs) d = smin(d, l(x, y, z), 0.02);
    for (const l of legs) d = smin(d, l(x, y, z), 0.03);
    return d;
  };

  return {
    proportions: p,
    joints: list,
    at,
    field,
    parts,
    chains,
  };
}

/**
 * The face's drawn lines, in metres on the plane seen from the front. The lips' and lids' are read off the head's own
 * edge loops, so colour and shape always meet. `u` runs outwards from an eye's centre, `x` from the middle.
 */
export interface FaceLines {
  readonly eye: {
    readonly from: number;
    readonly to: number;
    /** The upper and lower lids' edges, as heights over the eye's centre. */
    readonly upper: (u: number) => number;
    readonly lower: (u: number) => number;
  };
  readonly brow: {
    readonly from: number;
    readonly to: number;
    /** Its middle's height over the eye's centre, and half its thickness. */
    readonly at: (u: number) => number;
    readonly thick: (u: number) => number;
  };
  readonly mouth: {
    readonly half: number;
    /** Heights: where the lips meet, and the outer edges of the upper and lower lip. */
    readonly line: (x: number) => number;
    readonly upper: (x: number) => number;
    readonly lower: (x: number) => number;
  };
}

/** Which of the baked heads a body wears. */
export const headKey = (p: Pick<Proportions, "fem" | "face">): keyof typeof lines =>
  `${p.fem ? "fem" : "masc"}.${p.face}`;

/** Straight lines through heights evenly spaced from `from` to `to`, level beyond them. */
function polyline(heights: readonly number[], from: number, to: number): (u: number) => number {
  return (u) => {
    const at = Math.min(1, Math.max(0, (u - from) / (to - from))) * (heights.length - 1);
    const i = Math.min(heights.length - 2, Math.floor(at));
    const a = heights[i] ?? 0;
    return a + ((heights[i + 1] ?? a) - a) * (at - i);
  };
}

export function faceLines(p: Pick<Proportions, "fem" | "face">): FaceLines {
  const fem = p.fem ? 1 : 0;
  const t = lines[headKey(p)];
  const across = (heights: readonly number[]) => {
    const f = polyline(heights, 0, t.mouth);
    return (x: number) => f(Math.abs(x));
  };
  const brow = { from: -0.0165, to: 0.0255 };
  const along = (u: number) => (u - brow.from) / (brow.to - brow.from);
  return {
    eye: {
      from: t.from,
      to: t.to,
      upper: polyline(t.upper, t.from, t.to),
      lower: polyline(t.lower, t.from, t.to),
    },
    brow: {
      ...brow,
      at: (u) => {
        const s = along(u);
        const rise = Math.sin(Math.min(1, s / 0.66) * Math.PI * 0.5) * (0.0032 + fem * 0.0014);
        return 0.0195 + fem * 0.001 + rise - Math.max(0, s - 0.66) ** 1.5 * 0.022;
      },
      thick: (u) => {
        const s = along(u);
        return (
          (0.0048 - fem * 0.0011) * (1 - 0.72 * Math.max(0, s - 0.25)) * Math.min(1, 0.4 + s * 4)
        );
      },
    },
    mouth: {
      half: t.mouth,
      line: across(t.line),
      upper: across(t.lipUp),
      lower: across(t.lipLow),
    },
  };
}

export const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function faceField(p: Proportions) {
  const shape = {
    soft: { jaw: 0.0555, chin: 0.0385, cheek: 0.075, brow: -0.0015, wide: 0.0625, long: -0.004 },
    defined: { jaw: 0.0655, chin: 0.053, cheek: 0.0735, brow: 0.003, wide: 0.066, long: -0.011 },
    round: { jaw: 0.0715, chin: 0.0485, cheek: 0.084, brow: -0.0015, wide: 0.0785, long: 0.01 },
  }[p.face];
  const fem = p.fem ? 1 : 0;
  const jaw = shape.jaw - fem * 0.0035;
  const chin = shape.chin - fem * 0.005;
  const wide = shape.wide - fem * 0.0015;
  // Front and side silhouettes: [y, half-width, front z, back z, z of the widest point].
  const columns = loft(
    [
      [1.47, chin - 0.006, 0.066, -0.03, 0.022, 1.8],
      [1.515, chin, 0.078, -0.024, 0.02, 1.85],
      [1.535, chin * 0.3 + jaw * 0.7 + 0.0015, 0.0828, -0.02, 0.008, 1.95],
      [1.556, jaw + 0.002, 0.0872, -0.022, -0.004, 2.05],
      [1.578, (jaw + wide) / 2 + 0.001, 0.0885, -0.04, -0.006, 2.1],
      [1.6, wide - 0.003, 0.087, -0.068, -0.002, 2.15],
      [1.622, wide + 0.0015, 0.0862, -0.088, -0.006, 2.2],
      [1.65, wide + 0.004, 0.0895, -0.1, -0.012, 2.2],
      [1.69, wide + 0.005, 0.0865, -0.104, -0.016, 2.2],
      [1.722, wide - 0.002, 0.07, -0.095, -0.02, 2.2],
      [1.745, 0.046, 0.044, -0.07, -0.02, 2.2],
      [1.758, 0.006, 0.006, -0.026, -0.012, 2.2],
    ],
    2.1,
  );
  // The underside of the jaw: a plane rising from the chin back to the base of the skull.
  const JAW_RISE = 0.42;
  const chinY = 1.513 + shape.long + fem * 0.004;
  const underside: Field = (_x, y, z) =>
    (chinY + Math.max(0, 0.07 - z) * JAW_RISE - y) / Math.sqrt(1 + JAW_RISE * JAW_RISE);
  const base: Field = (x, y, z) => smax(columns(x, y, z), underside(x, y, z), 0.016);
  const flesh = SIDES.flatMap((s) => [
    ellipsoid(mirror([0.034, 1.592, shape.cheek - 0.0275], s), [0.026, 0.026, 0.0215]),
    ellipsoid(mirror([0.03, 1.6455, 0.0655], s), [
      0.027,
      0.0125,
      0.0145 + shape.brow - fem * 0.001,
    ]),
  ]);
  const chinBall = ellipsoid([0, chinY + 0.0165, 0.0575], [0.024, 0.0145, 0.0175]);
  const skull: Field = (x, y, z) => {
    let d = base(x, y, z);
    for (const f of flesh) d = smin(d, f(x, y, z), 0.026);
    return smin(d, chinBall(x, y, z), 0.018);
  };
  const sockets = SIDES.map((s) =>
    ellipsoid(add(eyeCentre(s), [sign(s) * 0.001, 0.0025, 0.0135]), [0.0185, 0.013, 0.0108]),
  );
  const field: Field = (x, y, z) => {
    let d = skull(x, y, z);
    for (const s of sockets) d = smax(d, -s(x, y, z), 0.011);
    return d;
  };
  const lid = (side: Side): Field => sphere(eyeCentre(side), EYE_RADIUS + 0.0023);
  return { field, lid };
}

/** The height above which the scalp is covered, by direction around the head: hairline, temples, sideburns, nape. */
export function hairline(x: number, z: number, fem: number): number {
  const a = Math.abs(Math.atan2(x, z + 0.01));
  const keys: readonly (readonly [number, number])[] = [
    [0, 1.694],
    [0.5, 1.694 - fem * 0.002],
    [0.75, 1.68],
    [0.95, 1.655],
    [1.06, 1.618 + fem * 0.01],
    [1.42, 1.608 + fem * 0.01],
    [1.55, 1.628],
    [1.85, 1.632],
    [2.15, 1.6],
    [2.6, 1.566],
    [Math.PI, 1.56],
  ];
  for (let i = 1; i < keys.length; i++) {
    const [a1, y1] = keys[i] ?? [Math.PI, 1.56];
    const [a0, y0] = keys[i - 1] ?? [0, 1.694];
    if (a <= a1) return y0 + (y1 - y0) * smoothstep(a0, a1, a);
  }
  return 1.56;
}
