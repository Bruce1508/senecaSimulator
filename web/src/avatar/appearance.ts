/**
 * What the player looks like: one choice per category, each an id from `CATALOGUE`. Plain data, so the same record
 * is saved in the browser, shown in the creator and, later, sent to other players (`encode`/`decode`).
 */
export const CATALOGUE = {
  frame: {
    label: "Body",
    options: { masc: "Broad shoulders", fem: "Curved", even: "Straight" },
  },
  build: {
    label: "Build",
    options: { slim: "Slim", average: "Average", sturdy: "Sturdy" },
  },
  skin: {
    label: "Skin tone",
    swatches: {
      porcelain: "#f3d3bf",
      light: "#e8b996",
      warm: "#d39a72",
      olive: "#b98058",
      tan: "#9a6440",
      brown: "#76482c",
      deep: "#56321f",
      ebony: "#3b2216",
    },
  },
  face: {
    label: "Face",
    options: { soft: "Soft", defined: "Defined", round: "Round" },
  },
  eyes: {
    label: "Eyes",
    swatches: {
      brown: "#5a3820",
      hazel: "#8a6a32",
      green: "#4f7a45",
      blue: "#4f7fb5",
      grey: "#7f8a94",
    },
  },
  hair: {
    label: "Hair",
    options: {
      crop: "Textured crop",
      bob: "Bob",
      ponytail: "High ponytail",
      curls: "Curls",
      buzz: "Buzz cut",
    },
  },
  hairColour: {
    label: "Hair colour",
    swatches: {
      black: "#1c1714",
      espresso: "#3a261a",
      chestnut: "#6b4026",
      auburn: "#8c3b1f",
      honey: "#b88a4a",
      platinum: "#e0d2b0",
      rose: "#c77a96",
      indigo: "#3b4a8a",
    },
  },
  top: {
    label: "Top",
    options: {
      hoodie: "Campus hoodie",
      tee: "T-shirt",
      varsity: "Varsity jacket",
      sweater: "Knit sweater",
    },
  },
  topColour: {
    label: "Top colour",
    swatches: {
      campus: "#b3202a",
      navy: "#1f2c4a",
      forest: "#2f5a3e",
      charcoal: "#3a3c40",
      heather: "#a7a9ad",
      cream: "#ece3cf",
      mustard: "#c99a2e",
      lilac: "#9b8bbf",
    },
  },
  bottom: {
    label: "Bottoms",
    options: { jeans: "Jeans", joggers: "Joggers", shorts: "Shorts" },
  },
  bottomColour: {
    label: "Bottoms colour",
    swatches: {
      indigo: "#2c3a5c",
      washed: "#5f7699",
      black: "#1e1f22",
      grey: "#6d6f73",
      khaki: "#a8956b",
      olive: "#5b5f3b",
    },
  },
  shoes: {
    label: "Shoes",
    options: { sneakers: "Runners", hightops: "High-tops", boots: "Boots" },
  },
  shoeColour: {
    label: "Shoe colour",
    swatches: {
      white: "#e9e8e4",
      black: "#202124",
      red: "#b3202a",
      blue: "#2f5d9e",
      tan: "#9c6b3c",
    },
  },
  bag: {
    label: "Backpack",
    options: { none: "None", daypack: "Daypack", rolltop: "Roll-top" },
  },
  bagColour: {
    label: "Backpack colour",
    swatches: {
      black: "#222326",
      navy: "#22304f",
      campus: "#b3202a",
      sage: "#7d8c6e",
      sand: "#c2ab83",
    },
  },
  glasses: {
    label: "Glasses",
    options: { none: "None", round: "Round", square: "Square" },
  },
  hat: {
    label: "Headwear",
    options: { none: "None", beanie: "Beanie", cap: "Cap" },
  },
  hatColour: {
    label: "Headwear colour",
    swatches: {
      charcoal: "#2e3034",
      campus: "#b3202a",
      cream: "#e6dcc6",
      forest: "#2f5a3e",
      mustard: "#c99a2e",
    },
  },
} as const;

type Catalogue = typeof CATALOGUE;
export type Category = keyof Catalogue;
type Choices<C extends Category> = Catalogue[C] extends { options: infer O }
  ? keyof O
  : Catalogue[C] extends { swatches: infer S }
    ? keyof S
    : never;

export type Appearance = { readonly [C in Category]: Choices<C> };

export const CATEGORIES = Object.keys(CATALOGUE) as Category[];

/** The ids a category offers, in the creator's order. */
export function choices(category: Category): string[] {
  const entry = CATALOGUE[category];
  return Object.keys("options" in entry ? entry.options : entry.swatches);
}

/** A choice's label (an option's name, or a swatch's id). */
export function label(category: Category, id: string): string {
  const entry = CATALOGUE[category];
  return "options" in entry ? ((entry.options as Record<string, string>)[id] ?? id) : id;
}

/** A swatch's colour as CSS hex, for categories that are colours. */
export function swatch(category: Category, id: string): string | undefined {
  const entry = CATALOGUE[category];
  return "swatches" in entry ? (entry.swatches as Record<string, string>)[id] : undefined;
}

/** The original campus outfit: the red Newnham hoodie, indigo jeans and white runners with a black daypack. */
export const DEFAULT: Appearance = {
  frame: "masc",
  build: "average",
  skin: "warm",
  face: "defined",
  eyes: "brown",
  hair: "crop",
  hairColour: "espresso",
  top: "hoodie",
  topColour: "campus",
  bottom: "jeans",
  bottomColour: "indigo",
  shoes: "sneakers",
  shoeColour: "white",
  bag: "daypack",
  bagColour: "black",
  glasses: "none",
  hat: "none",
  hatColour: "charcoal",
};

type Outfit = Pick<
  Appearance,
  | "top"
  | "topColour"
  | "bottom"
  | "bottomColour"
  | "shoes"
  | "shoeColour"
  | "bag"
  | "bagColour"
  | "hat"
  | "hatColour"
>;

/** Ready combinations of clothes; the body, face and hair stay as they are. */
export const OUTFITS: Readonly<Record<string, Outfit>> = {
  "Newnham campus": {
    top: "hoodie",
    topColour: "campus",
    bottom: "jeans",
    bottomColour: "indigo",
    shoes: "sneakers",
    shoeColour: "white",
    bag: "daypack",
    bagColour: "black",
    hat: "none",
    hatColour: "charcoal",
  },
  "Game day": {
    top: "varsity",
    topColour: "navy",
    bottom: "joggers",
    bottomColour: "grey",
    shoes: "hightops",
    shoeColour: "red",
    bag: "none",
    bagColour: "black",
    hat: "cap",
    hatColour: "campus",
  },
  "Study session": {
    top: "sweater",
    topColour: "cream",
    bottom: "jeans",
    bottomColour: "washed",
    shoes: "boots",
    shoeColour: "tan",
    bag: "rolltop",
    bagColour: "sage",
    hat: "none",
    hatColour: "charcoal",
  },
  "Summer term": {
    top: "tee",
    topColour: "mustard",
    bottom: "shorts",
    bottomColour: "khaki",
    shoes: "sneakers",
    shoeColour: "blue",
    bag: "daypack",
    bagColour: "navy",
    hat: "none",
    hatColour: "charcoal",
  },
};

/** A random appearance; `random` returns numbers in [0, 1). */
export function shuffle(random: () => number = Math.random): Appearance {
  const look = Object.fromEntries(
    CATEGORIES.map((c) => {
      const ids = choices(c);
      return [c, ids[Math.floor(random() * ids.length)]];
    }),
  );
  return parse(look) ?? DEFAULT;
}

/**
 * The appearance in `value`, or undefined unless it is an object whose every category holds one of its ids. Saved
 * data and, later, other players' data cross this boundary, so nothing else is accepted.
 */
export function parse(value: unknown): Appearance | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  for (const category of CATEGORIES) {
    const id = record[category];
    if (typeof id !== "string" || !choices(category).includes(id)) return undefined;
  }
  return Object.fromEntries(CATEGORIES.map((c) => [c, record[c]])) as Appearance;
}

/** A compact, versioned code for the appearance: "1." then one base-36 digit per category, in catalogue order. */
export function encode(look: Appearance): string {
  return `1.${CATEGORIES.map((c) => choices(c).indexOf(look[c]).toString(36)).join("")}`;
}

export function decode(code: string): Appearance | undefined {
  const digits = /^1\.([0-9a-z]+)$/.exec(code)?.[1];
  if (digits === undefined || digits.length !== CATEGORIES.length) return undefined;
  return parse(
    Object.fromEntries(
      CATEGORIES.map((c, i) => [c, choices(c)[Number.parseInt(digits[i] ?? "", 36)]]),
    ),
  );
}

const KEY = "seneca.appearance";

/** What this browser has saved, with the reasons there may be nothing kept apart. */
export type Saved =
  | { readonly kind: "saved"; readonly look: Appearance }
  | { readonly kind: "absent" | "unreadable" | "unavailable" };

export function read(storage?: Pick<Storage, "getItem">): Saved {
  try {
    const saved = (storage ?? localStorage).getItem(KEY);
    if (saved === null) return { kind: "absent" };
    const look = decode(saved);
    return look === undefined ? { kind: "unreadable" } : { kind: "saved", look };
  } catch {
    // Storage can be disabled (private mode, blocked cookies), and then reading `localStorage` itself throws.
    return { kind: "unavailable" };
  }
}

/** The saved appearance, or the default when there is none or it does not parse: the default still plays. */
export function load(storage?: Pick<Storage, "getItem">): Appearance {
  const saved = read(storage);
  return saved.kind === "saved" ? saved.look : DEFAULT;
}

/** Saves the appearance; false when the browser refuses storage. */
export function save(look: Appearance, storage?: Pick<Storage, "setItem">): boolean {
  try {
    (storage ?? localStorage).setItem(KEY, encode(look));
    return true;
  } catch {
    return false;
  }
}
