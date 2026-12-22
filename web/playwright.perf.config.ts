import { defineConfig } from "@playwright/test";

const url = "http://127.0.0.1:4319";

// The perf replay (docs/PERFORMANCE_BUDGET.md): local only, on the real K/CITE bake in data/processed/k_cite, built
// with --mode bake. CI's `npm run e2e` never matches it: GitHub-hosted runners have no GPU.
export default defineConfig({
  testDir: "e2e",
  testMatch: "perf.replay.ts",
  forbidOnly: true,
  workers: 1,
  use: {
    baseURL: url,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    // Headless Chromium otherwise draws WebGL with SwiftShader on the CPU, which times the CPU, not the GPU.
    launchOptions: { args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] },
  },
  webServer: {
    command:
      "npm run build -- --mode bake --outDir dist-bake --emptyOutDir --logLevel warn && npm run preview -- --mode bake --outDir dist-bake --host 127.0.0.1 --port 4319 --strictPort",
    url,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
