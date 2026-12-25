import { BufferAttribute, BufferGeometry, Group, Mesh, type Object3D } from "three";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshBVH, StaticGeometryGenerator } from "three-mesh-bvh";
import { type Asset, INSTANCE_FIELDS, isManifest, type Manifest } from "./contracts";
import { timed } from "./marks";
import type { Instances } from "./plants";

/** The plant instances the manifest lists (one record per plant, world frame): `context_trees` stand beyond the walkable slice. */
export interface PlantRecords {
  readonly trees?: Instances;
  readonly context_trees?: Instances;
  readonly shrubs?: Instances;
}

export interface World {
  readonly manifest: Manifest;
  readonly render: Group;
  /** What stops the player: a BVH over every collision asset, merged in the world frame, and the unseen walls over the fences. */
  readonly collider: MeshBVH;
  /** The same without the unseen walls: what stops the camera and a click. */
  readonly seen: MeshBVH;
  readonly plants: PlantRecords;
}

async function fetchOk(url: URL): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.pathname}: HTTP ${response.status}`);
  return response;
}

const hex = (digest: ArrayBuffer): string =>
  Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Unseen walls that carry the fences up to the sky: a fence is a boundary, and a player who climbs something beside one
 * could jump or climb over its top.
 */
function aboveFences({ fences, bounds }: Manifest): Mesh[] {
  const low = bounds.min[1];
  const high = bounds.max[1];
  return fences.map(({ polyline }) => {
    const geometry = new BufferGeometry();
    const corners = polyline.flatMap(([x, z]) => [x, low, z, x, high, z]);
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(corners), 3));
    const panels = polyline.slice(1).map((_, i) => i * 2);
    geometry.setIndex(panels.flatMap((i) => [i, i + 1, i + 3, i, i + 3, i + 2]));
    return new Mesh(geometry);
  });
}

/** Fetches `manifest.json` under `base`, refusing anything `isManifest` rejects (another schema major included). */
export async function loadManifest(base: URL): Promise<Manifest> {
  const manifest: unknown = await timed("manifest", async () =>
    (await fetchOk(new URL("manifest.json", base))).json(),
  );
  if (!isManifest(manifest)) {
    const schema =
      typeof manifest === "object" && manifest !== null && "schema" in manifest
        ? ` (schema ${JSON.stringify(manifest.schema)})`
        : "";
    throw new Error(`manifest.json is not a valid schema 1 manifest${schema}; refusing to load it`);
  }
  return manifest;
}

/**
 * Loads each render and collision asset `manifest` lists under `base`, and the plant instances, after checking its size
 * and sha256, and builds the BVHs over the collision assets (timed as the `bvh` performance measure).
 */
export async function loadWorld(base: URL, manifest: Manifest): Promise<World> {
  const ofRole = (role: Asset["role"]) => manifest.assets.filter((a) => a.role === role);
  if (ofRole("render").length === 0) throw new Error("manifest.json lists no render asset");
  if (ofRole("collision").length === 0) throw new Error("manifest.json lists no collision asset");
  if (crypto.subtle === undefined) {
    throw new Error(
      "the GLB sha256 check needs a secure context: open the page on localhost or https",
    );
  }
  const fetchAsset = async (asset: Asset) => {
    const data = await timed(`fetch ${asset.id}`, async () =>
      (await fetchOk(new URL(asset.uri, base))).arrayBuffer(),
    );
    const sha256 = hex(
      await timed(`hash ${asset.id}`, () => crypto.subtle.digest("SHA-256", data)),
    );
    if (data.byteLength !== asset.bytes || sha256 !== asset.sha256) {
      throw new Error(
        `${asset.uri} is not the file manifest.json lists (${data.byteLength} bytes, sha256 ${sha256.slice(0, 12)}…); re-run the bake`,
      );
    }
    return data;
  };
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const load = (assets: readonly Asset[]) =>
    Promise.all(
      assets.map(async (asset) => {
        const data = await fetchAsset(asset);
        return (await timed(`parse ${asset.id}`, () => loader.parseAsync(data, base.href))).scene;
      }),
    );
  const loadInstances = async (id: string): Promise<Instances | undefined> => {
    const asset = ofRole("instances").find((a) => a.id === id);
    if (asset === undefined) return undefined;
    const data = await fetchAsset(asset);
    const { fields = INSTANCE_FIELDS, kinds } = asset;
    const bytes = fields.length * Float32Array.BYTES_PER_ELEMENT;
    if (data.byteLength % bytes !== 0)
      throw new Error(`${asset.uri} is not whole ${bytes}-byte plant records`);
    return { data: new Float32Array(data), fields, kinds };
  };
  const [scenes, collision, trees, context_trees, shrubs] = await Promise.all([
    load(ofRole("render")),
    load(ofRole("collision")),
    loadInstances("trees"),
    loadInstances("context_trees"),
    loadInstances("shrubs"),
  ]);
  const render = new Group();
  render.add(...scenes);

  performance.mark("bvh-start");
  for (const scene of collision) scene.updateMatrixWorld(true);
  const bvh = (objects: Object3D[]) => {
    const generator = new StaticGeometryGenerator(objects);
    generator.attributes = ["position"];
    generator.useGroups = false;
    return new MeshBVH(generator.generate());
  };
  const seen = timed("bvh-seen", () => bvh(collision));
  const walls = aboveFences(manifest);
  const collider =
    walls.length === 0 ? seen : timed("bvh-collider", () => bvh([...collision, ...walls]));
  performance.measure("bvh", "bvh-start");
  return { manifest, render, collider, seen, plants: { trees, context_trees, shrubs } };
}
