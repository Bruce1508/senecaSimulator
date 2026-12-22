import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { DOWNLOAD_BUDGET, overBudget } from "../budget";

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A build directory with one JS chunk of `js` incompressible bytes and one world asset of `world` bytes. */
function build(js: number, world: number): string {
  const dir = mkdtempSync(join(tmpdir(), "budget-"));
  made.push(dir);
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets", "index.js"), randomBytes(js));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ assets: [{ uri: "world.glb" }] }));
  writeFileSync(join(dir, "world.glb"), "");
  truncateSync(join(dir, "world.glb"), world);
  return dir;
}

test("a build within budget passes", () => {
  expect(overBudget(build(1000, 1000))).toEqual([]);
});

test("JS over 1 MB gzipped fails", () => {
  expect(overBudget(build(DOWNLOAD_BUDGET.js_gz_bytes, 1000))).toEqual([
    expect.stringContaining("js_gz_bytes"),
  ]);
});

test("a world over 15 MB fails, its manifest counted", () => {
  expect(overBudget(build(1000, DOWNLOAD_BUDGET.world_bytes))).toEqual([
    expect.stringContaining("world_bytes"),
  ]);
});
