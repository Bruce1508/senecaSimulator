import { afterEach, expect, test, vi } from "vitest";
import { keep, recall } from "./kept";
import type { Piece } from "./pieces";

const KEY = "https://example.test/assets/worker-abc.js?look";
const PIECES: Piece[] = [
  {
    name: "skin",
    layer: "skin",
    positions: Float32Array.of(0.1, 2, 3),
    normals: Float32Array.of(0, 1, 0),
    index: Uint32Array.of(0, 70_000, 2),
    skinIndex: Uint16Array.of(1, 2, 3, 4),
    skinWeight: Float32Array.of(1, 0, 0, 0),
    zone: Uint8Array.of(5),
    shade: Float32Array.of(0.5),
    uv: Float32Array.of(0.25, 0.75),
  },
  {
    name: "hair",
    layer: "hair",
    positions: new Float32Array(0),
    normals: new Float32Array(0),
    index: new Uint32Array(0),
    skinIndex: new Uint16Array(0),
    skinWeight: new Float32Array(0),
    zone: new Uint8Array(0),
    shade: new Float32Array(0),
  },
];

/** The browser's store as far as it is used, in memory. */
function store() {
  let entries = new Map<string, ArrayBuffer>();
  const cache = {
    match: async (key: string) => {
      const data = entries.get(key);
      return data === undefined ? undefined : new Response(data);
    },
    put: async (key: string, response: Response) => {
      entries.set(key, await response.arrayBuffer());
    },
  };
  const caches = {
    open: async () => cache,
    delete: async () => {
      entries = new Map();
    },
  };
  vi.stubGlobal("caches", caches);
  return { cache, caches, entries: () => entries };
}

afterEach(() => vi.unstubAllGlobals());

test("kept meshes come back the same to the bit, and only under their own key", async () => {
  store();
  await keep(KEY, PIECES);
  expect(await recall(KEY)).toEqual(PIECES);
  expect(await recall(KEY.replace("abc", "def")), "meshes other code made").toBeUndefined();
});

test("one character is kept, however many are made", async () => {
  const { entries } = store();
  await keep(`${KEY}1`, PIECES);
  await keep(`${KEY}2`, PIECES);
  expect([...entries().keys()]).toEqual([`${KEY}2`]);
});

test("a damaged or cut entry is not used", async () => {
  const { entries } = store();
  await keep(KEY, PIECES);
  const whole = entries().get(KEY) as ArrayBuffer;
  const flipped = whole.slice(0);
  const bytes = new Uint8Array(flipped);
  bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
  for (const data of [flipped, whole.slice(0, -4), whole.slice(0, 10), new ArrayBuffer(0)]) {
    entries().set(KEY, data);
    expect(await recall(KEY)).toBeUndefined();
  }
});

test("without storage, or without room in it, nothing is kept and nothing fails", async () => {
  await keep(KEY, PIECES);
  expect(await recall(KEY)).toBeUndefined();
  const { cache, caches } = store();
  cache.put = () => Promise.reject(new DOMException("full", "QuotaExceededError"));
  await keep(KEY, PIECES);
  expect(await recall(KEY)).toBeUndefined();
  caches.open = () => Promise.reject(new DOMException("not here", "SecurityError"));
  await keep(KEY, PIECES);
  expect(await recall(KEY)).toBeUndefined();
});
