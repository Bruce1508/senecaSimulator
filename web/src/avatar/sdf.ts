/**
 * Signed distance fields and a surface-nets mesher: the avatar is sculpted from smooth unions of round cones,
 * ellipsoids and boxes, then meshed per region at that region's resolution, each vertex projected onto the exact
 * surface and shaded with the field's own gradient. Fields take plain numbers, not vectors, so a mesh of a hundred
 * thousand evaluations allocates nothing per call.
 */
export type Field = (x: number, y: number, z: number) => number;

export type V3 = readonly [number, number, number];

export const sphere =
  ([cx, cy, cz]: V3, r: number): Field =>
  (x, y, z) =>
    Math.sqrt((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2) - r;

/** A 3×3 rotation, row-major, taking world offsets into the shape's own axes. */
export type M3 = readonly [number, number, number, number, number, number, number, number, number];

/** The rotation into the axes of a shape turned `rx`, `ry` and `rz` radians about X, then Y, then Z. */
export function axes(rx: number, ry: number, rz: number): M3 {
  const [cx, sx, cy, sy, cz, sz] = [
    Math.cos(rx),
    Math.sin(rx),
    Math.cos(ry),
    Math.sin(ry),
    Math.cos(rz),
    Math.sin(rz),
  ];
  // R = Rz·Ry·Rx turns the shape; its transpose takes world offsets into the shape's axes.
  const r = [
    cz * cy,
    cz * sy * sx - sz * cx,
    cz * sy * cx + sz * sx,
    sz * cy,
    sz * sy * sx + cz * cx,
    sz * sy * cx - cz * sx,
    -sy,
    cy * sx,
    cy * cx,
  ] as const;
  return [r[0], r[3], r[6], r[1], r[4], r[7], r[2], r[5], r[8]];
}

const turn = (m: M3 | undefined, px: number, py: number, pz: number): V3 =>
  m === undefined
    ? [px, py, pz]
    : [
        m[0] * px + m[1] * py + m[2] * pz,
        m[3] * px + m[4] * py + m[5] * pz,
        m[6] * px + m[7] * py + m[8] * pz,
      ];

/** An ellipsoid (a close bound, not exact: fine for sculpting). */
export function ellipsoid([cx, cy, cz]: V3, [a, b, c]: V3, m?: M3): Field {
  return (x, y, z) => {
    const [px, py, pz] = turn(m, x - cx, y - cy, z - cz);
    const k0 = Math.sqrt((px / a) ** 2 + (py / b) ** 2 + (pz / c) ** 2);
    const k1 = Math.sqrt((px / (a * a)) ** 2 + (py / (b * b)) ** 2 + (pz / (c * c)) ** 2);
    return k1 === 0 ? -Math.min(a, b, c) : (k0 * (k0 - 1)) / k1;
  };
}

/** A cone with round ends of radius `r1` at `a` and `r2` at `b` (exact). */
export function roundCone([ax, ay, az]: V3, [bx, by, bz]: V3, r1: number, r2: number): Field {
  const [dx, dy, dz] = [bx - ax, by - ay, bz - az];
  const l2 = dx * dx + dy * dy + dz * dz;
  const rr = r1 - r2;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  return (x, y, z) => {
    const px = x - ax;
    const py = y - ay;
    const pz = z - az;
    const t = px * dx + py * dy + pz * dz;
    const w = t - l2;
    const qx = px * l2 - dx * t;
    const qy = py * l2 - dy * t;
    const qz = pz * l2 - dz * t;
    const x2 = qx * qx + qy * qy + qz * qz;
    const y2 = t * t * l2;
    const z2 = w * w * l2;
    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(w) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
    if (Math.sign(t) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
    return (Math.sqrt(x2 * a2 * il2) + t * rr) * il2 - r1;
  };
}

export const capsule = (a: V3, b: V3, r: number): Field => roundCone(a, b, r, r);

/** A ring of radius `big` around its own y axis, its tube `small` thick, turned by `m` (exact). */
export function torus([cx, cy, cz]: V3, big: number, small: number, m?: M3): Field {
  return (x, y, z) => {
    const [px, py, pz] = turn(m, x - cx, y - cy, z - cz);
    return Math.hypot(Math.hypot(px, pz) - big, py) - small;
  };
}

/** A box of half-sizes `h` with edges rounded by `r`, turned by `m`. */
export function box([cx, cy, cz]: V3, [hx, hy, hz]: V3, r: number, m?: M3): Field {
  return (x, y, z) => {
    const [px, py, pz] = turn(m, x - cx, y - cy, z - cz);
    const qx = Math.abs(px) - hx + r;
    const qy = Math.abs(py) - hy + r;
    const qz = Math.abs(pz) - hz + r;
    const out = Math.sqrt(Math.max(qx, 0) ** 2 + Math.max(qy, 0) ** 2 + Math.max(qz, 0) ** 2);
    return out + Math.min(Math.max(qx, qy, qz), 0) - r;
  };
}

/** The half-space on the side of the plane through `p` that its unit normal `n` points away from. */
export const plane =
  ([px, py, pz]: V3, [nx, ny, nz]: V3): Field =>
  (x, y, z) =>
    (x - px) * nx + (y - py) * ny + (z - pz) * nz;

/** Polynomial smooth minimum: a fillet of width `k` where the two meet. */
export function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

export const smax = (a: number, b: number, k: number): number => -smin(-a, -b, k);

/** The smooth union of `fields`, each fillet `k` wide. */
export function blend(fields: readonly Field[], k: number): Field {
  return (x, y, z) => {
    let d = Number.POSITIVE_INFINITY;
    for (const f of fields) d = smin(d, f(x, y, z), k);
    return d;
  };
}

/** A box of space to mesh at one cell size, minus cells whose centre `skip` excludes (meshed by a finer region). */
/**
 * `f` within `pad` of the box from `min` to `max`, and the distance to the box beyond: a lower bound of `f` there if
 * the box holds `f`'s surface, and far cheaper to evaluate.
 */
export function bounded(f: Field, min: V3, max: V3, pad: number): Field {
  return (x, y, z) => {
    const dx = Math.max(min[0] - x, 0, x - max[0]);
    const dy = Math.max(min[1] - y, 0, y - max[1]);
    const dz = Math.max(min[2] - z, 0, z - max[2]);
    const out = Math.sqrt(dx * dx + dy * dy + dz * dz);
    return out > pad ? out : f(x, y, z);
  };
}

export interface Region {
  readonly min: V3;
  readonly max: V3;
  readonly cell: number;
  readonly skip?: (x: number, y: number, z: number) => boolean;
  /** Added to the field: where a finer region overlaps this one, it pushes this coarser surface under the finer. */
  readonly sink?: Field;
}

/** How far inside a box a point is, in metres (negative outside it). */
const depthIn = (b: { min: V3; max: V3 }, x: number, y: number, z: number) =>
  Math.min(x - b.min[0], b.max[0] - x, y - b.min[1], b.max[1] - y, z - b.min[2], b.max[2] - z);

/**
 * Pushes a coarse surface inwards where it overlaps finer regions, by up to 40 % of its cell (more than its
 * chord error), so the finer surface covers it instead of the two fighting along the seam.
 */
export function sinkUnder(boxes: readonly { min: V3; max: V3 }[], cell: number): Field {
  return (x, y, z) => {
    let inside = -1;
    for (const b of boxes) inside = Math.max(inside, depthIn(b, x, y, z));
    return inside <= 0 ? 0 : Math.min(1, inside / 0.008) * cell * 0.4;
  };
}

export interface Surface {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly index: Uint32Array;
}

const BLOCK = 4;

/** Grid points along x, y and z. */
function gridOf({ min, max, cell }: Region): [number, number, number] {
  const count = (a: 0 | 1 | 2) => Math.max(2, Math.ceil((max[a] - min[a]) / cell) + 1);
  return [count(0), count(1), count(2)];
}

/** How many layers of blocks a region's grid has along z: `sample` takes any run of them. */
export const layersOf = (region: Region): number => Math.ceil((gridOf(region)[2] - 1) / BLOCK);

/** What a run of a region's layers holds: which grid points lie inside, and the vertex of each cell crossed. */
export interface Sheet {
  readonly inside: Uint8Array;
  readonly cells: Int32Array;
  /** Doubles, as `connect` compares lengths between them. */
  readonly positions: Float64Array;
  readonly normals: Float64Array;
}

/**
 * Samples the surface f = 0 in the layers `from` up to `to` of `region`: the same numbers however the region is cut into
 * runs, which `connect` joins. They make naive surface nets: one vertex per cell the surface crosses, placed at
 * the mean of its edge crossings and projected onto the surface along the gradient, and one quad per crossed grid
 * edge. Cells far from the surface (by the field's value at their block's centre) are not evaluated. Normals are the
 * normalised gradient, so a coarse mesh still shades as the smooth surface. Triangles wind outwards.
 */
export function sample(field: Field, region: Region, from: number, to: number): Sheet {
  const { min, cell: h, sink } = region;
  const f: Field = sink === undefined ? field : (x, y, z) => field(x, y, z) + sink(x, y, z);
  const [nx, ny, nz] = gridOf(region);
  const [ox, oy, oz] = min;
  const k0 = from * BLOCK;
  const k1 = Math.min(to * BLOCK, nz - 1);
  const values = new Float32Array(nx * ny * (k1 - k0 + 1));
  const exact = new Uint8Array(values.length);
  const at = (i: number, j: number, k: number) => i + nx * (j + ny * (k - k0));
  const reach = (BLOCK * h * Math.sqrt(3)) / 2 + 2 * h;
  // A neighbouring layer shares the plane of points between it and the run, and may be the one to evaluate it.
  for (let bk = Math.max(0, k0 - BLOCK); bk < Math.min(k1 + BLOCK, nz - 1); bk += BLOCK)
    for (let bj = 0; bj < ny - 1; bj += BLOCK)
      for (let bi = 0; bi < nx - 1; bi += BLOCK) {
        const ei = Math.min(bi + BLOCK, nx - 1);
        const ej = Math.min(bj + BLOCK, ny - 1);
        const ek = Math.min(bk + BLOCK, nz - 1);
        const d = f(ox + ((bi + ei) / 2) * h, oy + ((bj + ej) / 2) * h, oz + ((bk + ek) / 2) * h);
        const near = Math.abs(d) < reach;
        for (let k = Math.max(bk, k0); k <= Math.min(ek, k1); k++)
          for (let j = bj; j <= ej; j++)
            for (let i = bi; i <= ei; i++) {
              const id = at(i, j, k);
              if (exact[id] === 1) continue;
              if (near) {
                values[id] = f(ox + i * h, oy + j * h, oz + k * h);
                exact[id] = 1;
              } else values[id] = d;
            }
      }

  const cx1 = nx - 1;
  const cy1 = ny - 1;
  const cells: number[] = [];
  const positions: number[] = [];
  const normals: number[] = [];
  const g = [0, 0, 0];
  const e = h * 0.2;
  // The gradient from four evaluations on a tetrahedron's corners.
  const gradient = (of: Field, x: number, y: number, z: number) => {
    const a = of(x + e, y - e, z - e);
    const b = of(x - e, y - e, z + e);
    const c = of(x - e, y + e, z - e);
    const d = of(x + e, y + e, z + e);
    const gx = a - b - c + d;
    const gy = -a - b + c + d;
    const gz = -a + b - c + d;
    const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
    g[0] = gx / l;
    g[1] = gy / l;
    g[2] = gz / l;
    slope = l / (4 * e) || 1;
  };
  let slope = 1;
  const corner = new Float64Array(8);
  for (let k = k0; k < k1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const v = values[at(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1))] ?? 0;
          corner[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        const cx = ox + (i + 0.5) * h;
        const cy = oy + (j + 0.5) * h;
        const cz = oz + (k + 0.5) * h;
        if (region.skip?.(cx, cy, cz) === true) continue;
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let crossings = 0;
        for (let c = 0; c < 8; c++)
          for (const axis of [1, 2, 4]) {
            if ((c & axis) !== 0) continue;
            const a = corner[c] ?? 0;
            const b = corner[c | axis] ?? 0;
            if (a < 0 === b < 0) continue;
            const t = a / (a - b);
            sx += (c & 1) + (axis === 1 ? t : 0);
            sy += ((c >> 1) & 1) + (axis === 2 ? t : 0);
            sz += ((c >> 2) & 1) + (axis === 4 ? t : 0);
            crossings++;
          }
        const mx = ox + (i + sx / crossings) * h;
        const my = oy + (j + sy / crossings) * h;
        const mz = oz + (k + sz / crossings) * h;
        gradient(f, mx, my, mz);
        const d = f(mx, my, mz);
        // A Newton step: lofted fields are not unit-slope, so the step divides by the gradient's length.
        const step = d / Math.max(slope, 0.2);
        let x = mx - step * (g[0] ?? 0);
        let y = my - step * (g[1] ?? 0);
        let z = mz - step * (g[2] ?? 0);
        // A projection that left its cell's neighbourhood fell onto another sheet: keep the plain mean there.
        if (
          Math.abs(x - cx) > h * 1.5 ||
          Math.abs(y - cy) > h * 1.5 ||
          Math.abs(z - cz) > h * 1.5
        ) {
          x = mx;
          y = my;
          z = mz;
        }
        // Shaded as the true surface even where it is sunk, so no line shows where a finer region takes over.
        gradient(field, x, y, z);
        cells.push(i + cx1 * (j + cy1 * k));
        positions.push(x, y, z);
        normals.push(g[0] ?? 0, g[1] ?? 0, g[2] ?? 1);
      }
  // The run's last plane belongs to the next one, which has the same values there.
  const inside = Uint8Array.from(
    values.subarray(0, k1 === nz - 1 ? values.length : nx * ny * (k1 - k0)),
    (v) => (v < 0 ? 1 : 0),
  );
  return {
    inside,
    cells: Int32Array.from(cells),
    positions: Float64Array.from(positions),
    normals: Float64Array.from(normals),
  };
}

/** Joins the sheets of all of a region's layers, in order, into its surface. */
export function connect(region: Region, sheets: readonly Sheet[]): Surface {
  const [nx, ny, nz] = gridOf(region);
  const [cx1, cy1] = [nx - 1, ny - 1];
  const at = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  const cellAt = (i: number, j: number, k: number) => i + cx1 * (j + cy1 * k);
  const within = new Uint8Array(nx * ny * nz);
  const vertexOf = new Int32Array(cx1 * cy1 * (nz - 1)).fill(-1);
  const total = sheets.reduce((n, { cells }) => n + cells.length, 0);
  const positions = new Float64Array(3 * total);
  const normals = new Float64Array(3 * total);
  let points = 0;
  let vertices = 0;
  for (const sheet of sheets) {
    within.set(sheet.inside, points);
    points += sheet.inside.length;
    positions.set(sheet.positions, 3 * vertices);
    normals.set(sheet.normals, 3 * vertices);
    for (const cell of sheet.cells) vertexOf[cell] = vertices++;
  }

  const index: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const [p, q, r, s] = flip ? [a, d, c, b] : [a, b, c, d];
    if (dist2(positions, p, r) <= dist2(positions, q, s)) index.push(p, q, r, p, r, s);
    else index.push(p, q, s, q, r, s);
  };
  const v = (i: number, j: number, k: number) => vertexOf[cellAt(i, j, k)] ?? -1;
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const inside = within[at(i, j, k)] === 1;
        if (inside !== (within[at(i + 1, j, k)] === 1))
          quad(v(i, j - 1, k - 1), v(i, j, k - 1), v(i, j, k), v(i, j - 1, k), !inside);
        if (inside !== (within[at(i, j + 1, k)] === 1))
          quad(v(i - 1, j, k - 1), v(i - 1, j, k), v(i, j, k), v(i, j, k - 1), !inside);
        if (inside !== (within[at(i, j, k + 1)] === 1))
          quad(v(i - 1, j - 1, k), v(i, j - 1, k), v(i, j, k), v(i - 1, j, k), !inside);
      }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    index: Uint32Array.from(index),
  };
}

function dist2(p: Float64Array, a: number, b: number): number {
  const dx = (p[3 * a] ?? 0) - (p[3 * b] ?? 0);
  const dy = (p[3 * a + 1] ?? 0) - (p[3 * b + 1] ?? 0);
  const dz = (p[3 * a + 2] ?? 0) - (p[3 * b + 2] ?? 0);
  return dx * dx + dy * dy + dz * dz;
}

/**
 * One row of a loft: at height y, the half-width, the front, back and widest z of the cross-section, and the power of
 * its front half (2 is an ellipse, lower is pointed, higher is flat).
 */
export type LoftRow = readonly [
  y: number,
  halfWidth: number,
  front: number,
  back: number,
  widest: number,
  power: number,
];

/**
 * A solid swept along y through rows of cross-sections, each a superellipse in x and z, interpolated with
 * cubic Hermite curves so the silhouette has no creases. The value is an estimate scaled to metres near the surface.
 */
export function loft(rows: readonly LoftRow[], backPower: number): Field {
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (first === undefined || last === undefined || rows.length < 2)
    throw new Error("loft needs two rows");
  const y0 = first[0];
  const y1 = last[0];
  const out = [0, 0, 0, 0, 0];
  const sample = (y: number) => {
    let i = 0;
    while (i < rows.length - 2 && (rows[i + 1]?.[0] ?? y1) < y) i++;
    const r1 = rows[i] ?? first;
    const r2 = rows[i + 1] ?? last;
    const r0 = rows[i - 1] ?? r1;
    const r3 = rows[i + 2] ?? r2;
    // Hermite with tangents per metre of height, so rows need not be evenly spaced for the silhouette to stay smooth.
    const h = r2[0] - r1[0];
    const t = (y - r1[0]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    for (let c = 1; c <= 5; c++) {
      const p0 = r0[c] ?? 0;
      const p1 = r1[c] ?? 0;
      const p2 = r2[c] ?? 0;
      const p3 = r3[c] ?? 0;
      const m1 = r0 === r1 ? (p2 - p1) / h : (p2 - p0) / (r2[0] - r0[0]);
      const m2 = r3 === r2 ? (p2 - p1) / h : (p3 - p1) / (r3[0] - r1[0]);
      out[c - 1] = h00 * p1 + h10 * h * m1 + h01 * p2 + h11 * h * m2;
    }
  };
  const section = (x: number, y: number, z: number) => {
    sample(y);
    const w = Math.max(out[0] ?? 0, 0.002);
    const front = out[1] ?? 0;
    const back = out[2] ?? 0;
    const mid = out[3] ?? 0;
    const depth = Math.max(z > mid ? front - mid : mid - back, 0.002);
    const n = z > mid ? (out[4] ?? 2) : backPower;
    const u = Math.abs(x) / w;
    const v = Math.abs(z - mid) / depth;
    // One scale for both halves, so the value stays smooth where the section switches from back to front.
    return { rho: (u ** n + v ** n) ** (1 / n), scale: Math.min(w, (front - back) / 2) };
  };
  const dy = 0.001;
  return (x, y, z) => {
    const cy = Math.min(y1, Math.max(y0, y));
    const { rho, scale } = section(x, cy, z);
    // Where the silhouette changes fast with height the plain estimate is steeper than a distance, which would let
    // the mesher skip the surface: divide by the slope along y.
    const up = section(x, Math.min(y1, cy + dy), z).rho;
    const down = section(x, Math.max(y0, cy - dy), z).rho;
    if (cy !== y) return Math.hypot(Math.max(0, (rho - 1) * scale), y - cy);
    // Near a pole the slope has no limit and would call points well outside the solid its surface.
    const slope = Math.min(2.5, Math.abs((up - down) / (2 * dy)) * scale);
    return ((rho - 1) * scale) / Math.sqrt(1 + slope * slope);
  };
}

/** Concatenates surfaces into one. */
export function merge(parts: readonly Surface[]): Surface {
  const vertices = parts.reduce((s, p) => s + p.positions.length, 0);
  const indices = parts.reduce((s, p) => s + p.index.length, 0);
  const positions = new Float32Array(vertices);
  const normals = new Float32Array(vertices);
  const index = new Uint32Array(indices);
  let v = 0;
  let t = 0;
  for (const p of parts) {
    positions.set(p.positions, v);
    normals.set(p.normals, v);
    for (let i = 0; i < p.index.length; i++) index[t + i] = (p.index[i] ?? 0) + v / 3;
    v += p.positions.length;
    t += p.index.length;
  }
  return { positions, normals, index };
}
