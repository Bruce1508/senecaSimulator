import { BufferAttribute, BufferGeometry, Vector3 } from "three";
import { INSTANCE_FIELDS } from "./contracts";
import { atlasUv, type CellName } from "./plantatlas";

export const TREE_KINDS = [
  "maple",
  "sugar_maple",
  "honey_locust",
  "linden",
  "oak",
  "birch",
  "serviceberry",
  "spruce",
  "blue_spruce",
  "pine",
] as const;
export const SHRUB_KINDS = [
  "dogwood",
  "spirea",
  "juniper",
  "sumac",
  "feather_grass",
  "fountain_grass",
  "coneflower",
  "groundcover",
  "cattail",
] as const;
export type TreeKind = (typeof TREE_KINDS)[number];
export type ShrubKind = (typeof SHRUB_KINDS)[number];

/** An `instances` asset: records of `fields.length` float32 values, `kind` being an index into `kinds`. */
export interface Instances {
  readonly data: Float32Array;
  readonly fields?: readonly string[];
  readonly kinds?: readonly string[];
}

export interface Plant<K extends string> {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly height: number;
  readonly radius: number;
  readonly kind: K;
}

/** A tree narrower than this share of its height is a spruce where the bake names no kinds. */
const CONIFER = 0.25;
/** A bed plant no wider than this share of its height is a grass where the bake names no kinds. */
const GRASS = 0.46;
export const treeByShape = (height: number, radius: number): TreeKind =>
  radius < CONIFER * height ? "spruce" : "linden";
export const shrubByShape = (height: number, radius: number): ShrubKind =>
  radius <= GRASS * height ? "feather_grass" : "spirea";

/** The plants of an asset. A kind the runtime has no model for, or an index past `kinds`, is an error. */
export function readPlants<K extends string>(
  { data, fields = INSTANCE_FIELDS, kinds = [] }: Instances,
  known: readonly K[],
  byShape: (height: number, radius: number) => K,
): Plant<K>[] {
  const models = kinds.map((name) => {
    const kind = known.find((k) => k === name);
    if (kind === undefined) throw new Error(`no plant model for the kind "${name}"`);
    return kind;
  });
  const at = fields.indexOf("kind");
  const plants: Plant<K>[] = [];
  for (let i = 0; i + fields.length <= data.length; i += fields.length) {
    const [x = 0, y = 0, z = 0, height = 0, radius = 0] = data.subarray(i, i + 5);
    const index = data[i + at];
    const kind = at < 0 || index === undefined ? byShape(height, radius) : models[index];
    if (kind === undefined) throw new Error(`plant ${i / fields.length} has no kind ${index}`);
    plants.push({ x, y, z, height, radius, kind });
  }
  return plants;
}

/** A deterministic generator of numbers in [0, 1) (mulberry32). */
export function random(seed: number): () => number {
  let a = Math.imul(seed, 0x9e3779b1) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Random = () => number;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const UP = new Vector3(0, 1, 0);
const clamp = (v: number, low = 0, high = 1) => Math.min(Math.max(v, low), high);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const v3 = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const polar = (angle: number, radius: number, y: number) =>
  v3(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
/** A direction spread evenly over the sphere. */
const scatter = (rnd: Random) => {
  const y = 2 * rnd() - 1;
  return polar(rnd() * 2 * Math.PI, Math.sqrt(1 - y * y), y);
};

/** How a point of a leaf card is lit: its normal, and how much sky it sees (0-1). */
type Light = (p: Vector3) => { readonly normal: Vector3; readonly open: number };

/** Two levels of detail of one plant. */
export interface Model {
  readonly near: BufferGeometry;
  readonly mid: BufferGeometry;
}

/** The vertex value that marks a card as never green: the shader's green share of a plant stays under it. */
const EVERGREEN = 1;

/**
 * Collects a plant's tubes and cards. Besides position, normal and uv, each vertex has `plant`: how open it is to the
 * sky, the green share of the plant under which this leaf has turned, how much it flutters (0 for wood), and in one value its
 * level of detail and `grain`: the share of a dissolve at which this card or tube as a whole gives way to the other level.
 */
class Mesher {
  readonly #position: number[] = [];
  readonly #normal: number[] = [];
  readonly #uv: number[] = [];
  readonly #plant: number[] = [];
  readonly #index: number[] = [];
  readonly #grain: number[] = [];
  readonly #own = random(97);
  grain = 0.5;

  vertex(p: Vector3, n: Vector3, uv: [number, number], open: number, turn: number, flutter = 0) {
    this.#position.push(p.x, p.y, p.z);
    this.#normal.push(n.x, n.y, n.z);
    this.#uv.push(uv[0], uv[1]);
    this.#plant.push(open, turn, flutter);
    this.#grain.push(this.grain);
    return this.#position.length / 3 - 1;
  }

  face(...corners: [number, number, number]) {
    this.#index.push(...corners);
  }

  /** A tapering tube along `path`; bark runs up it, one picture for every ring, mirrored at each to join. */
  tube(
    path: readonly Vector3[],
    radii: readonly number[],
    sides: number,
    bark: CellName,
    open = 1,
  ) {
    let across = v3();
    let below = 0;
    path.forEach((p, i) => {
      const along = (path[i + 1] ?? p)
        .clone()
        .sub(path[i - 1] ?? p)
        .normalize();
      if (i === 0) across = v3(Math.abs(along.y) < 0.9 ? 0 : 1, Math.abs(along.y) < 0.9 ? 1 : 0, 0);
      across.addScaledVector(along, -across.dot(along)).normalize();
      const other = along.clone().cross(across);
      let first = 0;
      for (let k = 0; k <= sides; k++) {
        const angle = (k / sides) * 2 * Math.PI;
        const n = across
          .clone()
          .multiplyScalar(Math.cos(angle))
          .addScaledVector(other, Math.sin(angle));
        const at = this.vertex(
          p.clone().addScaledVector(n, radii[i] ?? 0),
          n,
          atlasUv(bark, k / sides, i % 2),
          open,
          EVERGREEN,
        );
        if (k === 0) first = at;
        if (i > 0 && k > 0) {
          const [a, b] = [below + k - 1, below + k];
          this.face(a, b, at);
          this.face(a, at, at - 1);
        }
      }
      below = first;
    });
  }

  /**
   * A leaf card: `cell` from `root` along `axis` for `length`, `width` across `side`, bending down by `sag` of its
   * length at the tip, in `segments` strips. `fold` lowers both edges by this share of the width (a tent).
   */
  card(
    cell: CellName,
    root: Vector3,
    axis: Vector3,
    side: Vector3,
    length: number,
    width: number,
    light: Light,
    { turn = EVERGREEN, flutter = 1, sag = 0, segments = 1, fold = 0 } = {},
  ) {
    this.grain = this.#own();
    const columns = fold === 0 ? [0, 1] : [0, 0.5, 1];
    const face = side.clone().cross(axis).normalize();
    if (face.y < 0) face.negate();
    let below = 0;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      let first = 0;
      columns.forEach((s, k) => {
        const p = root
          .clone()
          .addScaledVector(axis, t * length)
          .addScaledVector(UP, -sag * length * t * t)
          .addScaledVector(side, (s - 0.5) * width)
          .addScaledVector(face, -fold * width * Math.abs(2 * s - 1));
        const { normal, open } = light(p);
        const at = this.vertex(
          p,
          normal,
          atlasUv(cell, s, t),
          open,
          turn,
          flutter * (0.35 + 0.65 * t),
        );
        if (k === 0) first = at;
        if (i > 0 && k > 0) {
          const [a, b] = [below + k - 1, below + k];
          this.face(a, b, at);
          this.face(a, at, at - 1);
        }
      });
      below = first;
    }
  }

  /** The plant's height, and its reach from its axis but for a few stray leaf tips that `geometry` pulls in. */
  extent(): readonly [reach: number, top: number] {
    const reach: number[] = [];
    let top = 0;
    for (let i = 0; i < this.#position.length; i += 3) {
      reach.push(Math.hypot(this.#position[i] ?? 0, this.#position[i + 2] ?? 0));
      top = Math.max(top, this.#position[i + 1] ?? 0);
    }
    reach.sort((a, b) => a - b);
    return [reach[Math.floor(0.985 * (reach.length - 1))] ?? 1, top];
  }

  /** The plant scaled so that `extent` is 1 × 1 and nothing is outside it: an instance scaled by (radius, height, radius) stays in its record. */
  geometry(lod: 0 | 1, [reach, top]: readonly [number, number]): BufferGeometry {
    const count = this.#position.length / 3;
    const [across, up] = [1 / reach, 1 / top];
    const position = new Float32Array(count * 3);
    const normal = new Int8Array(count * 4);
    const uv = new Uint16Array(count * 2);
    const plant = new Uint8Array(count * 4);
    const n = v3();
    for (let i = 0; i < count; i++) {
      const [x = 0, y = 0, z = 0] = this.#position.slice(3 * i, 3 * i + 3);
      const over = Math.max(Math.hypot(x, z) * across * 1.000001, 1);
      position.set([(x * across) / over, Math.min(y * up, 1), (z * across) / over], 3 * i);
      n.set(this.#normal[3 * i] ?? 0, this.#normal[3 * i + 1] ?? 0, this.#normal[3 * i + 2] ?? 0);
      n.set(n.x / across, n.y / up, n.z / across)
        .normalize()
        .multiplyScalar(127);
      normal.set([n.x, n.y, n.z], 4 * i);
      uv.set([(this.#uv[2 * i] ?? 0) * 65535, (this.#uv[2 * i + 1] ?? 0) * 65535], 2 * i);
      const [open = 0, turn = 0, flutter = 0] = this.#plant.slice(3 * i, 3 * i + 3);
      plant.set(
        [
          clamp(open) * 255,
          turn * 255,
          clamp(flutter) * 255,
          128 * lod + 126 * (this.#grain[i] ?? 0),
        ],
        4 * i,
      );
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(position, 3));
    g.setAttribute("normal", new BufferAttribute(normal, 4, true));
    g.setAttribute("uv", new BufferAttribute(uv, 2, true));
    g.setAttribute("plant", new BufferAttribute(plant, 4, true));
    g.setIndex(this.#index);
    return g;
  }
}

const model = (near: Mesher, mid: Mesher): Model => {
  const extent = near.extent();
  return { near: near.geometry(0, extent), mid: mid.geometry(1, extent) };
};

/** A point of a quadratic curve. */
const curve = (a: Vector3, b: Vector3, c: Vector3, t: number) =>
  a
    .clone()
    .multiplyScalar((1 - t) ** 2)
    .addScaledVector(b, 2 * t * (1 - t))
    .addScaledVector(c, t * t);

/** The growth habit of a tree whose leaves sit in clumps at the ends of its branches. Lengths in metres. */
interface Habit {
  /** The crown's radius for its height at the size modelled. */
  readonly spread: number;
  /** The share of the height below the leaves. */
  readonly clear: number;
  /** The crown's outline: radius (0-1) at the share `t` of the crown's height. */
  readonly outline: (t: number) => number;
  readonly stems: number;
  /** How far up the height the trunk stays one stem. */
  readonly leader: number;
  /** The trunk's radius at the ground, as a share of the height. */
  readonly trunk: number;
  readonly limbs: number;
  /** How steeply the limbs rise from the horizontal, at the bottom and the top of the crown, in radians. */
  readonly rise: readonly [number, number];
  readonly clumps: number;
  readonly clump: number;
  /** The clump's height for its width. */
  readonly flat: number;
  readonly cards: number;
  readonly card: number;
  readonly sag: number;
  readonly bark: CellName;
  readonly leaves: readonly [CellName, CellName];
  readonly far: CellName;
  readonly evergreen?: boolean;
}

const oval = (widest: number, blunt: number) => (t: number) => {
  const u = t < widest ? (widest - t) / widest : (t - widest) / (1 - widest);
  return Math.max((1 - u ** blunt) ** (1 / blunt), 0.05);
};

const HABITS: Record<Exclude<TreeKind, "spruce" | "blue_spruce">, Habit> = {
  maple: {
    spread: 0.34,
    clear: 0.2,
    outline: oval(0.4, 2.1),
    stems: 1,
    leader: 0.8,
    trunk: 0.017,
    limbs: 15,
    rise: [0.55, 1.05],
    clumps: 104,
    clump: 0.62,
    flat: 0.75,
    cards: 16,
    card: 0.78,
    sag: 0.12,
    bark: "bark_smooth",
    leaves: ["maple_a", "maple_b"],
    far: "maple_far",
  },
  sugar_maple: {
    spread: 0.42,
    clear: 0.2,
    outline: oval(0.42, 2.5),
    stems: 1,
    leader: 0.62,
    trunk: 0.021,
    limbs: 15,
    rise: [0.5, 1.1],
    clumps: 112,
    clump: 0.7,
    flat: 0.7,
    cards: 15,
    card: 0.84,
    sag: 0.14,
    bark: "bark_furrowed",
    leaves: ["sugar_maple_a", "sugar_maple_b"],
    far: "sugar_maple_far",
  },
  honey_locust: {
    spread: 0.44,
    clear: 0.27,
    outline: oval(0.55, 2.3),
    stems: 1,
    leader: 0.5,
    trunk: 0.016,
    limbs: 13,
    rise: [0.5, 0.95],
    clumps: 112,
    clump: 0.72,
    flat: 0.42,
    cards: 14,
    card: 0.85,
    sag: 0.22,
    bark: "bark_furrowed",
    leaves: ["honey_locust_a", "honey_locust_b"],
    far: "honey_locust_far",
  },
  linden: {
    spread: 0.31,
    clear: 0.17,
    outline: oval(0.33, 1.8),
    stems: 1,
    leader: 0.88,
    trunk: 0.018,
    limbs: 18,
    rise: [0.35, 1.0],
    clumps: 104,
    clump: 0.58,
    flat: 0.8,
    cards: 16,
    card: 0.72,
    sag: 0.16,
    bark: "bark_furrowed",
    leaves: ["linden_a", "linden_b"],
    far: "linden_far",
  },
  oak: {
    spread: 0.42,
    clear: 0.2,
    outline: oval(0.45, 2.3),
    stems: 1,
    leader: 0.7,
    trunk: 0.022,
    limbs: 14,
    rise: [0.2, 0.9],
    clumps: 108,
    clump: 0.66,
    flat: 0.68,
    cards: 15,
    card: 0.86,
    sag: 0.1,
    bark: "bark_furrowed",
    leaves: ["oak_a", "oak_b"],
    far: "oak_far",
  },
  birch: {
    spread: 0.3,
    clear: 0.22,
    outline: oval(0.4, 1.9),
    stems: 3,
    leader: 0.92,
    trunk: 0.0105,
    limbs: 18,
    rise: [0.7, 1.0],
    clumps: 112,
    clump: 0.5,
    flat: 0.9,
    cards: 14,
    card: 0.66,
    sag: 0.4,
    bark: "bark_birch",
    leaves: ["birch_a", "birch_b"],
    far: "birch_far",
  },
  serviceberry: {
    spread: 0.38,
    clear: 0.2,
    outline: oval(0.55, 2.1),
    stems: 5,
    leader: 0.85,
    trunk: 0.0075,
    limbs: 18,
    rise: [0.8, 1.15],
    clumps: 104,
    clump: 0.5,
    flat: 0.75,
    cards: 14,
    card: 0.58,
    sag: 0.1,
    bark: "bark_smooth",
    leaves: ["serviceberry_a", "serviceberry_b"],
    far: "serviceberry_far",
  },
  pine: {
    spread: 0.31,
    clear: 0.13,
    outline: oval(0.26, 1.5),
    stems: 1,
    leader: 0.97,
    trunk: 0.019,
    limbs: 26,
    rise: [0.05, 0.7],
    clumps: 150,
    clump: 0.52,
    flat: 0.6,
    cards: 9,
    card: 0.62,
    sag: -0.05,
    bark: "bark_pine",
    leaves: ["pine", "pine"],
    far: "pine",
    evergreen: true,
  },
};

/** Heights modelled, in metres: leaves keep their real size on a young tree and on a grown one. */
export const TREE_SIZES = [4.8, 6.2, 11] as const;

/** Lawn and street trees are limbed up as they grow, so people pass under them: the lowest leaves of a single trunk, in metres. */
const LIMBED_M = 2.3;
/** A young one keeps branches lower than that, down to this share of its height. */
const LIMBED_YOUNG = 0.34;

/** The most leaf cards of a mid model: with its stems it stays under 1,000 triangles. */
const MID_CARDS = 300;

/** A leafy tree: stems, limbs that reach into the crown's outline, clumps of leaf cards spread through the outer crown, a branch to each. */
function clumped(habit: Habit, height: number, seed: number): Model {
  const rnd = random(seed);
  const near = new Mesher();
  const mid = new Mesher();
  const radius = habit.spread * height;
  const young = clamp(height / 10, 0.45, 1);
  const pruned = habit.stems === 1 && habit.evergreen !== true;
  const bottom = pruned
    ? Math.max(habit.clear * height, Math.min(LIMBED_M, LIMBED_YOUNG * height))
    : habit.clear * height;
  const crown = height - bottom;
  const centre = v3(0, bottom + crown * 0.45, 0);
  const lumps = Array.from({ length: 3 }, () => rnd() * 2 * Math.PI);
  const outline = (t: number, angle: number) =>
    radius *
    habit.outline(t) *
    (1 +
      0.14 * Math.sin(2 * angle + (lumps[0] ?? 0)) +
      0.14 * Math.sin(3 * angle + 5 * t + (lumps[1] ?? 0)) +
      0.12 * Math.sin(5 * angle - 8 * t + (lumps[2] ?? 0)) +
      0.1 * Math.sin(9 * t + (lumps[2] ?? 0)));

  interface Branch {
    readonly path: Vector3[];
    readonly radius: number;
  }
  const stems: Branch[] = Array.from({ length: habit.stems }, (_, i) => {
    const lone = habit.stems === 1;
    const angle = (i / habit.stems) * 2 * Math.PI + rnd();
    const lean = lone ? 0.03 * radius : radius * (0.3 + 0.18 * rnd());
    const top = height * habit.leader * (lone || i === 0 ? 1 : 0.8 + 0.15 * rnd());
    const steps = lone ? 8 : 6;
    const [w1, w2] = [rnd() * 6, rnd() * 6];
    const path = Array.from({ length: steps + 1 }, (_, k) => {
      const t = k / steps;
      const p = polar(angle, (lone ? 0 : 0.09) + lean * t ** 0.8, t * top);
      const wobble = 0.011 * height * Math.min(t * 3, 1);
      return p.add(v3(Math.sin(4.2 * t + w1) * wobble, 0, Math.sin(5.1 * t + w2) * wobble));
    });
    return { path, radius: habit.trunk * height * (lone ? 1 : 0.8 + 0.3 * rnd()) };
  });
  const trunkRadius = (stem: Branch, t: number) => stem.radius * Math.max(1 - 0.85 * t, 0.12);
  near.grain = 0.5;
  mid.grain = 0.5;
  for (const stem of stems) {
    const flare = stem.path[0]?.clone() ?? v3();
    const rings = [
      flare.clone().setY(-0.012 * height),
      flare.clone().setY(0.035 * height),
      ...stem.path.slice(1),
    ];
    const radii = rings.map((_, k) =>
      k === 0
        ? stem.radius * 1.65
        : k === 1
          ? stem.radius * 1.12
          : trunkRadius(stem, (k - 1) / (rings.length - 2)),
    );
    near.tube(rings, radii, habit.stems === 1 ? 9 : 7, habit.bark);
    mid.tube(
      rings.filter((_, k) => k % 2 === 0),
      radii.filter((_, k) => k % 2 === 0),
      5,
      habit.bark,
    );
  }

  const onStem = (stem: Branch, y: number) => {
    const top = stem.path[stem.path.length - 1]?.y ?? 1;
    const t = clamp(y / top, 0, 1);
    const k = Math.min(Math.floor(t * (stem.path.length - 1)), stem.path.length - 2);
    const [a = v3(), b = v3()] = [stem.path[k], stem.path[k + 1]];
    return { p: a.clone().lerp(b, t * (stem.path.length - 1) - k), t };
  };
  const limbs: Branch[] = Array.from({ length: habit.limbs }, (_, i) => {
    const t = ((i + 0.2 + 0.6 * rnd()) / habit.limbs) ** 0.9 * 0.96;
    const angle = i * GOLDEN + (rnd() - 0.5) * 0.7;
    const stem = stems[i % stems.length] ?? (stems[0] as Branch);
    const tip = polar(angle, outline(t, angle) * (0.66 + 0.36 * rnd()), bottom + t * crown);
    const steep = mix(habit.rise[0], habit.rise[1], t) + (rnd() - 0.5) * 0.2;
    const lowest = bottom * (0.8 + 0.3 * rnd());
    const foot = onStem(stem, 0);
    const reach = Math.hypot(tip.x - foot.p.x, tip.z - foot.p.z);
    const start = onStem(
      stem,
      clamp(tip.y - reach * Math.tan(steep), lowest, height * habit.leader * 0.97),
    );
    const out = tip.clone().sub(start.p);
    const bend = start.p
      .clone()
      .addScaledVector(out, 0.5)
      .addScaledVector(UP, -0.1 * out.length() * (habit.evergreen ? 1 : Math.sin(steep)))
      .add(scatter(rnd).multiplyScalar(0.05 * out.length()));
    const path = [0, 0.25, 0.5, 0.75, 1].map((s) => curve(start.p, bend, tip, s));
    const thick = Math.min(trunkRadius(stem, start.t) * 0.62, 0.012 * out.length() + 0.012);
    return { path, radius: thick };
  });
  for (const [i, limb] of limbs.entries()) {
    near.grain = (i + 0.5) / limbs.length;
    mid.grain = near.grain;
    const taper = limb.path.map((_, k) => limb.radius * (1 - 0.2 * k));
    near.tube(limb.path, taper, 5, habit.bark, 0.7);
    mid.tube(
      limb.path.filter((_, k) => k % 2 === 0),
      taper.filter((_, k) => k % 2 === 0),
      3,
      habit.bark,
      0.7,
    );
  }

  /** How far out in the crown a point is: 0 at its middle, 1 on its outline. */
  const depth = (p: Vector3) =>
    Math.hypot(
      Math.hypot(p.x, p.z) / radius,
      (p.y - centre.y) / (p.y > centre.y ? height - centre.y : centre.y - bottom),
    );
  const clumps = Math.round(habit.clumps * mix(0.42, 0.95, young));
  const clumpSize = habit.clump * mix(0.72, 1.15, clamp((height - 4) / 8));
  const forks = limbs.flatMap((limb) =>
    [1, 2, 3, 4].map((k) => ({ p: limb.path[k] ?? v3(), r: limb.radius * (1 - 0.2 * k) })),
  );
  for (const stem of stems) {
    const last = stem.path.length - 1;
    for (const k of [last - 1, last])
      forks.push({ p: stem.path[k] ?? v3(), r: trunkRadius(stem, k / last) });
  }
  for (let i = 0; i < clumps; i++) {
    const size = clumpSize * (0.6 + 0.65 * rnd());
    // Leaves sit along the outer half of the limbs, so the crown breaks up into boughs with gaps between them.
    const boughs = [...limbs, ...stems.map(({ path }) => ({ path: path.slice(-5) }))];
    const { path } = boughs[i % boughs.length] ?? { path: [] };
    const s = (0.42 + 0.62 * Math.sqrt(rnd())) * (path.length - 1);
    const k = Math.min(Math.floor(s), path.length - 2);
    const p = (path[k] ?? v3()).clone().lerp(path[k + 1] ?? v3(), s - k);
    p.addScaledVector(scatter(rnd).setY(0.8 * rnd() - 0.2), size * (0.35 + 0.75 * rnd()));
    p.y = clamp(p.y, bottom + 0.55 * size, height - 0.3 * size);
    const t = clamp((p.y - bottom) / crown);
    let fork = forks[0];
    let best = Number.POSITIVE_INFINITY;
    for (const f of forks) {
      const d =
        f.p.distanceTo(p) +
        0.8 * Math.max(f.p.y - p.y, 0) +
        0.5 * Math.max(Math.hypot(f.p.x, f.p.z) - Math.hypot(p.x, p.z), 0);
      if (d < best) [fork, best] = [f, d];
    }
    if (fork !== undefined) {
      const r = Math.min(fork.r * 0.8, 0.006 + 0.006 * best);
      near.grain = rnd();
      near.tube([fork.p, p], [r, r * 0.35], 3, habit.bark, 0.6);
    }
    const outward = p.clone().sub(centre);
    outward.y *= 0.7;
    outward.normalize();
    const lightAt =
      (jitter: Vector3): Light =>
      (q) => {
        const local = q.clone().sub(p).divideScalar(size);
        const normal = outward
          .clone()
          .multiplyScalar(0.62)
          .addScaledVector(local, 0.5)
          .addScaledVector(UP, 0.28)
          .add(jitter)
          .normalize();
        const shell = clamp(depth(q)) ** 2;
        const relief = clamp(0.8 + 0.25 * local.dot(outward) + 0.22 * local.y, 0.5, 1.1);
        return { normal, open: mix(0.5, 1, shell) * relief };
      };
    // Leaves turn first at the top and the outside of the crown, clump by clump.
    const turned = clamp(0.66 - 0.42 * depth(p) * (0.4 + 0.6 * t) + 0.3 * (rnd() - 0.5));
    const leafy = (
      to: Mesher,
      cards: number,
      length: number,
      cell: (n: number) => CellName,
      spread: number,
    ) => {
      for (let n = 0; n < cards; n++) {
        const dir = scatter(rnd);
        const offset = dir.clone().multiplyScalar(size * spread * Math.sqrt(0.15 + 0.85 * rnd()));
        offset.y *= habit.flat;
        const axis = dir
          .clone()
          .addScaledVector(outward, 0.7)
          .add(v3(0, 0.12, 0))
          .normalize();
        const facing = scatter(rnd).addScaledVector(UP, 0.85).addScaledVector(outward, 0.5);
        const side = axis.clone().cross(facing).normalize();
        const long = length * (0.8 + 0.4 * rnd());
        const root = p
          .clone()
          .add(offset)
          .addScaledVector(axis, -0.5 * long);
        const jitter = scatter(rnd).multiplyScalar(0.16);
        const turn = habit.evergreen ? EVERGREEN : clamp(turned + 0.2 * (rnd() - 0.5), 0.02, 0.98);
        to.card(cell(n), root, axis, side, long, long, lightAt(jitter), { turn, sag: habit.sag });
      }
    };
    const cards = Math.round(habit.cards * mix(0.75, 1, young));
    leafy(
      near,
      cards,
      habit.card * mix(0.6, 1, young),
      (n) => habit.leaves[n % 2] ?? habit.far,
      1.1,
    );
    // The mid model's cards are shared out evenly over the clumps.
    const share = Math.min(MID_CARDS / clumps, 4);
    leafy(
      mid,
      Math.floor((i + 1) * share) - Math.floor(i * share),
      habit.evergreen ? 2 * habit.card : 2.05 * habit.card * mix(0.4, 1.12, young),
      () => habit.far,
      0.8,
    );
  }
  return model(near, mid);
}

/** A spruce: boughs around one straight stem from the ground to the top, longest at the skirt, each a drooping tent of needles. */
function spruce(cell: CellName, height: number, seed: number): Model {
  const rnd = random(seed);
  const near = new Mesher();
  const mid = new Mesher();
  const radius = 0.24 * height;
  const stem = Array.from({ length: 7 }, (_, k) => v3(0, (k / 6) * height * 0.97, 0));
  stem[0] = v3(0, -0.012 * height, 0);
  const radii = stem.map((_, k) => 0.016 * height * (1.15 - k / 6.2));
  near.tube(stem, radii, 7, "bark_pine", 0.5);
  mid.tube(
    [stem[0], v3(0, height * 0.97, 0)] as Vector3[],
    [0.018 * height, 0.002],
    4,
    "bark_pine",
    0.5,
  );
  const core = (to: Mesher, sides: number) => {
    const rings = [0.05, 0.35, 0.86].map((t) => v3(0, t * height, 0));
    to.tube(
      rings,
      rings.map(({ y }) => 0.34 * radius * (1 - y / height)),
      sides,
      "needles",
      0.6,
    );
  };
  core(near, 8);
  core(mid, 6);
  const boughs = Math.round(clamp(height * 20, 105, 230));
  const spread = (t: number) => (1 - t) ** 0.82;
  // Boughs that point at the viewer hide little of the stem: shorter ones hang in front of it all round.
  const hanging = (to: Mesher, count: number, long: number) => {
    for (let i = 0; i < count; i++) {
      const t = 0.12 + 0.8 * ((i + rnd()) / count);
      const angle = i * GOLDEN;
      const normal = polar(angle, 0.85, 0.5).normalize();
      to.card(
        cell,
        polar(angle, 0.3 * radius * spread(t), t * height),
        polar(angle, 0.55, -0.84),
        polar(angle + Math.PI / 2, 1, 0),
        long * radius * (0.35 + spread(t)),
        long * radius * (0.35 + 0.8 * spread(t)),
        () => ({ normal, open: 0.5 }),
        { flutter: 0.3 },
      );
    }
  };
  hanging(near, 70, 0.5);
  hanging(mid, 24, 0.8);
  for (let i = 0; i < boughs; i++) {
    const q = (i + rnd()) / boughs;
    const t = 0.03 + 0.95 * (1 - Math.sqrt(1 - q * 0.985));
    const angle = i * GOLDEN + (rnd() - 0.5) * 0.5;
    const ragged = 0.74 + 0.36 * rnd();
    const length = radius * spread(t) * ragged + 0.05 * radius;
    const slope = mix(-0.32, 0.75, t ** 1.6) + (rnd() - 0.5) * 0.16;
    const axis = polar(angle, Math.cos(slope), Math.sin(slope));
    const side = v3(-Math.sin(angle), (rnd() - 0.5) * 0.35, Math.cos(angle)).normalize();
    const root = v3(0, t * height, 0).addScaledVector(axis, 0.08 * length);
    const lift = rnd() * 0.06;
    const jitter = scatter(rnd).multiplyScalar(0.14);
    const light: Light = (p) => {
      const out = Math.hypot(p.x, p.z) / (radius * spread(clamp(p.y / height)) + 0.05 * radius);
      const normal = polar(angle, 0.75, 0.62).add(jitter);
      normal.addScaledVector(side, 0.55 * Math.sign(p.clone().sub(root).dot(side)) * 0.5);
      return { normal: normal.normalize(), open: 0.32 + 0.68 * clamp(out) ** 1.5 };
    };
    const width = Math.min(0.72 * length + 0.12, 1.25);
    const bend = { sag: slope > 0.2 ? -0.06 : 0.02 - lift, flutter: 0.35 };
    near.card(cell, root, axis, side, length, width, light, { ...bend, segments: 3, fold: 0.22 });
    const roll = side.clone().applyAxisAngle(axis, 0.9 + rnd() * 1.2);
    near.card(
      cell,
      root.clone().addScaledVector(axis, 0.12 * length),
      axis,
      roll,
      0.85 * length,
      0.62 * width,
      light,
      { ...bend, sag: bend.sag + 0.06, segments: 2 },
    );
    if (i % 2 === 0)
      mid.card(
        cell,
        root,
        axis,
        side,
        length * 1.04,
        Math.min(1.7 * width, 1.15 * length + 0.2),
        light,
        { ...bend, segments: 2, fold: 0.2 },
      );
  }
  for (const to of [near, mid])
    for (const turn of [0, 1.05, 2.1])
      to.card(
        cell,
        v3(0, 0.9 * height, 0),
        UP,
        polar(turn, 1, 0),
        0.09 * height,
        0.035 * height,
        () => ({ normal: polar(turn + 1.57, 0.6, 0.8).normalize(), open: 1 }),
        { flutter: 0.5 },
      );
  return model(near, mid);
}

const seedOf = (kind: string, variant: number) =>
  [...kind].reduce((n, c) => Math.imul(n, 31) + c.charCodeAt(0), 7) + 101 * variant;

/** The model of a tree kind at one of TREE_SIZES. */
export function treeModel(kind: TreeKind, variant: number): Model {
  const height = TREE_SIZES[variant] ?? TREE_SIZES[0];
  const seed = seedOf(kind, variant);
  if (kind === "spruce" || kind === "blue_spruce") return spruce(kind, height, seed);
  return clumped(HABITS[kind], height, seed);
}

/** The variant whose modelled height is nearest; between the two young forms the choice follows `pick` (0-1). */
export function treeVariant(height: number, pick: number): number {
  return height > 8 ? 2 : pick < 0.5 ? 0 : 1;
}

/** Lit as a mound around `centre`: outward and up, darker low and inside. */
const mound =
  (reach: number, height: number, floor = 0.35): Light =>
  (p) => {
    const normal = v3(p.x / reach, 0.5 + (0.6 * p.y) / height, p.z / reach).normalize();
    const out = clamp(Math.hypot(p.x / reach, p.y / height));
    return { normal, open: mix(floor, 1, out ** 1.4) };
  };

/** Cards over a dome of `reach` × `height`, each rising outward from inside it. */
function dome(
  to: Mesher,
  rnd: Random,
  cell: CellName,
  cards: number,
  size: number,
  reach: number,
  height: number,
  turn: number,
) {
  const light = mound(reach, height);
  for (let i = 0; i < cards; i++) {
    const t = (i + 0.5) / cards;
    const angle = i * GOLDEN + rnd() * 0.6;
    const steep = mix(0.12, 1.35, t) + (rnd() - 0.5) * 0.3;
    const long = size * (0.8 + 0.4 * rnd());
    const dir = polar(angle, Math.cos(steep), Math.sin(steep));
    const tip = v3(
      dir.x * reach,
      Math.max(dir.y * height, 0.12 * height),
      dir.z * reach,
    ).multiplyScalar(0.82 + 0.18 * rnd());
    const axis = tip
      .clone()
      .sub(v3(0, 0.1 * height, 0))
      .normalize()
      .add(scatter(rnd).multiplyScalar(0.35))
      .normalize();
    const side = axis.clone().cross(scatter(rnd).addScaledVector(UP, 0.8)).normalize();
    to.card(cell, tip.addScaledVector(axis, -long), axis, side, long, long, light, {
      turn: clamp(turn + 0.5 * (rnd() - 0.5), 0.02, 1),
      flutter: 0.6,
    });
  }
}

/** Upright or arching blade cards from one root. */
function blades(
  to: Mesher,
  rnd: Random,
  cell: CellName,
  cards: number,
  from: number,
  lean: readonly [number, number],
  length: number,
  width: number,
  sag: number,
  segments: number,
  reach: number,
) {
  const light =
    (angle: number): Light =>
    (p) => ({
      normal: polar(angle, 0.45, 0.9).normalize(),
      open: mix(
        0.38,
        1,
        clamp(p.y / (0.6 * length)) * 0.7 + 0.3 * clamp(Math.hypot(p.x, p.z) / reach),
      ),
    });
  for (let i = 0; i < cards; i++) {
    const angle = ((i + rnd() * 0.7) / cards) * 2 * Math.PI;
    // Every tuft has upright and leaning cards, however few.
    const tilt = mix(lean[0], lean[1], (0.618 * i + 0.3 * rnd()) % 1);
    const axis = polar(angle, Math.sin(tilt), Math.cos(tilt));
    const spin = angle + Math.PI / 2 + (rnd() - 0.5) * 1.1;
    const side = polar(spin, 1, 0);
    to.card(
      cell,
      polar(angle, from, -0.02),
      axis,
      side,
      length * (0.82 + 0.18 * rnd()),
      width,
      light(angle),
      { sag, segments, flutter: 0.8 },
    );
  }
}

/** Bed plants at their usual size in metres; `mid` is a few cards of the same pictures. */
const SHRUBS: Record<ShrubKind, (near: Mesher, mid: Mesher, rnd: Random) => void> = {
  dogwood(near, mid, rnd) {
    const light = mound(0.8, 1.5, 0.45);
    for (let i = 0; i < 15; i++) {
      const angle = i * GOLDEN + rnd();
      const lean = 0.12 + 0.62 * Math.sqrt((i + 0.5) / 15);
      const long = 1.2 + 0.35 * rnd();
      const foot = polar(angle, 0.08 + 0.1 * rnd(), -0.03);
      const tip = foot.clone().add(polar(angle, Math.sin(lean) * long, Math.cos(lean) * long));
      const bow = foot
        .clone()
        .lerp(tip, 0.5)
        .add(polar(angle, 0.07, -0.03));
      near.tube([foot, bow, tip], [0.011, 0.009, 0.004], 3, "bark_red", 0.8);
      if (i % 3 === 0) mid.tube([foot, tip], [0.016, 0.006], 3, "bark_red", 0.8);
      for (let k = 0; k < 6; k++) {
        const p = curve(foot, bow, tip, 0.38 + 0.12 * k);
        const axis = polar(
          angle + (k % 2 === 0 ? 1.1 : -1.1) + rnd() - 0.5,
          0.8,
          0.5 + 0.4 * rnd(),
        ).normalize();
        const side = axis.clone().cross(scatter(rnd).addScaledVector(UP, 0.9)).normalize();
        near.card("dogwood", p, axis, side, 0.42, 0.42, light, {
          turn: clamp(0.25 + 0.5 * rnd()),
          flutter: 0.8,
          sag: 0.15,
        });
      }
    }
    dome(mid, rnd, "dogwood", 13, 0.95, 0.98, 1.7, 0.45);
  },
  spirea(near, mid, rnd) {
    dome(near, rnd, "spirea", 56, 0.32, 0.5, 0.6, 0.45);
    dome(mid, rnd, "spirea", 10, 0.62, 0.5, 0.6, 0.45);
  },
  juniper(near, mid, rnd) {
    const low = (to: Mesher, count: number, size: number) => {
      const light = mound(0.95, 0.42, 0.3);
      for (let i = 0; i < count; i++) {
        const t = Math.sqrt((i + 0.5) / count);
        const angle = i * GOLDEN + rnd() * 0.5;
        const rise = mix(0.75, 0.2, t) + 0.15 * rnd();
        const axis = polar(angle, Math.cos(rise), Math.sin(rise));
        const side = polar(angle + Math.PI / 2, 1, (rnd() - 0.5) * 0.9).normalize();
        const root = polar(angle, 0.55 * t, 0.02 + 0.1 * (1 - t));
        to.card("juniper", root, axis, side, size * (0.8 + 0.35 * rnd()), size * 0.8, light, {
          sag: -0.08,
          segments: 2,
          flutter: 0.25,
          fold: 0.12,
        });
      }
    };
    low(near, 60, 0.36);
    low(mid, 14, 0.56);
  },
  sumac(near, mid, rnd) {
    for (let i = 0; i < 6; i++) {
      const angle = i * GOLDEN + rnd();
      const lean = i === 0 ? 0.05 : 0.2 + 0.25 * rnd();
      const long = 1.75 * (0.62 + 0.38 * rnd());
      const foot = polar(angle, 0.1, -0.03);
      const tip = foot.clone().add(polar(angle, Math.sin(lean) * long, Math.cos(lean) * long));
      near.tube(
        [
          foot,
          foot
            .clone()
            .lerp(tip, 0.5)
            .add(polar(angle, 0.05, 0)),
          tip,
        ],
        [0.024, 0.019, 0.011],
        5,
        "bark_smooth",
        0.7,
      );
      mid.tube([foot, tip], [0.024, 0.012], 3, "bark_smooth", 0.7);
      const light: Light = (p) => ({
        normal: p
          .clone()
          .sub(tip)
          .multiplyScalar(0.8)
          .add(v3(0, 0.75, 0))
          .normalize(),
        open: mix(0.5, 1, clamp(p.distanceTo(tip) / 0.5)),
      });
      const fronds = (to: Mesher, count: number, width: number, segments: number) => {
        for (let k = 0; k < count; k++) {
          const a = k * GOLDEN + angle;
          const rise = mix(0.95, -0.05, k / count) + 0.15 * rnd();
          const axis = polar(a, Math.cos(rise), Math.sin(rise));
          const side = polar(a + Math.PI / 2, 1, (rnd() - 0.5) * 0.5).normalize();
          const from = tip.clone().lerp(foot, 0.22 * (k / count));
          to.card("sumac", from, axis, side, 0.62 * (0.85 + 0.3 * rnd()), width, light, {
            sag: 0.42,
            segments,
            turn: clamp(0.1 + 0.4 * rnd()),
            flutter: 0.9,
          });
        }
      };
      fronds(near, 15, 0.34, 3);
      fronds(mid, 5, 0.46, 1);
    }
  },
  feather_grass(near, mid, rnd) {
    blades(near, rnd, "feather_blades", 13, 0.05, [0.12, 0.5], 0.85, 0.34, 0.16, 2, 0.4);
    blades(near, rnd, "feather_plumes", 9, 0.03, [0.02, 0.17], 1.5, 0.36, 0.01, 2, 0.4);
    blades(mid, rnd, "feather_blades", 4, 0.03, [0.15, 0.4], 0.85, 0.55, 0.1, 1, 0.4);
    blades(mid, rnd, "feather_plumes", 4, 0.02, [0.03, 0.13], 1.5, 0.46, 0, 1, 0.4);
  },
  fountain_grass(near, mid, rnd) {
    blades(near, rnd, "fountain", 22, 0.04, [0.12, 0.85], 0.86, 0.38, 0.52, 4, 0.6);
    blades(mid, rnd, "fountain", 6, 0.03, [0.12, 0.8], 0.86, 0.72, 0.5, 2, 0.6);
  },
  coneflower(near, mid, rnd) {
    blades(near, rnd, "coneflower_leaves", 10, 0.03, [0.5, 1.15], 0.34, 0.26, 0.3, 2, 0.32);
    blades(near, rnd, "coneflower", 7, 0.03, [0.03, 0.24], 0.86, 0.42, 0.02, 1, 0.32);
    blades(mid, rnd, "coneflower", 3, 0.02, [0.05, 0.15], 0.86, 0.6, 0, 1, 0.32);
    blades(mid, rnd, "coneflower_leaves", 3, 0.02, [0.6, 0.9], 0.36, 0.42, 0.2, 1, 0.32);
  },
  groundcover(near, mid, rnd) {
    dome(near, rnd, "groundcover", 22, 0.26, 0.42, 0.15, 0.5);
    dome(mid, rnd, "groundcover", 5, 0.5, 0.42, 0.15, 0.5);
  },
  cattail(near, mid, rnd) {
    blades(near, rnd, "cattail", 9, 0.08, [0.02, 0.22], 1.85, 0.5, 0.05, 2, 0.45);
    blades(mid, rnd, "cattail", 3, 0.05, [0.03, 0.14], 1.85, 0.75, 0.02, 1, 0.45);
  },
};

export function shrubModel(kind: ShrubKind, variant = 0): Model {
  const rnd = random(seedOf(kind, variant));
  const [near, mid] = [new Mesher(), new Mesher()];
  SHRUBS[kind](near, mid, rnd);
  return model(near, mid);
}

export const SHRUB_VARIANTS = 2;
