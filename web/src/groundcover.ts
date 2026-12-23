import { type Matrix4, Mesh, type Object3D, Vector3 } from "three";
import { FALLEN_GRID } from "./plantatlas";
import { type Plant, random, type TreeKind } from "./plants";

/** The part of a mesh's glTF name after `ground/`: GLTFLoader keeps the name with its slash in `userData`. */
function surfaceName(object: Object3D): string | undefined {
  const name = typeof object.userData.name === "string" ? object.userData.name : object.name;
  return name.startsWith("ground/") ? name.slice("ground/".length) : undefined;
}

/** What lies under the plants at a point: the surface's name, its height and its upward normal. */
export interface Footing {
  readonly surface: string;
  readonly y: number;
  readonly normal: Vector3;
}

const BIN_M = 2;
/** Steeper faces (curb and wall sides) carry nothing. */
const LEVEL = 0.6;

/** The modelled ground (`ground/*` meshes) as seen from above, binned for point queries. */
export class Ground {
  readonly #names: string[] = [];
  readonly #corners: Float32Array;
  readonly #surface: Uint8Array;
  readonly #start: Int32Array;
  readonly #items: Int32Array;
  readonly #x0: number;
  readonly #z0: number;
  readonly #nx: number;
  readonly #nz: number;

  constructor(root: Object3D) {
    root.updateMatrixWorld(true);
    const meshes: { mesh: Mesh; matrix: Matrix4; surface: number }[] = [];
    let total = 0;
    root.traverse((mesh) => {
      const name = surfaceName(mesh);
      if (name === undefined || !(mesh instanceof Mesh)) return;
      meshes.push({ mesh, matrix: mesh.matrixWorld, surface: this.#names.push(name) - 1 });
      total += (mesh.geometry.index?.count ?? mesh.geometry.getAttribute("position").count) / 3;
    });
    const corners = new Float32Array(9 * total);
    const surfaces = new Uint8Array(total);
    let count = 0;
    let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
    const v = new Vector3();
    for (const { mesh, matrix, surface } of meshes) {
      const position = mesh.geometry.getAttribute("position");
      const world = new Float32Array(3 * position.count);
      for (let i = 0; i < position.count; i++)
        v.fromBufferAttribute(position, i)
          .applyMatrix4(matrix)
          .toArray(world, 3 * i);
      const index = mesh.geometry.index;
      const n = index?.count ?? position.count;
      for (let i = 0; i < n; i += 3) {
        const at = 9 * count;
        for (let k = 0; k < 3; k++) {
          const from = 3 * (index === null ? i + k : index.getX(i + k));
          for (let j = 0; j < 3; j++) corners[at + 3 * k + j] = world[from + j] ?? 0;
        }
        const [ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0, cx = 0, cy = 0, cz = 0] =
          corners.subarray(at, at + 9);
        const up = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        const [nx, nz] = [
          (by - ay) * (cz - az) - (bz - az) * (cy - ay),
          (bx - ax) * (cy - ay) - (by - ay) * (cx - ax),
        ];
        if (Math.abs(up) < LEVEL * Math.hypot(nx, up, nz) || up === 0) continue;
        surfaces[count++] = surface;
        x0 = Math.min(x0, ax, bx, cx);
        z0 = Math.min(z0, az, bz, cz);
        x1 = Math.max(x1, ax, bx, cx);
        z1 = Math.max(z1, az, bz, cz);
      }
    }
    this.#corners = corners;
    this.#surface = surfaces;
    this.#x0 = count === 0 ? 0 : x0;
    this.#z0 = count === 0 ? 0 : z0;
    this.#nx = count === 0 ? 0 : Math.floor((x1 - x0) / BIN_M) + 1;
    this.#nz = count === 0 ? 0 : Math.floor((z1 - z0) / BIN_M) + 1;
    const start = new Int32Array(this.#nx * this.#nz + 1);
    const visit = (put: (bin: number, triangle: number) => void) => {
      for (let t = 0; t < count; t++) {
        const [ax = 0, , az = 0, bx = 0, , bz = 0, cx = 0, , cz = 0] = corners.subarray(
          9 * t,
          9 * t + 9,
        );
        const i1 = Math.floor((Math.max(ax, bx, cx) - x0) / BIN_M);
        const k1 = Math.floor((Math.max(az, bz, cz) - z0) / BIN_M);
        for (let k = Math.floor((Math.min(az, bz, cz) - z0) / BIN_M); k <= k1; k++)
          for (let i = Math.floor((Math.min(ax, bx, cx) - x0) / BIN_M); i <= i1; i++)
            put(k * this.#nx + i, t);
      }
    };
    visit((bin) => {
      start[bin + 1] = (start[bin + 1] ?? 0) + 1;
    });
    for (let i = 1; i < start.length; i++) start[i] = (start[i] ?? 0) + (start[i - 1] ?? 0);
    const items = new Int32Array(start[start.length - 1] ?? 0);
    const next = start.slice();
    visit((bin, triangle) => {
      const at = next[bin] ?? 0;
      items[at] = triangle;
      next[bin] = at + 1;
    });
    this.#start = start;
    this.#items = items;
  }

  /** The topmost ground at (x, z), or undefined where none is modelled. */
  at(x: number, z: number): Footing | undefined {
    const i = Math.floor((x - this.#x0) / BIN_M);
    const k = Math.floor((z - this.#z0) / BIN_M);
    if (i < 0 || k < 0 || i >= this.#nx || k >= this.#nz) return undefined;
    const c = this.#corners;
    let best = -1;
    let y = Number.NEGATIVE_INFINITY;
    for (
      let n = this.#start[k * this.#nx + i] ?? 0, end = this.#start[k * this.#nx + i + 1] ?? 0;
      n < end;
      n++
    ) {
      const t = 9 * (this.#items[n] ?? 0);
      const [ax, az] = [c[t] ?? 0, c[t + 2] ?? 0];
      const [ux, uz, vx, vz] = [
        (c[t + 3] ?? 0) - ax,
        (c[t + 5] ?? 0) - az,
        (c[t + 6] ?? 0) - ax,
        (c[t + 8] ?? 0) - az,
      ];
      const area = ux * vz - uz * vx;
      const a = ((x - ax) * vz - (z - az) * vx) / area;
      const b = (ux * (z - az) - uz * (x - ax)) / area;
      if (a < 0 || b < 0 || a + b > 1) continue;
      const ay = c[t + 1] ?? 0;
      const here = ay + a * ((c[t + 4] ?? 0) - ay) + b * ((c[t + 7] ?? 0) - ay);
      if (here > y) [best, y] = [t, here];
    }
    if (best < 0) return undefined;
    const p = new Vector3().fromArray(c, best);
    const normal = new Vector3()
      .fromArray(c, best + 3)
      .sub(p)
      .cross(new Vector3().fromArray(c, best + 6).sub(p))
      .normalize();
    if (normal.y < 0) normal.negate();
    return { surface: this.#names[this.#surface[best / 9] ?? 0] ?? "", y, normal };
  }
}

/** A blade tuft or a fallen leaf on the ground. */
export interface Litter {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly normal: Vector3;
  readonly turn: number;
  readonly size: number;
  /** Its picture: `lawn` or `meadow` for a tuft, the index of a leaf in the fallen-leaf sheet otherwise. */
  readonly cell: number | "lawn" | "meadow";
  readonly light: number;
}

export const TILE_M = 4;
const TUFTS_PER_M2 = { lawn: 84, meadow: 9 } as const;
/** The surfaces that grow tufts. */
const GROWS: Readonly<Record<string, "lawn" | "meadow">> = { grass: "lawn", meadow: "meadow" };

/** The tiles that come within `reach` of (x, z), nearest first: where a mesh runs full, only the farthest go without blades. */
export function tilesAround(x: number, z: number, reach: number): [i: number, k: number][] {
  const span = Math.ceil(reach / TILE_M);
  const away = (tile: number, at: number) =>
    Math.max(Math.abs((tile + 0.5) * TILE_M - at) - TILE_M / 2, 0);
  const found: { tile: [number, number]; d: number }[] = [];
  for (let k = Math.floor(z / TILE_M) - span; k <= Math.floor(z / TILE_M) + span; k++)
    for (let i = Math.floor(x / TILE_M) - span; i <= Math.floor(x / TILE_M) + span; i++) {
      const d = Math.hypot(away(i, x), away(k, z));
      if (d < reach) found.push({ tile: [i, k], d });
    }
  return found.sort((a, b) => a.d - b.d).map(({ tile }) => tile);
}

/** The blade tufts of one TILE_M square of the world, the same whenever the tile is asked for. */
export function tufts(ground: Ground, i: number, k: number): Litter[] {
  const rnd = random((i & 0xffff) * 0x10000 + (k & 0xffff) + 17);
  const found: Litter[] = [];
  const most = TUFTS_PER_M2.lawn;
  for (let n = 0; n < most * TILE_M * TILE_M; n++) {
    const [x, z, turn, grow, keep, light] = [
      (i + rnd()) * TILE_M,
      (k + rnd()) * TILE_M,
      rnd() * 2 * Math.PI,
      rnd(),
      rnd(),
      rnd(),
    ];
    const footing = ground.at(x, z);
    const cell = footing === undefined ? undefined : GROWS[footing.surface];
    if (footing === undefined || cell === undefined || keep * most > TUFTS_PER_M2[cell]) continue;
    const size = cell === "lawn" ? 0.03 + 0.04 * grow * grow : 0.35 + 0.4 * grow;
    found.push({
      x,
      z,
      y: footing.y - 0.05 * size,
      normal: footing.normal,
      turn,
      size,
      cell,
      light: cell === "lawn" ? 0.74 + 0.16 * light : 0.82 + 0.3 * light,
    });
  }
  return found;
}

/** Rows of the fallen-leaf sheet (plantart.ts), and how many leaves lie on a square metre near the trunk. Evergreens have none. */
const SHEDS: Partial<
  Record<TreeKind, { readonly row: number; readonly density: number; readonly size: number }>
> = {
  maple: { row: 0, density: 20, size: 0.105 },
  serviceberry: { row: 0, density: 12, size: 0.06 },
  sugar_maple: { row: 1, density: 22, size: 0.12 },
  oak: { row: 2, density: 15, size: 0.135 },
  honey_locust: { row: 3, density: 18, size: 0.05 },
  linden: { row: 3, density: 14, size: 0.085 },
  birch: { row: 3, density: 20, size: 0.055 },
};
/** Leaves lie up to this many crown radii from the trunk. */
export const SHED_REACH = 1.7;
/** The wind has carried the leaves a little this way, in crown radii. */
const DRIFT = [0.18, 0.1] as const;
const CURB_M = 0.22;
/** Paving is walked and swept: it keeps this share of its leaves, except along a curb. */
const SWEPT = 0.4;
const SOFT = /^(grass|meadow|mulch|gravel|lawn_edge)/;

/** The leaves a tree has dropped, thickest near its trunk and along curbs, each on the topmost modelled ground. */
export function fallenLeaves(ground: Ground, tree: Plant<TreeKind>): Litter[] {
  const shed = SHEDS[tree.kind];
  if (shed === undefined) return [];
  const rnd = random(Math.round(tree.x * 100) * 31 + Math.round(tree.z * 100));
  const count = Math.min(Math.round(shed.density * Math.PI * tree.radius ** 2), 900);
  const found: Litter[] = [];
  for (let n = 0; n < count; n++) {
    const [angle, far, keep, turn, grow, pick, light, lift] = [
      rnd() * 2 * Math.PI,
      rnd(),
      rnd(),
      rnd() * 2 * Math.PI,
      rnd(),
      rnd(),
      rnd(),
      rnd(),
    ];
    const r = tree.radius * (0.08 + (SHED_REACH - 0.3) * far ** 0.75);
    const x = tree.x + Math.cos(angle) * r + DRIFT[0] * tree.radius * far;
    const z = tree.z + Math.sin(angle) * r + DRIFT[1] * tree.radius * far;
    const footing = ground.at(x, z);
    if (footing === undefined) continue;
    if (!SOFT.test(footing.surface) && keep > SWEPT) {
      const curb = [
        [CURB_M, 0],
        [-CURB_M, 0],
        [0, CURB_M],
        [0, -CURB_M],
      ].some(([dx = 0, dz = 0]) => {
        const step = (ground.at(x + dx, z + dz)?.y ?? footing.y) - footing.y;
        return step > 0.05 && step < 0.3;
      });
      if (!curb) continue;
    }
    found.push({
      x,
      z,
      // On a lawn they lie on the blades, not under them.
      y: footing.y + (footing.surface === "grass" ? 0.03 + 0.02 * lift : 0.005 + 0.01 * lift),
      normal: footing.normal,
      turn,
      size: shed.size * (0.75 + 0.5 * grow),
      cell: shed.row * FALLEN_GRID + Math.floor(pick * FALLEN_GRID),
      light: 0.75 + 0.35 * light,
    });
  }
  return found;
}
