import { expect, type Page, test } from "@playwright/test";
import type { Manifest } from "../src/contracts";
import type { ReplayResult } from "../src/route";
import node from "./route.node.json" with { type: "json" };

/** Node (Vitest) and the browser must agree on the replayed path within 1 mm (docs/TEST_STRATEGY.md). */
const AGREE_M = 1e-3;

function errorsOf(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  return errors;
}

test("the recorded spawn→goal input reaches the K/CITE entrance through the passage, as in Node", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors = errorsOf(page);
  await page.route("**/route.json", (route) => route.fulfill({ path: "e2e/route.json" }));

  await page.goto("/?replay=route.json");

  const body = page.locator("body");
  await expect(body).toHaveAttribute("data-state", "playing", { timeout: 30_000 });
  await expect(body).toHaveAttribute("data-mode", "walk");
  const started = Date.now();
  await expect(body).toHaveAttribute("data-route", "done", { timeout: 270_000 });
  const seconds = (Date.now() - started) / 1000;
  const result = (await page.evaluate(() => window.route)) as ReplayResult;
  const manifest = (await (await page.request.get("/manifest.json")).json()) as Manifest;
  const screenshot = testInfo.outputPath("goal.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("goal", { path: screenshot, contentType: "image/png" });

  const { score } = result;
  const apart = result.checkpoints.map((p, i) => {
    const q = node.checkpoints[i] ?? [Number.NaN, Number.NaN, Number.NaN];
    return Math.max(...p.map((v, k) => Math.abs(v - (q[k] ?? Number.NaN))));
  });
  const worst = Math.max(...apart);
  console.log(`route score (browser, ${seconds.toFixed(1)} s): ${JSON.stringify(score)}`);
  console.log(`browser vs Node: ${apart.length} checkpoints, at most ${worst} m apart`);
  expect(score.pass).toBe(true);
  expect(score.start_error_m).toBeLessThanOrEqual(manifest.gameplay?.acceptance.start_error_m ?? 0);
  expect(score.endpoint_error_m).toBeLessThanOrEqual(
    manifest.gameplay?.acceptance.endpoint_error_m ?? 0,
  );
  expect(score.building_m).toBe(0);
  expect(score.construction_m).toBe(0);
  expect(score.passages).toEqual(node.passages);
  expect(score.passages.length).toBeGreaterThan(0);
  expect(result.checkpoints).toHaveLength(node.checkpoints.length);
  expect(worst).toBeLessThanOrEqual(AGREE_M);
  expect(errors).toEqual([]);
});

test("starts the player at the spawn in walk mode; W walks, Escape returns to orbit", async ({
  page,
}) => {
  const errors = errorsOf(page);
  await page.goto("/");
  const body = page.locator("body");
  await expect(body).toHaveAttribute("data-state", "playing", { timeout: 30_000 });
  await expect(body).toHaveAttribute("data-mode", "walk");
  await page.keyboard.down("KeyW");
  await page.waitForTimeout(500);
  await page.keyboard.up("KeyW");
  await expect(body).toHaveAttribute("data-mode", "walk");
  await page.keyboard.press("Escape");
  await expect(body).toHaveAttribute("data-mode", "orbit");
  expect(await page.evaluate(() => window.route)).toBeUndefined();
  expect(errors).toEqual([]);
});

test("refuses a replay that is not a recording with a visible error", async ({ page }) => {
  const errors = errorsOf(page);
  await page.route("**/bad.json", (route) => route.fulfill({ json: [{ forward: 2 }] }));
  await page.goto("/?replay=bad.json");
  await expect(page.getByRole("alert")).toContainText("replay /bad.json is not a recording");
  await expect(page.locator("body")).toHaveAttribute("data-state", "error");
  expect(errors).toEqual([]);
});
