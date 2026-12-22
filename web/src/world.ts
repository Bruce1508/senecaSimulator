import { Group } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { isManifest, type Manifest } from "./contracts";

export interface World {
  readonly manifest: Manifest;
  readonly render: Group;
}

async function fetchOk(url: URL): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.pathname}: HTTP ${response.status}`);
  return response;
}

const hex = (digest: ArrayBuffer): string =>
  Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Fetches `manifest.json` under `base` and refuses anything `isManifest` rejects (another schema major included),
 * then loads each render asset after checking its size and sha256 against the manifest.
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
  const assets = manifest.assets.filter((a) => a.role === "render");
  if (assets.length === 0) throw new Error("manifest.json lists no render asset");
  if (crypto.subtle === undefined) {
    throw new Error(
      "the GLB sha256 check needs a secure context: open the page on localhost or https",
    );
  }
  const loader = new GLTFLoader();
  const scenes = await Promise.all(
    assets.map(async (asset) => {
      const data = await (await fetchOk(new URL(asset.uri, base))).arrayBuffer();
      const sha256 = hex(await crypto.subtle.digest("SHA-256", data));
      if (data.byteLength !== asset.bytes || sha256 !== asset.sha256) {
        throw new Error(
          `${asset.uri} is not the file manifest.json lists (${data.byteLength} bytes, sha256 ${sha256.slice(0, 12)}…); re-run the bake`,
        );
      }
      return (await loader.parseAsync(data, base.href)).scene;
    }),
  );
  const render = new Group();
  render.add(...scenes);
  return { manifest, render };
}
