import type { Piece } from "./pieces";

/**
 * The last character's meshes, kept by the browser between visits. Only ever a shortcut: whatever goes wrong with the
 * store (private browsing, no room, storage turned off, a damaged entry), the meshes are made again.
 */
const STORE = "avatar-meshes";
const HASH_BYTES = 32;

const ARRAYS = {
  positions: Float32Array,
  normals: Float32Array,
  index: Uint32Array,
  skinIndex: Uint16Array,
  skinWeight: Float32Array,
  zone: Uint8Array,
  shade: Float32Array,
  uv: Float32Array,
} as const;
type ArrayName = keyof typeof ARRAYS;
const NAMES = Object.keys(ARRAYS) as ArrayName[];

interface Listed {
  readonly name: string;
  readonly layer: Piece["layer"];
  readonly lengths: Partial<Record<ArrayName, number>>;
}

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

/** The hash of what follows it: the list's length, the list, then every array in its order, none of them padded. */
async function pack(pieces: readonly Piece[]): Promise<Uint8Array<ArrayBuffer>> {
  const listed = pieces.map(
    (piece): Listed => ({
      name: piece.name,
      layer: piece.layer,
      lengths: Object.fromEntries(
        NAMES.flatMap((n) => (piece[n] === undefined ? [] : [[n, piece[n].length]])),
      ),
    }),
  );
  const list = new TextEncoder().encode(JSON.stringify(listed));
  const parts = [
    new Uint8Array(Uint32Array.of(list.length).buffer),
    list,
    ...pieces.flatMap((piece) =>
      NAMES.flatMap((n) => {
        const a = piece[n];
        return a === undefined ? [] : [new Uint8Array(a.buffer, a.byteOffset, a.byteLength)];
      }),
    ),
  ];
  const out = new Uint8Array(HASH_BYTES + parts.reduce((sum, { length }) => sum + length, 0));
  let at = HASH_BYTES;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  out.set(await sha256(out.subarray(HASH_BYTES)));
  return out;
}

async function unpack(data: ArrayBuffer): Promise<Piece[]> {
  const body = new Uint8Array(data, HASH_BYTES);
  const hash = await sha256(body);
  if (new Uint8Array(data, 0, HASH_BYTES).some((v, i) => v !== hash[i]))
    throw new Error("the kept meshes are damaged");
  let at = HASH_BYTES + Uint32Array.BYTES_PER_ELEMENT;
  const [length = 0] = new Uint32Array(data.slice(HASH_BYTES, at));
  const list = JSON.parse(new TextDecoder().decode(new Uint8Array(data, at, length))) as Listed[];
  at += length;
  return list.map(({ name, layer, lengths }) => {
    const arrays = NAMES.flatMap((n) => {
      const count = lengths[n];
      if (count === undefined) return [];
      const from = at;
      at += count * ARRAYS[n].BYTES_PER_ELEMENT;
      return [[n, new ARRAYS[n](data.slice(from, at))]];
    });
    return { name, layer, ...Object.fromEntries(arrays) } as Piece;
  });
}

/** The meshes kept under `key`, a URL, or undefined. */
export async function recall(key: string): Promise<Piece[] | undefined> {
  try {
    const kept = await (await caches.open(STORE)).match(key);
    return kept === undefined ? undefined : await unpack(await kept.arrayBuffer());
  } catch {
    return undefined;
  }
}

/** Keeps `pieces` under `key` in place of whatever was kept: one character's worth, so visits do not add up. */
export async function keep(key: string, pieces: readonly Piece[]): Promise<void> {
  try {
    await caches.delete(STORE);
    await (await caches.open(STORE)).put(key, new Response(await pack(pieces)));
  } catch {
    // The next visit makes them again.
  }
}
