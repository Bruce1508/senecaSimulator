import { expect, type Page, test } from "@playwright/test";
import type { Manifest } from "../src/contracts";
import type { ReplayResult } from "../src/route";
import { AA, contrast, tabKey } from "./a11y";
import node from "./route.node.json" with { type: "json" };

declare global {
  interface Window {
    framesLoading?: number;
  }
}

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

/** The completion card's time for `steps` steps at 60 Hz, worked out here rather than by the page's formatter. */
function clock(steps: number): string {
  const hundredths = Math.round((steps / 60) * 100);
  const seconds = String(Math.floor(hundredths / 100) % 60).padStart(2, "0");
  return `${Math.floor(hundredths / 6000)}:${seconds}.${String(hundredths % 100).padStart(2, "0")}`;
}

const metres = async (page: Page) =>
  Number.parseFloat((await page.locator("#distance").textContent()) ?? "");

/** Every manifest source is listed with its licence; the slice cites OSM (ODbL) and NRCan's TRCA lidar (OGL-Canada). */
async function expectCredits(page: Page, manifest: Manifest) {
  const credits = page.getByRole("dialog", { name: "Data sources and licences" });
  await expect(credits).toBeVisible();
  await expect(credits.locator("li")).toHaveCount(manifest.sources.length);
  for (const source of manifest.sources) {
    const item = credits.locator(`li[data-source="${source.id}"]`);
    await expect(item.locator(".licence")).toHaveText(source.licence);
    if (source.url !== undefined)
      await expect(item.getByRole("link")).toHaveAttribute("href", source.url);
  }
  for (const text of [
    "ODbL",
    "OpenStreetMap contributors",
    "OGL-Canada",
    "Open Government Licence – Canada",
    "NRCan",
    "TRCA",
  ])
    await expect(credits).toContainText(text);
  for (const text of [credits.locator(".licence").first(), credits.locator(".meta").first()])
    expect(await contrast(text)).toBeGreaterThanOrEqual(AA);
  return credits;
}

test("the recorded spawn→goal input reaches the K/CITE entrance through the passage, arriving as in Node", async ({
  page,
  browserName,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors = errorsOf(page);
  await page.route("**/route.json", (route) => route.fulfill({ path: "e2e/route.json" }));

  await page.goto("/?replay=route.json");

  const body = page.locator("body");
  await expect(body).toHaveAttribute("data-state", "playing", { timeout: 30_000 });
  // The replay runs 60 steps a frame from here, so read the HUD's distance before it walks under 100 m.
  await expect.poll(() => metres(page)).toBeGreaterThan(100);
  await expect(body).toHaveAttribute("data-mode", "walk");
  const started = Date.now();
  const manifest = (await (await page.request.get("/manifest.json")).json()) as Manifest;
  const arrival = manifest.gameplay?.arrival_m ?? Number.NaN;
  expect(arrival).toBe(2);
  const objective = page.locator("#objective");
  await expect(objective).toBeVisible();
  await expect(objective).toContainText("Walk to the CITE building");
  expect(await contrast(objective)).toBeGreaterThanOrEqual(AA);

  const card = page.getByRole("dialog", { name: "You reached the CITE building" });
  await expect(card).toBeVisible({ timeout: 270_000 });
  expect(await metres(page)).toBeLessThanOrEqual(arrival);
  await expect(card).toHaveAttribute("data-steps", String(node.arrived_step));
  await expect(card.locator("#complete-time")).toHaveText(clock(node.arrived_step));
  await expect(card).toContainText(`${node.arrived_step.toLocaleString("en")} simulation steps`);
  for (const text of [card.locator("#complete-time"), card.locator("#complete-steps")])
    expect(await contrast(text)).toBeGreaterThanOrEqual(AA);
  await expect(body).toHaveAttribute("data-route", "done", { timeout: 60_000 });
  const seconds = (Date.now() - started) / 1000;
  const result = (await page.evaluate(() => window.route)) as ReplayResult;
  const screenshot = testInfo.outputPath("goal.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("goal", { path: screenshot, contentType: "image/png" });

  const last = result.checkpoints[result.checkpoints.length - 1] ?? [Number.NaN, 0, 0];
  const goal = manifest.gameplay?.goal.position ?? [0, 0, 0];
  const left = Math.hypot(last[0] - goal[0], last[1] - goal[1], last[2] - goal[2]);
  expect(Math.abs((await metres(page)) - left)).toBeLessThanOrEqual(0.1);

  // Keyboard only: the card focuses "Keep exploring"; its Credits opens the attribution screen over it.
  await expect(card.getByRole("button", { name: "Keep exploring" })).toBeFocused();
  await page.keyboard.press(`Shift+${tabKey(browserName)}`);
  await expect(card.getByRole("button", { name: "Credits" })).toBeFocused();
  await page.keyboard.press("Enter");
  const credits = await expectCredits(page, manifest);
  const shot = testInfo.outputPath("credits.png");
  await page.screenshot({ path: shot });
  await testInfo.attach("credits", { path: shot, contentType: "image/png" });
  await expect(credits.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(credits).toBeHidden();
  await expect(card).toBeVisible();
  await page.keyboard.press(tabKey(browserName));
  await expect(card.getByRole("button", { name: "Keep exploring" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(body).toHaveAttribute("data-mode", "walk");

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

test("starts the player at the spawn in walk mode; W walks, Credits open in game, Escape returns to orbit", async ({
  page,
}) => {
  // Drawn in software on four cores, the character arrives before the clicks and each then waits for slow frames.
  test.setTimeout(120_000);
  const errors = errorsOf(page);
  await page.addInitScript(() => {
    const { clear } = WebGL2RenderingContext.prototype;
    WebGL2RenderingContext.prototype.clear = function (mask) {
      if (document.body.dataset.state === "loading" && !this.getParameter(this.FRAMEBUFFER_BINDING))
        window.framesLoading = (window.framesLoading ?? 0) + 1;
      clear.call(this, mask);
    };
  });
  await page.goto("/");
  const body = page.locator("body");
  await expect(body).toHaveAttribute("data-state", "playing", { timeout: 30_000 });
  await expect(body).toHaveAttribute("data-mode", "walk");
  const frames = await page.evaluate(() => window.framesLoading);
  expect(frames, "the spawn's view is drawn once before the game starts").toBe(1);
  const manifest = (await (await page.request.get("/manifest.json")).json()) as Manifest;
  const [sx, sy, sz] = manifest.gameplay?.spawn.position ?? [0, 0, 0];
  const [gx, gy, gz] = manifest.gameplay?.goal.position ?? [0, 0, 0];
  await expect(page.locator("#distance")).toHaveText(
    `${Math.round(Math.hypot(sx - gx, sy - gy, sz - gz))} m`,
  );
  await page.keyboard.down("KeyW");
  await page.waitForTimeout(500);
  await page.keyboard.up("KeyW");
  await expect(body).toHaveAttribute("data-mode", "walk");
  await page.getByRole("button", { name: "Credits" }).click();
  const credits = await expectCredits(page, manifest);
  await page.keyboard.press("Escape");
  await expect(credits).toBeHidden();
  await expect(body).toHaveAttribute("data-mode", "walk");
  await expect(page.getByRole("dialog", { name: "You reached the CITE building" })).toBeHidden();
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
