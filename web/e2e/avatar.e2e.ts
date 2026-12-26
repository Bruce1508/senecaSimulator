import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { ProfileFrame } from "../src/profile";
import { AA, contrast } from "./a11y";

/** The character's meshes are built in a worker, slowly on a CI runner. */
const BUILD_MS = 120_000;

function errorsOf(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  return errors;
}

/** Draws twice a second at most: drawing in software without a pause leaves a CI runner no core to build with. */
const drawSeldom = (page: Page) =>
  page.addInitScript(() => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (draw) => window.setTimeout(() => frame(draw), 500);
  });

/** Opens the page and waits for the character. */
async function ready(page: Page) {
  await page.goto("/");
  await expect(page.locator("body")).toHaveAttribute("data-avatar", "ready", { timeout: BUILD_MS });
}

/** Stands on the ground with the character built. The walk takes the mouse, so only keys reach the page's buttons. */
async function walking(page: Page) {
  await ready(page);
  await page.locator("canvas").click();
  await expect(page.locator("body")).toHaveAttribute("data-mode", "walk");
}

const creator = (page: Page) => page.getByRole("dialog", { name: "Your character" });
/** A choice by its id: a closed section hides its choices from roles. */
const chosen = (panel: Locator, category: string, id: string) =>
  panel.locator(`input[name="creator-${category}"][value="${id}"]`);
/** The look on the figure: the panel says so while a new one is being made. */
const fitted = (page: Page) =>
  expect(page.locator("#creator")).not.toHaveAttribute("data-fitting", "true", {
    timeout: BUILD_MS,
  });
const saved = (page: Page) => page.evaluate(() => localStorage.getItem("seneca.appearance"));

test("the creator changes the figure at once, Done keeps the look after a reload, Cancel and Escape put the old one back", async ({
  page,
}) => {
  test.setTimeout(400_000);
  const errors = errorsOf(page);
  await drawSeldom(page);
  await ready(page);
  await page.getByRole("button", { name: "Character" }).click();
  const panel = creator(page);
  await expect(panel).toBeVisible();
  expect(await contrast(panel.locator("summary").first())).toBeGreaterThanOrEqual(AA);

  const canvas = page.locator("canvas");
  await panel.locator("summary", { hasText: "Top" }).click();
  await panel.getByRole("radio", { name: "Navy" }).first().check();
  await fitted(page);
  expect(await saved(page), "a look is saved only by Done").toBeNull();
  await panel.locator("summary", { hasText: "Hair" }).click();
  await panel.getByRole("radio", { name: "Bob" }).check();
  await fitted(page);
  await panel.getByRole("button", { name: "Done" }).click();
  await expect(panel).toBeHidden();
  await expect(canvas, "the keys go back to the page").toBeFocused();
  const kept = await saved(page);
  expect(kept).toMatch(/^1\./);

  await walking(page);
  for (const close of ["Cancel", "Escape"]) {
    await page.keyboard.press("KeyC");
    await expect(panel).toBeVisible();
    await expect(chosen(panel, "hair", "bob")).toBeChecked();
    await panel.getByRole("button", { name: "Summer term" }).click();
    await fitted(page);
    if (close === "Escape") await page.keyboard.press("Escape");
    else await panel.getByRole("button", { name: "Cancel" }).click();
    await expect(panel).toBeHidden();
    expect(await saved(page)).toBe(kept);
    await expect(page.locator("body")).toHaveAttribute("data-mode", "walk");
  }
  await page.keyboard.press("KeyC");
  await expect(chosen(panel, "top", "hoodie")).toBeChecked();

  // Done while the look is still being made, and back in before it is: the panel shows what was chosen, then settles.
  await panel.locator("summary", { hasText: "Top" }).click();
  await chosen(panel, "top", "varsity").check();
  await panel.getByRole("button", { name: "Done" }).click();
  await page.keyboard.press("KeyC");
  await expect(chosen(panel, "top", "varsity")).toBeChecked();
  await fitted(page);
  await expect(panel.getByRole("status")).toHaveText("");

  // Shortcuts of the browser are not the page's.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+KeyC");
  await expect(panel).toBeHidden();
  expect(errors).toEqual([]);
});

test("every option on the panel can be chosen by keyboard or pointer and is shown as chosen", async ({
  page,
}) => {
  test.setTimeout(600_000);
  const errors = errorsOf(page);
  await drawSeldom(page);
  await walking(page);
  await page.keyboard.press("KeyC");
  const panel = creator(page);
  await expect(panel).toBeVisible();
  const sections = panel.locator("details");
  for (let s = 0; s < (await sections.count()); s++) {
    await sections.nth(s).locator("summary").click();
    const radios = sections.nth(s).getByRole("radio");
    for (let i = 0; i < (await radios.count()); i++) {
      const radio = radios.nth(i);
      if (!(await radio.isVisible())) continue;
      await radio.check();
      await expect(radio).toBeChecked();
      // Glasses are made on the page itself, which Vitest does not see.
      if ((await radio.getAttribute("name")) === "creator-glasses") await fitted(page);
    }
    // A choice overtaken by the next is not made: that every shape can be is pieces.test.ts's to show.
    await fitted(page);
    await expect(panel.getByRole("status"), "the look could not be shown").toHaveText("");
  }
  for (const name of ["Surprise me", "Reset"]) {
    await panel.getByRole("button", { name }).click();
    await fitted(page);
    await expect(panel.getByRole("status")).toHaveText("");
  }
  await expect(chosen(panel, "top", "hoodie")).toBeChecked();
  expect(errors).toEqual([]);
});

test("V and the wheel switch between third and first person without leaving the walk", async ({
  page,
}) => {
  test.setTimeout(200_000);
  const errors = errorsOf(page);
  await walking(page);
  const canvas = page.locator("canvas");
  const settled = async () => {
    let last = await canvas.screenshot();
    let since = Date.now();
    // Two equal pictures can still be a figure coming to rest by less than a shade a frame.
    await expect
      .poll(
        async () => {
          const now = await canvas.screenshot();
          if (!now.equals(last)) since = Date.now();
          last = now;
          return Date.now() - since;
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(3500);
    return last;
  };
  const third = await settled();
  await page.keyboard.press("KeyV");
  const first = await settled();
  expect(first.equals(third)).toBe(false);
  await page.keyboard.press("KeyV");
  expect((await settled()).equals(third), "the same view again").toBe(true);
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -100);
  expect((await settled()).equals(first)).toBe(true);
  await expect(page.locator("body")).toHaveAttribute("data-mode", "walk");
  expect(errors).toEqual([]);
});

test("a character that cannot be made says so and leaves the campus walkable", async ({ page }) => {
  await page.addInitScript(() => {
    window.Worker = class {
      constructor() {
        throw new Error("no workers here");
      }
    } as unknown as typeof Worker;
  });
  await page.goto("/");
  await expect(page.locator("body")).toHaveAttribute("data-state", "playing", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Character" })).toBeHidden();
  await expect(page.locator("#status")).toContainText(
    "Your character could not be made (no workers here)",
  );
  await page.locator("canvas").click();
  await expect(page.locator("body")).toHaveAttribute("data-mode", "walk");
});

test("a character that fails as it arrives leaves the walk going", async ({ page }) => {
  await page.addInitScript(() =>
    addEventListener("DOMContentLoaded", () => document.getElementById("creator")?.remove()),
  );
  const failed = page.waitForEvent("pageerror", { timeout: BUILD_MS });
  await page.goto("/");
  expect((await failed).message).toContain("creator");
  const canvas = page.locator("canvas");
  await canvas.click();
  await expect(page.locator("body")).toHaveAttribute("data-mode", "walk");
  const before = await canvas.screenshot();
  await page.keyboard.down("KeyW");
  await expect
    .poll(async () => (await canvas.screenshot()).equals(before), "the page draws no more frames")
    .toBe(false);
  await page.keyboard.up("KeyW");
});

test("a profiled visit saves what each frame did to a file: no frame waits for a shader, and no key is named", async ({
  page,
}) => {
  test.setTimeout(200_000);
  const errors = errorsOf(page);
  await page.goto("/?profile=1");
  await expect(page.locator("body")).toHaveAttribute("data-avatar", "ready", { timeout: BUILD_MS });
  await page.getByRole("button", { name: "Record 60 s" }).click();
  await page.locator("canvas").click();
  await expect(page.getByRole("button", { name: "Recording…" })).toBeVisible();
  await page.keyboard.press("KeyW", { delay: 500 });
  await page.keyboard.press("KeyV");
  await page.keyboard.press("KeyW", { delay: 500 });
  // The first character wears no glasses, so nothing before this has drawn any.
  await page.keyboard.press("KeyC");
  await creator(page).locator("summary", { hasText: "Face" }).click();
  await chosen(creator(page), "glasses", "round").check();
  await fitted(page);
  await creator(page).getByRole("button", { name: "Done" }).click();
  await page.keyboard.press("Escape");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save profile" }).click();
  const text = await readFile(await (await download).path(), "utf8");
  expect(text).not.toMatch(/Key[A-Z]/);
  const { milestones, measures, capture, frames, worst } = JSON.parse(text) as {
    milestones: Record<string, number>;
    measures: { name: string }[];
    capture: object | null;
    frames: ProfileFrame[];
    worst: { all: object[] };
  };
  expect(Object.keys(milestones)).toEqual(
    expect.arrayContaining(["first-world-draw", "first-input", "first-draw-after-input"]),
  );
  expect(measures.map(({ name }) => name)).toEqual(
    expect.arrayContaining(["manifest", "bvh", "sky", "vegetation", "shaders", "avatar-meshes"]),
  );
  expect(capture).not.toBeNull();
  expect(worst.all).toHaveLength(10);
  expect(frames.some(({ steps, cpu_ms }) => steps > 0 && "render" in cpu_ms)).toBe(true);
  expect(
    frames.filter(({ new_programs }) => new_programs > 0),
    "a program compiled at its first draw stops the page: `compiled` in compile.ts must know it",
  ).toEqual([]);
  expect(errors).toEqual([]);
});

test("a visit without ?profile has no profile panel", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("body")).toHaveAttribute("data-state", "playing", { timeout: 30_000 });
  await expect(page.locator("#profile")).toHaveCount(0);
});

test("a second visit takes the character from the first one's store, and a damaged store is replaced", async ({
  page,
}) => {
  test.setTimeout(400_000);
  const errors = errorsOf(page);
  /** Marks what is stored, as it is or damaged: meshes made again are stored without the mark. */
  const mark = (damaged: boolean) =>
    page.evaluate(async (damaged) => {
      const cache = await caches.open("avatar-meshes");
      const [key] = await cache.keys();
      const kept = key && (await cache.match(key));
      if (!kept) throw new Error("nothing is stored");
      const bytes = damaged ? new Uint8Array([1, 2, 3]) : await kept.arrayBuffer();
      await cache.put(key, new Response(bytes, { headers: { "x-marked": "yes" } }));
    }, damaged);
  const stored = () =>
    page.evaluate(async () => {
      const cache = await caches.open("avatar-meshes");
      const [key] = await cache.keys();
      return key && ((await cache.match(key))?.headers.get("x-marked") ?? "made");
    });
  await ready(page);
  await expect.poll(stored).toBe("made");
  await mark(false);
  await ready(page);
  expect(await stored(), "the second visit made its meshes again").toBe("yes");
  await mark(true);
  await ready(page);
  await expect.poll(stored).toBe("made");
  expect(errors).toEqual([]);
});
