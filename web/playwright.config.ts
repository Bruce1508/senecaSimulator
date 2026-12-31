import { defineConfig, devices } from "@playwright/test";

const url = "http://127.0.0.1:4317";
const slice = "http://127.0.0.1:4318";
const light = "http://127.0.0.1:4316";
const released = "http://127.0.0.1:4320";

// The synthetic fixture world (npm run build) for the world tests; the navslice fixture bake of `make slice`, or the
// bake in SLICE_WORLD, built here with --mode slice, for the route test (M9).
/** The tests with a project, a page or a server of their own; `accounts.e2e.ts` runs from playwright.accounts.config.ts. */
const OTHERS = [
  "route.e2e.ts",
  "light.e2e.ts",
  "avatar.e2e.ts",
  "public.e2e.ts",
  "accounts.e2e.ts",
];

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  forbidOnly: true,
  // CI draws in software on a few cores: two worlds at once starve each other past every timeout.
  ...(process.env.CI ? { workers: 1 } : {}),
  reporter: "list",
  timeout: 60_000,
  // Plants sway in the wind, so a view that stands still is only the same picture twice without it.
  use: { contextOptions: { reducedMotion: "reduce" } },
  projects: [
    {
      name: "chromium",
      testIgnore: OTHERS,
      use: { ...devices["Desktop Chrome"], baseURL: url },
    },
    {
      name: "slice",
      testMatch: "route.e2e.ts",
      // Drawn in software, the character takes a full window below a frame a second once it is there.
      use: { ...devices["Desktop Chrome"], viewport: { width: 800, height: 500 }, baseURL: slice },
    },
    // After the world tests: building characters takes every core, and those time the load.
    {
      name: "avatar",
      testMatch: "avatar.e2e.ts",
      dependencies: ["chromium"],
      // Drawn in software, a full window leaves too little of a CI runner to build characters with.
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 800, height: 500 },
        // An action that never gets through fails by name instead of using up its test's time.
        actionTimeout: 60_000,
        baseURL: url,
      },
    },
    // A small scene lit by `environment`, served from source: the product carries no test hook.
    {
      name: "light",
      testMatch: "light.e2e.ts",
      use: { ...devices["Desktop Chrome"], baseURL: light },
    },
    // The public page around the slice, as its host would serve it; `npm run release:smoke` runs these on the package.
    // It builds the character on every page too, so it waits its turn as the avatar tests do.
    {
      name: "public",
      testMatch: "public.e2e.ts",
      dependencies: ["avatar"],
      grepInvert: /@candidate/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 800, height: 500 },
        baseURL: released,
      },
    },
    // WebKit runs locally before a release (`npm run e2e:webkit`), not in CI (docs/TEST_STRATEGY.md).
    {
      name: "webkit",
      testIgnore: OTHERS,
      use: { ...devices["Desktop Safari"], baseURL: url },
    },
    {
      name: "webkit-slice",
      testMatch: "route.e2e.ts",
      use: { ...devices["Desktop Safari"], baseURL: slice },
    },
  ],
  webServer: [
    {
      command: "npx vite --host 127.0.0.1 --port 4316 --strictPort",
      url: `${light}/e2e/light/index.html`,
      reuseExistingServer: false,
    },
    {
      command: "npm run preview -- --host 127.0.0.1 --port 4317 --strictPort",
      url,
      reuseExistingServer: false,
    },
    {
      command:
        "npm run build -- --mode slice --outDir dist-slice --emptyOutDir --logLevel warn && npm run preview -- --mode slice --outDir dist-slice --host 127.0.0.1 --port 4318 --strictPort",
      url: slice,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "npm run build:public && node release/serve.ts dist-public 4320",
      env: { RELEASE_WORLD: process.env.SLICE_WORLD ?? "../data/slice/processed/k_cite" },
      url: released,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
