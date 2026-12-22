import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { overBudget } from "./budget.ts";

// The page loads the world in publicDir: the committed synthetic fixture, with --mode bake the pipeline's K/CITE bake,
// with --mode slice the navslice fixture bake of `make slice` (or the bake in SLICE_WORLD) that the route test walks.
const WORLDS: Record<string, string> = {
  bake: "../data/processed/k_cite",
  slice: process.env.SLICE_WORLD ?? "../data/slice/processed/k_cite",
};

/** Fails every `vite build` whose JS or world is over the download budget. */
function downloadBudget(): Plugin {
  let outDir = "";
  return {
    name: "download-budget",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle(failed) {
      if (failed) return;
      const over = overBudget(outDir);
      if (over.length > 0) this.error(over.join("\n"));
    },
  };
}

export default defineConfig(({ mode }) => ({
  publicDir: WORLDS[mode] ?? "../contracts/fixtures/synthetic",
  plugins: [downloadBudget()],
}));
