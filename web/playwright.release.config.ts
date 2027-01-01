import { defineConfig, devices } from "@playwright/test";

const live = process.env.SMOKE_URL || undefined;
const url = live ?? "http://127.0.0.1:4321";

/**
 * The checks of `npm run release:smoke`: `dist-release/` exactly as packaged, never built here, in both engines. With
 * SMOKE_URL they read the page that is served there instead, and change nothing.
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: "public.e2e.ts",
  forbidOnly: true,
  reporter: "list",
  timeout: 90_000,
  workers: 4,
  use: { baseURL: url },
  projects: [
    {
      name: "chrome",
      use: {
        ...devices["Desktop Chrome"],
        channel: "chrome",
        launchOptions: { args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] },
      },
    },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  ...(live === undefined && {
    webServer: {
      command: "node release/serve.ts dist-release 4321",
      url,
      reuseExistingServer: false,
    },
  }),
});
