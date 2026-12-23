import {
  ATLAS_PX,
  BROADLEAF,
  type Broadleaf,
  CELLS,
  type CellName,
  FALLEN_GRID,
} from "./plantatlas";
import { random } from "./plants";

type Ctx = CanvasRenderingContext2D;
type Random = () => number;
const TAU = 2 * Math.PI;

/** A leaf outline in its own frame: from the stalk at (0, 0) to the tip at (0, 1); `ribs` are its veins. */
interface Leaf {
  readonly blade: Path2D;
  readonly ribs: Path2D;
  /** Half the leaf's width for its length. */
  readonly half: number;
}

/** A leaf from its right half's outline, mirrored. */
function leaf(
  right: readonly (readonly [number, number])[],
  ribs: readonly (readonly [number, number])[],
  round = false,
): Leaf {
  const blade = new Path2D();
  const outline = [
    ...right,
    ...right
      .slice(0, -1)
      .reverse()
      .map(([x, y]) => [-x, y] as const),
  ];
  outline.forEach(([x, y], i) => {
    if (i === 0) blade.moveTo(x, y);
    else if (round) {
      const [px, py] = outline[i - 1] ?? [0, 0];
      blade.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
    } else blade.lineTo(x, y);
  });
  blade.closePath();
  const veins = new Path2D();
  veins.moveTo(0, -0.22);
  veins.lineTo(0, 0.94);
  ribs.forEach(([x, y], i) => {
    const foot = right.length > 12 ? 0.12 : (i / ribs.length) * 0.7;
    for (const s of [-1, 1]) {
      veins.moveTo(0, foot);
      veins.lineTo(s * x, y);
    }
  });
  return { blade, ribs: veins, half: Math.max(...right.map(([x]) => x)) };
}

/** An ellipse-like leaf, widest at `widest` of its length. */
function simple(half: number, widest: number, notch = 0): Leaf {
  const right: [number, number][] = [[0, 0]];
  for (let i = 1; i <= 8; i++) {
    const t = i / 8;
    const u = t < widest ? t / widest : (1 - t) / (1 - widest);
    right.push([
      half * Math.sin((u * Math.PI) / 2) ** 0.8,
      t - notch * Math.sin(Math.PI * Math.min(t / widest, 1)) * 0.6,
    ]);
  }
  const ribs = [0.35, 0.52, 0.7, 0.85].map((y) => [half * 0.75 * (1.15 - y), y] as const);
  return leaf(right, ribs, true);
}

const shapes = () => ({
  maple: leaf(
    [
      [0, 0.02],
      [0.2, 0.0],
      [0.36, 0.1],
      [0.3, 0.16],
      [0.44, 0.24],
      [0.36, 0.3],
      [0.52, 0.52],
      [0.36, 0.5],
      [0.33, 0.57],
      [0.2, 0.5],
      [0.24, 0.66],
      [0.16, 0.7],
      [0.14, 0.82],
      [0, 1],
    ],
    [
      [0.32, 0.12],
      [0.46, 0.48],
    ],
  ),
  sugar_maple: leaf(
    [
      [0, 0.04],
      [0.24, -0.02],
      [0.38, 0.08],
      [0.3, 0.17],
      [0.55, 0.26],
      [0.46, 0.34],
      [0.64, 0.56],
      [0.42, 0.54],
      [0.4, 0.64],
      [0.19, 0.46],
      [0.26, 0.7],
      [0.16, 0.74],
      [0.12, 0.86],
      [0, 1],
    ],
    [
      [0.34, 0.08],
      [0.56, 0.52],
    ],
  ),
  oak: leaf(
    [
      [0, 0],
      [0.05, 0.12],
      [0.24, 0.2],
      [0.1, 0.28],
      [0.16, 0.36],
      [0.42, 0.47],
      [0.13, 0.5],
      [0.15, 0.6],
      [0.4, 0.74],
      [0.12, 0.74],
      [0.2, 0.9],
      [0.08, 0.88],
      [0, 1],
    ],
    [
      [0.2, 0.2],
      [0.36, 0.47],
      [0.34, 0.73],
    ],
  ),
  linden: simple(0.46, 0.36, 0.14),
  birch: simple(0.34, 0.32),
  serviceberry: simple(0.29, 0.5),
  leaflet: simple(0.17, 0.5),
  lance: simple(0.13, 0.36),
  frond: simple(0.075, 0.3),
  dogwood: simple(0.29, 0.45),
});
type Shapes = ReturnType<typeof shapes>;

/** Leaf colours in sunlight, sRGB; a leaf takes one and is shaded a little lighter or darker. */
const PALETTES: Record<Broadleaf, readonly string[]> = {
  maple: ["#c04a2c", "#cc5c33", "#d77a40", "#ad3d29", "#dc9350", "#b9452b", "#9c3826"],
  sugar_maple: ["#d98427", "#dd962f", "#cb661f", "#d8a63a", "#c2561f", "#e0a03a"],
  honey_locust: ["#d4b03c", "#c9a93e", "#dcbc4e", "#b8a340", "#c3b04a"],
  linden: ["#b9ad42", "#a7a73e", "#c8b347", "#94993a", "#ccb040"],
  oak: ["#93502a", "#a55a2e", "#844022", "#ae6c34", "#7e5a2c", "#9a4528"],
  birch: ["#d4ae34", "#dcbb45", "#c59d30", "#b9a840", "#ccb03c"],
  serviceberry: ["#c1532c", "#b03e27", "#cd7430", "#a4341f", "#c98c3a", "#b8482a"],
};

const shade = (hex: string, k: number): string => {
  const n = Number.parseInt(hex.slice(1), 16);
  const rgb = [n >> 16, (n >> 8) & 255, n & 255] as const;
  const grey = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
  // The tone mapping deepens colours: painted a little greyer, they come out as they are listed.
  return `rgb(${rgb.map((v) => Math.min(Math.round((v + 0.14 * (grey - v)) * k), 255)).join()})`;
};
const choose = <T>(items: readonly T[], rnd: Random): T =>
  items[Math.floor(rnd() * items.length)] as T;

/** One leaf with its stalk at (x, y), pointing along `angle` (0 is up), `size` long; `squash` turns it away from the viewer. */
function drawLeaf(
  c: Ctx,
  { blade, ribs, half }: Leaf,
  x: number,
  y: number,
  angle: number,
  size: number,
  colour: string,
  light: number,
  squash: number,
  vein = 0.16,
) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.scale(size * squash, -size);
  const across = c.createLinearGradient(-half, 0, half, 0);
  across.addColorStop(0, shade(colour, light * 0.86));
  across.addColorStop(0.49, shade(colour, light * 0.98));
  across.addColorStop(0.51, shade(colour, light * 1.1));
  across.addColorStop(1, shade(colour, light * 1.0));
  c.fillStyle = across;
  c.fill(blade);
  if (vein > 0 && size > 14) {
    c.strokeStyle = shade(colour, light * (1 + vein));
    c.lineWidth = 0.022;
    c.stroke(ribs);
  }
  c.restore();
}

function twig(
  c: Ctx,
  from: readonly [number, number],
  to: readonly [number, number],
  width: number,
  colour: string,
) {
  c.strokeStyle = colour;
  c.lineWidth = width;
  c.lineCap = "round";
  c.beginPath();
  c.moveTo(...from);
  c.lineTo(...to);
  c.stroke();
}

/** A spray: a twig from the bottom with side twigs, leaves along and at the end of each; the back ones darker. */
function spray(
  c: Ctx,
  size: number,
  rnd: Random,
  put: (x: number, y: number, angle: number, light: number) => void,
  rows: number,
  bark: string,
) {
  const [cx, foot] = [size / 2, size];
  const ends: [number, number, number][] = [];
  const limbs = Array.from({ length: rows }, (_, i) => {
    const t = 0.12 + 0.62 * (i / Math.max(rows - 1, 1));
    const s = i % 2 === 0 ? 1 : -1;
    const angle = s * (0.62 + 0.35 * rnd());
    const long = size * (0.4 - 0.16 * t) * (0.85 + 0.3 * rnd());
    return { x: cx + s * size * 0.012, y: foot - size * t, angle, long };
  });
  limbs.push({ x: cx, y: foot - size * 0.55, angle: (rnd() - 0.5) * 0.3, long: size * 0.26 });
  twig(c, [cx, foot], [cx, foot - size * 0.62], size * 0.012, bark);
  for (const { x, y, angle, long } of limbs) {
    const end: [number, number] = [x + Math.sin(angle) * long, y - Math.cos(angle) * long];
    twig(c, [x, y], end, size * 0.007, bark);
    for (const t of [0.22, 0.42, 0.6, 0.78, 0.92, 1])
      for (const s of t === 1 ? [0] : [-1, 1])
        ends.push([x + (end[0] - x) * t, y + (end[1] - y) * t, angle + s * (0.75 + 0.45 * rnd())]);
  }
  for (const pass of [0, 1])
    ends.forEach(([x, y, angle], i) => {
      if (pass === 1 || i % 2 === 0)
        put(
          x + (rnd() - 0.5) * size * 0.05,
          y + (rnd() - 0.5) * size * 0.05,
          angle + (rnd() - 0.5) * 0.7,
          pass === 0 ? 0.55 + 0.15 * rnd() : 0.82 + 0.34 * rnd(),
        );
    });
}

/** Many small leaves in tufts: a branch seen from further away. */
function branch(
  c: Ctx,
  size: number,
  rnd: Random,
  put: (x: number, y: number, angle: number, light: number) => void,
  leaves: number,
  tufts: number,
  loose: number,
  bark: string,
) {
  const middle = size / 2;
  const at = Array.from({ length: tufts }, (_, i) => {
    const angle = i * 2.4 + rnd();
    const r = size * 0.36 * Math.sqrt((i + 0.4) / tufts);
    return [middle + Math.cos(angle) * r, middle + Math.sin(angle) * r] as const;
  });
  for (const p of at) twig(c, [middle, size * 0.98], p, size * 0.008, bark);
  for (let i = 0; i < leaves; i++) {
    const [x, y] = choose(at, rnd);
    const a = rnd() * TAU;
    const r = size * loose * Math.sqrt(rnd());
    const back = i < leaves * 0.45;
    put(
      x + Math.cos(a) * r,
      y + Math.sin(a) * r,
      a + Math.PI / 2 + (rnd() - 0.5) * 1.5,
      back ? 0.5 + 0.2 * rnd() : 0.8 + 0.36 * rnd(),
    );
  }
}

/** A stem with leaflets in pairs, `size` long: honey locust and sumac. */
function pinnate(
  c: Ctx,
  shape: Leaf,
  x: number,
  y: number,
  angle: number,
  size: number,
  pairs: number,
  long: number,
  colour: () => string,
  light: number,
  stalk: string,
) {
  const [dx, dy] = [Math.sin(angle), -Math.cos(angle)];
  twig(c, [x, y], [x + dx * size, y + dy * size], Math.max(size * 0.014, 0.8), stalk);
  for (let i = 0; i < pairs; i++) {
    const t = 0.14 + (0.86 * (i + 1)) / pairs;
    const taper = Math.sin(Math.PI * Math.min(0.25 + 0.7 * t, 0.96)) ** 0.6;
    for (const s of [-1, 1])
      drawLeaf(
        c,
        shape,
        x + dx * size * t,
        y + dy * size * t,
        angle + s * (1.25 - 0.5 * t),
        long * taper,
        colour(),
        light,
        1,
        0,
      );
  }
  drawLeaf(c, shape, x + dx * size, y + dy * size, angle, long * 0.7, colour(), light, 1, 0);
}

/** A needled twig: short strokes to both sides of a line. */
function needled(
  c: Ctx,
  x: number,
  y: number,
  angle: number,
  size: number,
  needle: number,
  spread: number,
  colours: readonly string[],
  light: number,
  rnd: Random,
  width: number,
) {
  const [dx, dy] = [Math.sin(angle), -Math.cos(angle)];
  twig(c, [x, y], [x + dx * size, y + dy * size], width * 1.6, shade("#5a4632", light));
  const count = Math.round(size / 1.7);
  for (let i = 0; i < count; i++) {
    const t = i / count;
    const s = i % 2 === 0 ? 1 : -1;
    const a = angle + s * (spread * (0.6 + 0.6 * rnd()) * (1 - 0.35 * t));
    const [px, py] = [x + dx * size * t, y + dy * size * t];
    const long = needle * (0.75 + 0.4 * rnd()) * (1 - 0.3 * t);
    twig(
      c,
      [px, py],
      [px + Math.sin(a) * long, py - Math.cos(a) * long],
      width,
      shade(choose(colours, rnd), light * (0.75 + 0.5 * rnd())),
    );
  }
}

const NEEDLES = {
  spruce: ["#5a7a48", "#678750", "#4e6e42", "#77955c"],
  blue_spruce: ["#7b9890", "#8aa69d", "#6d8a83", "#9cb5aa"],
  pine: ["#587540", "#668248", "#4c6838", "#758f52"],
  juniper: ["#6a8658", "#7a9564", "#5e7a50", "#8aa272"],
} as const;

/** A flat bough: a stem with side twigs shortening to the tip, each needled. */
function bough(c: Ctx, size: number, rnd: Random, colours: readonly string[]) {
  const [x, foot] = [size / 2, size];
  for (const pass of [0.62, 1])
    for (let i = 0; i < 13; i++) {
      const t = 0.04 + (0.84 * i) / 13;
      const s = i % 2 === 0 ? 1 : -1;
      for (const side of [s, -s]) {
        const long = size * 0.47 * (1 - 0.72 * t) * (0.78 + 0.3 * rnd());
        needled(
          c,
          x,
          foot - size * (t + 0.02 * rnd()),
          side * (0.8 + 0.3 * rnd() + (1 - pass) * 0.4),
          long,
          size * 0.034,
          0.75,
          colours,
          pass,
          rnd,
          size * 0.0062,
        );
      }
    }
  needled(c, x, foot, 0, size * 0.96, size * 0.036, 0.75, colours, 1.05, rnd, size * 0.0065);
}

/** Tapering grass blades from the bottom edge, bending outward. */
function bladesArt(
  c: Ctx,
  size: number,
  rnd: Random,
  count: number,
  low: number,
  bend: number,
  width: number,
  colours: readonly string[],
  head?: (x: number, y: number, angle: number) => void,
  foot = 0.45,
) {
  for (let i = 0; i < count; i++) {
    const x = size * (0.5 + (rnd() - 0.5) * foot);
    const long = size * (low + (0.97 - low) * rnd());
    const lean = ((x / size - 0.5) * 0.675) / foot + (rnd() - 0.5) * bend;
    const tip = [Math.min(Math.max(x + lean * long * 0.55, 4), size - 4), size - long] as const;
    const mid = [x + lean * long * 0.14, size - long * 0.6] as const;
    const half = (width * size * (0.7 + 0.6 * rnd())) / 2;
    const light = 0.62 + 0.38 * (i / count) + 0.14 * rnd();
    const colour = choose(colours, rnd);
    const fill = c.createLinearGradient(0, size, 0, tip[1]);
    fill.addColorStop(0, shade(colour, light * 0.7));
    fill.addColorStop(0.5, shade(colour, light));
    fill.addColorStop(1, shade(colour, light * 1.12));
    c.fillStyle = fill;
    c.beginPath();
    c.moveTo(x - half, size);
    c.quadraticCurveTo(mid[0] - half, mid[1], tip[0], tip[1]);
    c.quadraticCurveTo(mid[0] + half, mid[1], x + half, size);
    c.fill();
    head?.(tip[0], tip[1], Math.atan2(tip[0] - mid[0], mid[1] - tip[1]));
  }
}

/** A feathery seed head `size` long from (x, y) along `angle`. */
function plume(
  c: Ctx,
  x: number,
  y: number,
  angle: number,
  size: number,
  spread: number,
  colours: readonly string[],
  rnd: Random,
) {
  for (let i = 0; i < 46; i++) {
    const t = rnd();
    const s = rnd() < 0.5 ? 1 : -1;
    const [px, py] = [x + Math.sin(angle) * size * t, y - Math.cos(angle) * size * t];
    const a = angle + s * (0.2 + 0.35 * rnd());
    const long = spread * (1 - 0.65 * t) * (0.6 + 0.6 * rnd());
    twig(
      c,
      [px, py],
      [px + Math.sin(a) * long, py - Math.cos(a) * long],
      1.3,
      shade(choose(colours, rnd), 0.75 + 0.4 * rnd()),
    );
  }
}

/** Bark: noise stretched along the trunk, tiling around it. */
function bark(
  c: Ctx,
  size: number,
  rnd: Random,
  base: string,
  marks: number,
  long: number,
  wide: number,
  dark: number,
  across = false,
) {
  c.fillStyle = base;
  c.fillRect(0, 0, size, size);
  for (let i = 0; i < marks; i++) {
    const [x, y] = [rnd() * size, rnd() * size];
    const [w, h] = [size * wide * (0.4 + rnd()), size * long * (0.4 + rnd())];
    c.globalAlpha = 0.25 + 0.4 * rnd();
    c.fillStyle = shade(base, rnd() < 0.6 ? dark * (0.8 + 0.4 * rnd()) : 1.18);
    for (const dx of [-size, 0, size]) {
      c.beginPath();
      if (across) c.ellipse(x + dx, y, h / 2, w / 2, 0, 0, TAU);
      else c.ellipse(x + dx, y, w / 2, h / 2, (rnd() - 0.5) * 0.12, 0, TAU);
      c.fill();
    }
  }
  c.globalAlpha = 1;
}

type Painter = (c: Ctx, size: number, rnd: Random) => void;

function painters(shape: Shapes): Record<CellName, Painter> {
  const art: Partial<Record<CellName, Painter>> = {};
  const leafLength: Record<Broadleaf, number> = {
    maple: 0.115,
    sugar_maple: 0.12,
    honey_locust: 0,
    linden: 0.11,
    oak: 0.145,
    birch: 0.08,
    serviceberry: 0.085,
  };
  for (const kind of BROADLEAF) {
    const palette = PALETTES[kind];
    const colour = (rnd: Random) => choose(palette, rnd);
    if (kind === "honey_locust") {
      const near: Painter = (c, size, rnd) =>
        spray(
          c,
          size,
          rnd,
          (x, y, a, light) =>
            pinnate(
              c,
              shape.leaflet,
              x,
              y,
              a,
              size * 0.15,
              8,
              size * 0.036,
              () => colour(rnd),
              light,
              "#8a7a3a",
            ),
          7,
          "#5d4c39",
        );
      art.honey_locust_a = near;
      art.honey_locust_b = near;
      art.honey_locust_far = (c, size, rnd) =>
        branch(
          c,
          size,
          rnd,
          (x, y, a, light) =>
            pinnate(
              c,
              shape.leaflet,
              x,
              y,
              a,
              size * 0.12,
              6,
              size * 0.034,
              () => colour(rnd),
              light,
              "#8a7a3a",
            ),
          105,
          9,
          0.15,
          "#5d4c39",
        );
      continue;
    }
    const near: Painter = (c, size, rnd) =>
      spray(
        c,
        size,
        rnd,
        (x, y, a, light) =>
          drawLeaf(
            c,
            shape[kind],
            x,
            y,
            a,
            size * (leafLength[kind] * (0.8 + 0.4 * rnd())),
            colour(rnd),
            light,
            0.62 + 0.38 * rnd(),
          ),
        9,
        "#5a4636",
      );
    art[`${kind}_a`] = near;
    art[`${kind}_b`] = near;
    art[`${kind}_far`] = (c, size, rnd) =>
      branch(
        c,
        size,
        rnd,
        (x, y, a, light) =>
          drawLeaf(
            c,
            shape[kind],
            x,
            y,
            a,
            size * leafLength[kind] * (0.55 + 0.25 * rnd()),
            colour(rnd),
            light,
            0.6 + 0.4 * rnd(),
            0,
          ),
        330,
        15,
        0.12,
        "#5a4636",
      );
  }
  art.spruce = (c, size, rnd) => bough(c, size, rnd, NEEDLES.spruce);
  art.blue_spruce = (c, size, rnd) => bough(c, size, rnd, NEEDLES.blue_spruce);
  art.pine = (c, size, rnd) => {
    twig(c, [size / 2, size], [size / 2, size * 0.5], size * 0.018, "#5e4a36");
    for (let i = 0; i < 9; i++) {
      const a = (i - 4) * 0.36 + (rnd() - 0.5) * 0.2;
      needled(
        c,
        size / 2,
        size * (0.66 - 0.02 * i),
        a,
        size * 0.3,
        size * 0.2,
        0.62,
        NEEDLES.pine,
        i < 4 ? 0.7 : 1.05,
        rnd,
        size * 0.0072,
      );
    }
  };
  art.sumac = (c, size, rnd) => {
    const palette = ["#ab4129", "#bb502d", "#c66836", "#963625", "#cc8040"];
    for (const [t, light] of [
      [0, 0.8],
      [1, 1.02],
    ] as const)
      pinnate(
        c,
        shape.frond,
        size / 2,
        size * (1 - 0.01 * t),
        (t - 0.5) * 0.05,
        size * 0.84,
        13,
        size * 0.34,
        () => choose(palette, rnd),
        light,
        "#7c3a26",
      );
  };
  const leafy =
    (
      leafShape: Leaf,
      palette: readonly string[],
      long: number,
      count: number,
      stem: string,
    ): Painter =>
    (c, size, rnd) => {
      for (let i = 0; i < 5; i++) {
        const a = (i - 2) * 0.42 + (rnd() - 0.5) * 0.2;
        twig(
          c,
          [size / 2, size],
          [size / 2 + Math.sin(a) * size * 0.7, size - Math.cos(a) * size * 0.72],
          size * 0.01,
          stem,
        );
      }
      for (let i = 0; i < count; i++) {
        const a = (rnd() - 0.5) * 2.1;
        const r = size * (0.18 + 0.66 * Math.sqrt(rnd()));
        drawLeaf(
          c,
          leafShape,
          size / 2 + Math.sin(a) * r * 0.72,
          size - Math.cos(a) * r,
          a + (rnd() - 0.5) * 2,
          size * long * (0.75 + 0.5 * rnd()),
          choose(palette, rnd),
          i < count * 0.4 ? 0.55 + 0.2 * rnd() : 0.82 + 0.34 * rnd(),
          0.6 + 0.4 * rnd(),
        );
      }
    };
  art.dogwood = leafy(
    shape.dogwood,
    ["#6e2a35", "#7f3138", "#5d2532", "#8d4038", "#8a5a3a", "#74333c"],
    0.22,
    34,
    "#8e2a28",
  );
  art.spirea = leafy(
    shape.lance,
    ["#c98a34", "#d39c3e", "#b9682c", "#c4a445", "#a8943c", "#c2562a"],
    0.16,
    120,
    "#7b5535",
  );
  art.groundcover = leafy(
    shape.birch,
    ["#5c7038", "#6c7d3e", "#7f5a34", "#8a4632", "#56692f", "#7a8444"],
    0.13,
    130,
    "#5e4a34",
  );
  art.coneflower_leaves = leafy(
    shape.lance,
    ["#5f6f38", "#75783c", "#8a7a40", "#6b6334", "#7d6238"],
    0.4,
    24,
    "#6b6a3a",
  );
  art.juniper = (c, size, rnd) => bough(c, size, rnd, NEEDLES.juniper);
  const straw = ["#c2ab72", "#b39a62", "#cdb87e", "#a08c58", "#9b9a58"];
  art.feather_blades = (c, size, rnd) =>
    bladesArt(c, size, rnd, 46, 0.45, 0.7, 0.014, [
      "#a59a58",
      "#b8a666",
      "#8f9150",
      "#c4b074",
      "#7f8a48",
    ]);
  art.feather_plumes = (c, size, rnd) => {
    for (let i = 0; i < 9; i++) {
      const x = size * (0.5 + (rnd() - 0.5) * 0.3);
      const a = (x / size - 0.5) * 0.65 + (rnd() - 0.5) * 0.06;
      const long = size * (0.52 + 0.14 * rnd());
      const top = [x + Math.sin(a) * long, size - Math.cos(a) * long] as const;
      twig(c, [x, size], top, 1.7, shade("#c0a468", 0.8 + 0.3 * rnd()));
      plume(
        c,
        top[0],
        top[1] + size * 0.05,
        a,
        size * (0.24 + 0.06 * rnd()),
        size * 0.045,
        ["#c9b081", "#bfa271", "#d6c193", "#b3956a"],
        rnd,
      );
    }
  };
  art.fountain = (c, size, rnd) =>
    bladesArt(c, size, rnd, 40, 0.5, 0.6, 0.013, straw, (x, y, a) => {
      if (rnd() < 0.3)
        plume(
          c,
          x,
          y + size * 0.02,
          a,
          size * 0.11,
          size * 0.035,
          ["#b99a78", "#c9ad8a", "#a98663"],
          rnd,
        );
    });
  art.meadow = (c, size, rnd) =>
    bladesArt(
      c,
      size,
      rnd,
      34,
      0.4,
      0.8,
      0.009,
      ["#a8995e", "#b8a86c", "#8f8f50", "#c2ae78", "#7d8447"],
      (x, y, a) => {
        if (rnd() < 0.42)
          plume(
            c,
            x,
            y + size * 0.03,
            a,
            size * 0.12,
            size * 0.022,
            ["#a88a5c", "#93744a", "#bfa274"],
            rnd,
          );
      },
    );
  art.grass = (c, size, rnd) =>
    bladesArt(
      c,
      size,
      rnd,
      42,
      0.4,
      1.0,
      0.022,
      ["#f2f0dc", "#e2eacb", "#ffffff", "#d3dcb6", "#f4e6c0"],
      undefined,
      0.16,
    );
  art.coneflower = (c, size, rnd) => {
    for (let i = 0; i < 8; i++) {
      const x = size * (0.5 + (rnd() - 0.5) * 0.4);
      const a = (x / size - 0.5) * 0.7;
      const long = size * (0.5 + 0.38 * rnd());
      const [tx, ty] = [x + Math.sin(a) * long, size - Math.cos(a) * long];
      twig(c, [x, size], [tx, ty], size * 0.011, shade("#6b6238", 0.8 + 0.4 * rnd()));
      const r = size * (0.032 + 0.01 * rnd());
      if (i % 3 !== 0)
        for (let k = 0; k < 11; k++) {
          const pa = (k / 10 - 0.5) * 3.3;
          twig(
            c,
            [tx, ty],
            [tx + Math.sin(pa) * r * 2.5, ty + r * 0.9 + Math.cos(pa) * r * 0.9],
            size * 0.017,
            shade(choose(["#b0562f", "#a04a3e", "#c07036", "#8f3f3a"], rnd), 0.8 + 0.4 * rnd()),
          );
        }
      c.fillStyle = shade("#4a2c1a", 0.8 + 0.5 * rnd());
      c.beginPath();
      c.ellipse(tx, ty, r, r * 0.95, 0, 0, TAU);
      c.fill();
    }
  };
  art.cattail = (c, size, rnd) => {
    bladesArt(c, size, rnd, 20, 0.55, 0.3, 0.019, ["#9a9450", "#b3a462", "#7f8646", "#c0aa6a"]);
    for (let i = 0; i < 3; i++) {
      const x = size * (0.36 + 0.14 * i + 0.05 * rnd());
      const top = size * (0.1 + 0.16 * rnd());
      twig(c, [x, size], [x, top], size * 0.009, "#a8975a");
      twig(c, [x, top + size * 0.05], [x, top + size * 0.17], size * 0.036, "#5b3820");
    }
  };
  art.fallen = (c, size, rnd) => {
    const step = size / FALLEN_GRID;
    const rows: [Leaf, readonly string[]][] = [
      [shape.maple, PALETTES.maple],
      [shape.sugar_maple, PALETTES.sugar_maple],
      [shape.oak, PALETTES.oak],
      [shape.birch, [...PALETTES.birch, ...PALETTES.linden]],
    ];
    rows.forEach(([outline, palette], row) => {
      for (let k = 0; k < FALLEN_GRID; k++)
        drawLeaf(
          c,
          outline,
          step * (k + 0.5),
          step * (row + 0.9),
          0,
          step * 0.78,
          choose(palette, rnd),
          0.78 + 0.3 * rnd(),
          0.9,
        );
    });
  };
  art.bark_furrowed = (c, size, rnd) => bark(c, size, rnd, "#8c8071", 420, 0.3, 0.035, 0.5);
  art.bark_smooth = (c, size, rnd) => bark(c, size, rnd, "#9c968c", 260, 0.16, 0.03, 0.72);
  art.bark_pine = (c, size, rnd) => bark(c, size, rnd, "#8a7361", 340, 0.2, 0.06, 0.55);
  art.bark_red = (c, size, rnd) => bark(c, size, rnd, "#8e2b2a", 60, 0.2, 0.05, 0.75);
  art.needles = (c, size, rnd) => bark(c, size, rnd, "#66805a", 600, 0.12, 0.02, 0.6);
  art.bark_birch = (c, size, rnd) => {
    bark(c, size, rnd, "#d3cec3", 130, 0.2, 0.012, 0.84, true);
    for (let i = 0; i < 46; i++) {
      c.fillStyle = shade("#3a332d", 0.8 + 0.6 * rnd());
      c.globalAlpha = 0.5 + 0.4 * rnd();
      c.beginPath();
      c.ellipse(rnd() * size, rnd() * size, size * (0.015 + 0.05 * rnd()), size * 0.005, 0, 0, TAU);
      c.fill();
    }
    c.globalAlpha = 1;
  };
  return art as Record<CellName, Painter>;
}

/**
 * The plant atlas, painted at load: RGBA, row 0 at the top. Behind transparent pixels each cell has its own mean
 * colour, so filtering and mipmaps draw no dark fringe around the leaves.
 */
export function drawAtlas(): Uint8ClampedArray<ArrayBuffer> {
  const canvas = document.createElement("canvas");
  canvas.width = ATLAS_PX;
  canvas.height = ATLAS_PX;
  const c = canvas.getContext("2d", { willReadFrequently: true });
  if (c === null) throw new Error("the browser gives no 2D canvas to paint the plants on");
  const paint = painters(shapes());
  const names = Object.keys(CELLS) as CellName[];
  names.forEach((name, i) => {
    const { x, y, size } = CELLS[name];
    const inset = name.startsWith("bark") || name === "needles" ? 0 : 5;
    c.save();
    c.beginPath();
    c.rect(x + inset, y + inset, size - 2 * inset, size - inset);
    c.clip();
    c.translate(x, y);
    paint[name](c, size, random(31 + i));
    c.restore();
  });
  const { data } = c.getImageData(0, 0, ATLAS_PX, ATLAS_PX);
  for (const name of names) {
    const { x, y, size } = CELLS[name];
    const sum = [0, 0, 0, 0];
    const each = (visit: (i: number) => void) => {
      for (let row = y; row < y + size; row++)
        for (let i = 4 * (row * ATLAS_PX + x), end = i + 4 * size; i < end; i += 4) visit(i);
    };
    each((i) => {
      if ((data[i + 3] ?? 0) < 128) return;
      for (let k = 0; k < 3; k++) sum[k] = (sum[k] ?? 0) + (data[i + k] ?? 0);
      sum[3] = (sum[3] ?? 0) + 1;
    });
    const [r, g, b] = sum.map((v) => v / Math.max(sum[3] ?? 1, 1));
    each((i) => {
      if (data[i + 3] !== 0) return;
      data[i] = r ?? 0;
      data[i + 1] = g ?? 0;
      data[i + 2] = b ?? 0;
    });
  }
  return data;
}
