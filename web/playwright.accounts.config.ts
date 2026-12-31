import { defineConfig, devices } from "@playwright/test";

const served = "http://127.0.0.1:4340";
const proxy = 4341;
/** The page behind the proxy, for the tests that sign in; the guest's tests open it as they always do. */
const together = {
  baseURL: "https://playseneca.test",
  ignoreHTTPSErrors: true,
  proxy: { server: `http://127.0.0.1:${proxy}` },
};
const viewport = { width: 800, height: 500 };

/**
 * The public page with accounts, against the real account server on this machine (`npm run e2e:accounts`; it needs
 * `npm --prefix api ci`). api/dev/stack.ts puts both behind https as two hosts of one site, reached through its proxy:
 * cookies, CORS and redirects are the browser's own. The guest's tests run on this build too.
 */
export default defineConfig({
  testDir: "e2e",
  forbidOnly: true,
  fullyParallel: true,
  ...(process.env.CI ? { workers: 1 } : { workers: 4 }),
  reporter: "list",
  // A CI runner draws in software and takes 15 s to open a page, and some tests open six; each wait has its own limit.
  timeout: 240_000,
  use: {
    actionTimeout: 45_000,
    contextOptions: { reducedMotion: "reduce" },
  },
  projects: [
    {
      name: "accounts",
      testMatch: "accounts.e2e.ts",
      use: { ...devices["Desktop Chrome"], viewport, ...together },
    },
    {
      name: "accounts-webkit",
      testMatch: "accounts.e2e.ts",
      use: { ...devices["Desktop Safari"], ...together },
    },
    {
      // Named as in playwright.config.ts, which stops the drawing by that name.
      name: "public",
      testMatch: "public.e2e.ts",
      grepInvert: /@candidate/,
      use: { ...devices["Desktop Chrome"], viewport, baseURL: served },
    },
  ],
  webServer: [
    {
      command:
        "npm run build:public -- --outDir ../dist-accounts && node release/serve.ts dist-accounts 4340",
      env: {
        ACCOUNTS_API: "https://api.playseneca.test",
        RELEASE_WORLD: process.env.SLICE_WORLD ?? "../data/slice/processed/k_cite",
      },
      url: served,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `node ../api/dev/stack.ts --game 4340 --proxy ${proxy}`,
      url: "https://127.0.0.1:8444/healthz",
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
