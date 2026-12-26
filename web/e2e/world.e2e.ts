import { expect, type Page, test } from "@playwright/test";
import type { Manifest } from "../src/contracts";
import { AA, contrast, tabKey } from "./a11y";

/** Waits for the world: a CI runner draws in software and can need longer for it than the 5 s an assertion waits. */
const loaded = (page: Page) =>
  expect(page.locator("body")).toHaveAttribute("data-state", "playing", { timeout: 30_000 });

/** The character never arrives: halfway through a test it would change the view, and slow every frame drawn in software. */
const alone = (page: Page) =>
  page.addInitScript(() => {
    window.Worker = class extends EventTarget {
      postMessage() {}
      terminate() {}
    } as unknown as typeof Worker;
  });

const BUDGET_MS = 5000;

declare global {
  interface Window {
    draws?: number;
  }
}

function record(page: Page) {
  const errors: string[] = [];
  const glbs: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  page.on("request", (request) => {
    if (request.url().endsWith(".glb")) glbs.push(request.url());
  });
  return { errors, glbs };
}

test("loads the manifest and its GLBs, playable within 5 s on 50 Mbit/s", async ({
  page,
  browserName,
}, testInfo) => {
  const seen = record(page);
  // Only Chromium can throttle the network (CDP); elsewhere the load time is unthrottled.
  const throttled = browserName === "chromium";
  if (throttled) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 20,
      downloadThroughput: 50e6 / 8,
      uploadThroughput: 10e6 / 8,
    });
  }

  const response = await page.goto("/");

  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle("Seneca Simulator");
  await loaded(page);
  const playable = await page.evaluate(
    () => performance.getEntriesByName("playable")[0]?.startTime ?? -1,
  );
  const screenshot = testInfo.outputPath("world.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("world", { path: screenshot, contentType: "image/png" });
  const network = throttled ? "50 Mbit/s, 20 ms latency" : "unthrottled";
  console.log(`time to playable: ${playable.toFixed(1)} ms (${network})`);
  expect(seen.glbs.length).toBeGreaterThan(0);
  expect(Number(await page.locator("body").getAttribute("data-triangles"))).toBeGreaterThan(0);
  expect(playable).toBeGreaterThan(0);
  expect(playable).toBeLessThanOrEqual(BUDGET_MS);
  expect(seen.errors).toEqual([]);
});

const FOREIGN_FRAME = {
  crs: "EPSG:3857",
  vertical: "CGVD2013",
  origin: [317000, 4850700, 160],
  axes: "x=E,y=up,z=-N",
};

const refusals: [string, string, (body: Buffer) => string | Buffer, string][] = [
  [
    "schema major 2",
    "manifest.json",
    (b) => withJson(b, { schema: "2.0.0" }),
    'not a valid schema 1 manifest (schema "2.0.0")',
  ],
  [
    "another frame",
    "manifest.json",
    (b) => withJson(b, { frame: FOREIGN_FRAME }),
    "not a valid schema 1 manifest",
  ],
  [
    "an edited terrain.glb",
    "terrain.glb",
    (b) => {
      b.set([(b.at(-1) ?? 0) ^ 0xff], b.length - 1);
      return b;
    },
    "terrain.glb is not the file manifest.json lists",
  ],
  [
    "an edited collision.glb",
    "collision.glb",
    (b) => {
      b.set([(b.at(-1) ?? 0) ^ 0xff], b.length - 1);
      return b;
    },
    "collision.glb is not the file manifest.json lists",
  ],
  [
    "an edited trees.bin",
    "trees.bin",
    (b) => {
      b.set([(b.at(-1) ?? 0) ^ 0xff], b.length - 1);
      return b;
    },
    "trees.bin is not the file manifest.json lists",
  ],
  [
    "a manifest without a collision asset",
    "manifest.json",
    (b) => {
      const manifest = JSON.parse(new TextDecoder().decode(b));
      return withJson(b, {
        assets: manifest.assets.filter((a: { role: string }) => a.role !== "collision"),
      });
    },
    "manifest.json lists no collision asset",
  ],
];

function withJson(body: Uint8Array, change: object): string {
  return JSON.stringify({ ...JSON.parse(new TextDecoder().decode(body)), ...change });
}

for (const [name, file, edit, message] of refusals) {
  test(`refuses ${name} with a visible error`, async ({ page }) => {
    const seen = record(page);
    await page.route(`**/${file}`, async (route) => {
      const response = await route.fetch();
      const contentType = response.headers()["content-type"];
      await route.fulfill({
        status: response.status(),
        contentType,
        body: edit(await response.body()),
      });
    });

    await page.goto("/");

    await expect(page.getByRole("alert")).toContainText(message);
    await expect(page.locator("body")).toHaveAttribute("data-state", "error");
    await expect(page.locator("canvas")).toHaveCount(0);
    if (file === "manifest.json") expect(seen.glbs).toEqual([]);
    expect(seen.errors).toEqual([]);
  });
}

const environments: [string, string, string, string[]][] = [
  [
    "no WebGL",
    "HTMLCanvasElement.prototype.getContext = () => null;",
    "Error creating WebGL context",
    ["console.error: THREE.WebGLRenderer: THREE.WebGLRenderer: Error creating WebGL context."],
  ],
  [
    "no secure context",
    "Object.defineProperty(crypto, 'subtle', { value: undefined });",
    "the GLB sha256 check needs a secure context",
    [],
  ],
];

for (const [name, script, message, expectedErrors] of environments) {
  test(`shows a visible error with ${name}`, async ({ page }) => {
    const seen = record(page);
    await page.addInitScript(script);

    await page.goto("/");

    await expect(page.getByRole("alert")).toContainText(message);
    await expect(page.locator("body")).toHaveAttribute("data-state", "error");
    expect(seen.errors).toEqual(expectedErrors);
  });
}

test("a click on the ground walks from there, W walks the view, Escape returns to orbit", async ({
  page,
}) => {
  const seen = record(page);
  const body = page.locator("body");
  const canvas = page.locator("canvas");
  const settled = async () => {
    let last = await canvas.screenshot();
    await expect
      .poll(async () => {
        const now = await canvas.screenshot();
        const same = now.equals(last);
        last = now;
        return same;
      })
      .toBe(true);
    return last;
  };

  await alone(page);
  await page.goto("/");
  await loaded(page);
  await expect(body).toHaveAttribute("data-mode", "orbit");
  const orbit = await settled();
  await canvas.click();
  await expect(body).toHaveAttribute("data-mode", "walk");
  const before = await settled();
  expect(before.equals(orbit), "the view must move down to the player's eye").toBe(false);

  await page.keyboard.down("KeyW");
  await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(false);
  await page.keyboard.up("KeyW");
  const walked = await settled();
  expect(walked.equals(before)).toBe(false);

  await page.keyboard.press("Escape");
  await expect(body).toHaveAttribute("data-mode", "orbit");
  expect(seen.errors).toEqual([]);
});

test("the plants sway while the walker stands still, unless the visitor prefers reduced motion", async ({
  page,
}) => {
  const seen = record(page);
  const body = page.locator("body");
  const canvas = page.locator("canvas");
  await alone(page);
  await page.addInitScript(() => {
    const { drawElements } = WebGL2RenderingContext.prototype;
    WebGL2RenderingContext.prototype.drawElements = function (...args) {
      window.draws = (window.draws ?? 0) + 1;
      drawElements.apply(this, args);
    };
  });
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    await page.emulateMedia({ reducedMotion });
    await page.goto("/");
    await loaded(page);
    await canvas.click();
    await expect(body).toHaveAttribute("data-mode", "walk");
    const drawn = () =>
      page.evaluate(async () => {
        const before = window.draws ?? 0;
        for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame);
        return (window.draws ?? 0) - before;
      });
    // The walker first settles on the ground, which draws too: in software ten such frames can take seconds.
    if (reducedMotion === "reduce") await expect.poll(drawn, { timeout: 30_000 }).toBe(0);
    else for (let i = 0; i < 5; i++) expect(await drawn()).toBeGreaterThan(0);
  }
  expect(seen.errors).toEqual([]);
});

test("walk mode is drawn when it is announced, before the loop's next frame", async ({ page }) => {
  const seen = record(page);
  const body = page.locator("body");
  const canvas = page.locator("canvas");
  await page.goto("/");
  await loaded(page);
  const orbit = await canvas.screenshot();
  // No frame callback runs from here, so only the click's own draw can change the canvas.
  await page.evaluate(() => {
    window.requestAnimationFrame = () => 0;
  });
  await canvas.click();
  await expect(body).toHaveAttribute("data-mode", "walk");
  expect((await canvas.screenshot()).equals(orbit)).toBe(false);
  expect(seen.errors).toEqual([]);
});

test("a key that lands on a closed dialog's button still reaches the player", async ({ page }) => {
  const seen = record(page);
  const body = page.locator("body");
  await page.goto("/");
  await loaded(page);
  await page.locator("canvas").click();
  await expect(body).toHaveAttribute("data-mode", "walk");
  // WebKit can leave focus on a closed dialog's button, so the next key has it as its target.
  await page.locator("#credits button").dispatchEvent("keydown", { code: "Escape" });
  await expect(body).toHaveAttribute("data-mode", "orbit");
  expect(seen.errors).toEqual([]);
});

test("a click on the sky stays in orbit mode", async ({ page }) => {
  const seen = record(page);
  const body = page.locator("body");
  await page.goto("/");
  await loaded(page);
  await page.locator("canvas").click({ position: { x: 400, y: 5 } });
  await expect(body).toHaveAttribute("data-mode", "orbit");
  expect(seen.errors).toEqual([]);
});

test("a measured camera stays put on a click and publishes the frames it timed", async ({
  page,
}) => {
  // It draws 330 frames, in software on a CI runner: small ones, as it counts them and looks at none.
  test.slow();
  await page.setViewportSize({ width: 480, height: 270 });
  const seen = record(page);
  const body = page.locator("body");
  await page.goto("/?perf&stop=0,30,0,0,-1.2");
  await loaded(page);
  await page.locator("canvas").click();
  await expect(
    body,
    "a click on the ground started a walk that the timing never steps",
  ).toHaveAttribute("data-mode", "stop");
  await expect(body).toHaveAttribute("data-stop", "done", { timeout: 120_000 });
  const run = await page.evaluate(() => window.perfStop);
  expect(run?.frame_ms).toHaveLength(300);
  expect(run?.gpu_ms).toHaveLength(300);
  expect(seen.errors).toEqual([]);
});

test("an orbit drag stays in orbit mode", async ({ page }) => {
  const seen = record(page);
  const body = page.locator("body");
  await page.goto("/");
  await loaded(page);
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(520, 340, { steps: 8 });
  await page.mouse.up();
  await expect(body).toHaveAttribute("data-mode", "orbit");
  expect(seen.errors).toEqual([]);
});

test("the contrast helper measures known pairs, over an opaque and over a fixed translucent panel", async ({
  page,
}) => {
  await page.setContent(`<div style="background:#fff">
    <p id="same" style="color:#fff">x</p><p id="black" style="color:#000">x</p></div>
    <p id="panel" style="position:fixed;color:#000;background:#ffffff40">x</p>`);
  expect(await contrast(page.locator("#same"))).toBeCloseTo(1, 5);
  expect(await contrast(page.locator("#black"))).toBeCloseTo(21, 5);
  const overBlack = await contrast(page.locator("#panel"));
  expect(overBlack).toBeGreaterThan(1);
  expect(overBlack).toBeLessThan(AA);
});

test("Credits are reachable by keyboard and list every manifest source; no objective without gameplay", async ({
  page,
  browserName,
}) => {
  const seen = record(page);
  await page.goto("/");
  await loaded(page);
  const manifest = (await (await page.request.get("/manifest.json")).json()) as Manifest;
  await expect(page.locator("#objective")).toBeHidden();
  const open = page.getByRole("button", { name: "Credits" });
  await page.keyboard.press(tabKey(browserName));
  await expect(open).toBeFocused();
  await expect(page.locator("#controls")).toContainText("WASD or arrow keys walk");
  for (const text of [open, page.locator("#status"), page.locator("#controls")])
    expect(await contrast(text)).toBeGreaterThanOrEqual(AA);
  await page.keyboard.press("Enter");
  const credits = page.getByRole("dialog", { name: "Data sources and licences" });
  await expect(credits).toBeVisible();
  await expect(credits.getByRole("button", { name: "Close" })).toBeFocused();
  await expect(credits.locator("li")).toHaveCount(manifest.sources.length);
  for (const source of manifest.sources)
    await expect(credits.locator(`li[data-source="${source.id}"] .licence`)).toHaveText(
      source.licence,
    );
  await expect(credits).toContainText("CC0-1.0");
  expect(await contrast(credits.locator(".licence").first())).toBeGreaterThanOrEqual(AA);
  await page.keyboard.press("Escape");
  await expect(credits).toBeHidden();
  await expect(open).toBeFocused();
  expect(seen.errors).toEqual([]);
});
