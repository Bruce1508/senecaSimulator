import { Group } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshBVH, StaticGeometryGenerator } from "three-mesh-bvh";
import { type Asset, isManifest, type Manifest } from "./contracts";

export interface World {
  readonly manifest: Manifest;
  readonly render: Group;
  /** A BVH over every collision asset, merged in the world frame. */
  readonly collider: MeshBVH;
  /** The `trees` and `shrubs` instances (x, y, z, height, radius per plant, world frame), when the manifest lists them. */
  readonly trees?: Float32Array;
  readonly shrubs?: Float32Array;
}

/** A record of an `instances` asset: little-endian float32 x, y, z, height and radius (docs/ASSET_CONTRACTS.md). */
const INSTANCE_BYTES = 20;

async function fetchOk(url: URL): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.pathname}: HTTP ${response.status}`);
  return response;
}

const hex = (digest: ArrayBuffer): string =>
  Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Fetches `manifest.json` under `base` and refuses anything `isManifest` rejects (another schema major included),
 * then loads each render and collision asset, and the plant instances, after checking its size and sha256 against
 * the manifest, and builds one BVH over the collision assets (timed as the `bvh` performance measure).
 */
export async function loadWorld(base: URL): Promise<World> {
  const manifest: unknown = await (await fetchOk(new URL("manifest.json", base))).json();
  if (!isManifest(manifest)) {
    const schema =
      typeof manifest === "object" && manifest !== null && "schema" in manifest
        ? ` (schema ${JSON.stringify(manifest.schema)})`
        : "";
    throw new Error(`manifest.json is not a valid schema 1 manifest${schema}; refusing to load it`);
  }
  const ofRole = (role: Asset["role"]) => manifest.assets.filter((a) => a.role === role);
  if (ofRole("render").length === 0) throw new Error("manifest.json lists no render asset");
  if (ofRole("collision").length === 0) throw new Error("manifest.json lists no collision asset");
  if (crypto.subtle === undefined) {
    throw new Error(
      "the GLB sha256 check needs a secure context: open the page on localhost or https",
    );
  }
  const fetchAsset = async (asset: Asset) => {
    const data = await (await fetchOk(new URL(asset.uri, base))).arrayBuffer();
    const sha256 = hex(await crypto.subtle.digest("SHA-256", data));
    if (data.byteLength !== asset.bytes || sha256 !== asset.sha256) {
      throw new Error(
        `${asset.uri} is not the file manifest.json lists (${data.byteLength} bytes, sha256 ${sha256.slice(0, 12)}…); re-run the bake`,
      );
    }
    return data;
  };
  const loader = new GLTFLoader();
  const load = (assets: readonly Asset[]) =>
    Promise.all(
      assets.map(
        async (asset) => (await loader.parseAsync(await fetchAsset(asset), base.href)).scene,
      ),
    );
  const loadInstances = async (id: string) => {
    const asset = ofRole("instances").find((a) => a.id === id);
    if (asset === undefined) return undefined;
    const data = await fetchAsset(asset);
    if (data.byteLength % INSTANCE_BYTES !== 0)
      throw new Error(`${asset.uri} is not whole ${INSTANCE_BYTES}-byte plant records`);
    return new Float32Array(data);
  };
  const [scenes, collision, trees, shrubs] = await Promise.all([
    load(ofRole("render")),
    load(ofRole("collision")),
    loadInstances("trees"),
    loadInstances("shrubs"),
  ]);
  const render = new Group();
  render.add(...scenes);

  performance.mark("bvh-start");
  for (const scene of collision) scene.updateMatrixWorld(true);
  const generator = new StaticGeometryGenerator(collision);
  generator.attributes = ["position"];
  generator.useGroups = false;
  const collider = new MeshBVH(generator.generate());
  performance.measure("bvh", "bvh-start");
  return { manifest, render, collider, trees, shrubs };
}
