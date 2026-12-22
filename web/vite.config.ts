import { defineConfig } from "vite";

// The page loads the world in publicDir: the committed synthetic fixture, or with --mode bake the pipeline's K/CITE bake.
export default defineConfig(({ mode }) => ({
  publicDir: mode === "bake" ? "../data/processed/k_cite" : "../contracts/fixtures/synthetic",
}));
