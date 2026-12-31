import { expect, test } from "vitest";
import codec from "../../../contracts/avatar/codec.v1.json" with { type: "json" };
import {
  CATEGORIES,
  choices,
  DEFAULT,
  decode,
  encode,
  load,
  OUTFITS,
  parse,
  read,
  save,
  shuffle,
} from "./appearance";

test("every category offers at least three choices, two for the frame", () => {
  for (const category of CATEGORIES)
    expect(choices(category).length, category).toBeGreaterThanOrEqual(category === "frame" ? 2 : 3);
});

test("every choice survives its code, so a saved look comes back as it was", () => {
  for (const category of CATEGORIES)
    for (const id of choices(category)) {
      const look = parse({ ...DEFAULT, [category]: id });
      if (look === undefined) throw new Error(`${category}.${id} does not parse`);
      expect(decode(encode(look))).toEqual(look);
    }
});

test("the account server's list of choices is the catalogue: a look one keeps, the other wears", () => {
  expect(
    codec,
    "a choice changed: write contracts/avatar/codec.v1.json again, and deploy the server before the page",
  ).toEqual({
    version: encode(DEFAULT).split(".")[0],
    categories: CATEGORIES.map((id) => ({ id, choices: choices(id) })),
  });
});

test("a save that is missing, broken or out of reach is told apart from a look", () => {
  const holding = (saved: string | null) => ({ getItem: () => saved });
  expect(read(holding(null))).toEqual({ kind: "absent" });
  expect(read(holding("1.zzz"))).toEqual({ kind: "unreadable" });
  expect(read(holding(encode(DEFAULT)))).toEqual({ kind: "saved", look: DEFAULT });
  const getItem = () => {
    throw new Error("SecurityError");
  };
  expect(read({ getItem })).toEqual({ kind: "unavailable" });
});

test("anything but a whole appearance of known ids is refused", () => {
  const { hat: _, ...short } = DEFAULT;
  for (const bad of [
    null,
    "1.0",
    {},
    short,
    { ...DEFAULT, hat: "crown" },
    { ...DEFAULT, hat: "toString" },
    { ...DEFAULT, hat: 1 },
  ])
    expect(parse(bad)).toBeUndefined();
  const code = encode(DEFAULT);
  for (const bad of ["", "2.0", code.slice(0, -1), `${code}0`, code.replace(/.$/, "z")])
    expect(decode(bad)).toBeUndefined();
  expect(parse({ ...DEFAULT, extra: "x" })).toEqual(DEFAULT);
});

test("a look is saved and loaded; blocked or broken storage falls back to the default", () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  expect(load(storage)).toEqual(DEFAULT);
  const look = { ...DEFAULT, hair: "bob", topColour: "navy" } as const;
  expect(save(look, storage)).toBe(true);
  expect(load(storage)).toEqual(look);
  for (const key of kept.keys()) kept.set(key, "1.zzz");
  expect(load(storage)).toEqual(DEFAULT);
  const blocked = () => {
    throw new Error("SecurityError");
  };
  expect(load({ getItem: blocked })).toEqual(DEFAULT);
  expect(save(look, { setItem: blocked })).toBe(false);
});

test("outfits and Surprise me give appearances that parse, over the whole range of the random numbers", () => {
  for (const [name, clothes] of Object.entries(OUTFITS))
    expect(parse({ ...DEFAULT, ...clothes }), name).toEqual({ ...DEFAULT, ...clothes });
  for (const r of [0, 0.5, 1 - 2 ** -53]) {
    const look = shuffle(() => r);
    for (const c of CATEGORIES) expect(look[c]).toBe(choices(c)[Math.floor(r * choices(c).length)]);
  }
});

test("a browser that throws on reading localStorage itself still plays, and says the look was not saved", () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    },
  });
  try {
    expect(load(), "load() let the localStorage getter's error escape its try block").toEqual(
      DEFAULT,
    );
    expect(save(DEFAULT), "save() let the localStorage getter's error escape").toBe(false);
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});
