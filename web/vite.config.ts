import { defineConfig } from "vite";

// The page loads the world in publicDir: the committed synthetic fixture, with --mode bake the pipeline's K/CITE bake,
// with --mode slice the navslice fixture bake of `make slice` (or the bake in SLICE_WORLD) that the route test walks.
const WORLDS: Record<string, string> = {
  bake: "../data/processed/k_cite",
  slice: process.env.SLICE_WORLD ?? "../data/slice/processed/k_cite",
};

export default defineConfig(({ mode }) => ({
  publicDir: WORLDS[mode] ?? "../contracts/fixtures/synthetic",
}));
