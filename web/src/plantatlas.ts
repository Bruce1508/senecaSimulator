/** Where each picture of the plant atlas lies; `drawAtlas` (plantart.ts) paints them, plant models map their cards to them. */
export const ATLAS_PX = 2048;
const LARGE_PX = 320;
const SMALL_PX = 256;

export const BROADLEAF = [
  "maple",
  "sugar_maple",
  "honey_locust",
  "linden",
  "oak",
  "birch",
  "serviceberry",
] as const;
export type Broadleaf = (typeof BROADLEAF)[number];

const LARGE = [
  ...BROADLEAF.flatMap((kind) => [`${kind}_a`, `${kind}_b`] as const),
  "spruce",
  "blue_spruce",
  "pine",
  "sumac",
] as const;
const SMALL = [
  ...BROADLEAF.map((kind) => `${kind}_far` as const),
  "dogwood",
  "spirea",
  "juniper",
  "groundcover",
  "feather_blades",
  "feather_plumes",
  "fountain",
  "coneflower",
  "coneflower_leaves",
  "cattail",
  "grass",
  "meadow",
  "fallen",
  "bark_furrowed",
  "bark_smooth",
  "bark_birch",
  "bark_pine",
  "bark_red",
  "needles",
] as const;

export type CellName = (typeof LARGE)[number] | (typeof SMALL)[number];

/** A square of the atlas, in pixels from its top left corner. */
export interface Cell {
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

function layout(): Record<CellName, Cell> {
  const cells: Partial<Record<CellName, Cell>> = {};
  let y = 0;
  for (const [names, size] of [
    [LARGE, LARGE_PX],
    [SMALL, SMALL_PX],
  ] as const) {
    const perRow = Math.floor(ATLAS_PX / size);
    names.forEach((name, i) => {
      cells[name] = { x: (i % perRow) * size, y: y + Math.floor(i / perRow) * size, size };
    });
    y += Math.ceil(names.length / perRow) * size;
  }
  if (y > ATLAS_PX) throw new Error(`the plant atlas needs ${y} px, it has ${ATLAS_PX}`);
  return cells as Record<CellName, Cell>;
}

export const CELLS = layout();

/** Fallen leaves: a FALLEN_GRID² sheet of single leaves inside the `fallen` cell, one row per leaf family. */
export const FALLEN_GRID = 4;

/** Atlas coordinates of the point `s` (left to right), `t` (bottom to top) of a cell, inset so mipmaps do not bleed. */
export function atlasUv(name: CellName, s: number, t: number): [number, number] {
  const { x, y, size } = CELLS[name];
  const inset = 3;
  const span = size - 2 * inset;
  return [(x + inset + s * span) / ATLAS_PX, (y + inset + (1 - t) * span) / ATLAS_PX];
}
