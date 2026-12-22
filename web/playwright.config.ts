import { defineConfig, devices } from "@playwright/test";

const url = "http://127.0.0.1:4317";

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  forbidOnly: true,
  use: { baseURL: url },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run preview -- --host 127.0.0.1 --port 4317 --strictPort",
    url,
    reuseExistingServer: false,
  },
});
