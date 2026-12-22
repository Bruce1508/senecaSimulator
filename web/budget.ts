import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

/** The download budget of docs/PERFORMANCE_BUDGET.md, 1 MB = 1,000,000 bytes. */
export const DOWNLOAD_BUDGET = { js_gz_bytes: 1_000_000, world_bytes: 15_000_000 } as const;

/**
 * What a built page downloads: all its JS gzipped, and `manifest.json` with the assets it lists, uncompressed (an upper
 * bound on the compressed world).
 */
export function downloadBytes(dir: string): Record<keyof typeof DOWNLOAD_BUDGET, number> {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as {
    assets: { uri: string }[];
  };
  const js = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) =>
    name.endsWith(".js"),
  );
  return {
    js_gz_bytes: js.reduce((sum, name) => sum + gzipSync(readFileSync(join(dir, name))).length, 0),
    world_bytes: ["manifest.json", ...manifest.assets.map((asset) => asset.uri)].reduce(
      (sum, name) => sum + statSync(join(dir, name)).size,
      0,
    ),
  };
}

/** One message per budget the build in `dir` exceeds. */
export function overBudget(dir: string): string[] {
  const measured = downloadBytes(dir);
  return (Object.keys(DOWNLOAD_BUDGET) as (keyof typeof DOWNLOAD_BUDGET)[])
    .filter((key) => measured[key] > DOWNLOAD_BUDGET[key])
    .map((key) => `${key} ${measured[key]} > ${DOWNLOAD_BUDGET[key]}: shrink the build or world`);
}
