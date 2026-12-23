import { expect, type Page, test } from "@playwright/test";
import type { LightReadings } from "./light/probe";

const luminance = ([r, g, b]: readonly [number, number, number]) => 0.21 * r + 0.72 * g + 0.07 * b;

async function readings(page: Page): Promise<LightReadings> {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    // Every error, and three's warnings: the GPU driver warns about the ReadPixels this page is made of.
    if (message.type() === "error" || message.text().startsWith("THREE."))
      errors.push(message.text());
  });
  await page.goto("/e2e/light/index.html");
  await expect(page.locator("body")).toHaveAttribute("data-light", "done");
  // three reports a shader that does not compile, and one that warns, on the console.
  expect(errors).toEqual([]);
  const light = await page.evaluate(() => window.light);
  if (light === undefined) throw new Error("the light page published no readings");
  return light;
}

test("a post shades the ground as much in the near map, across the join and in the far map", async ({
  page,
}) => {
  const { lit, post_shadows } = await readings(page);
  const shade = post_shadows.map(luminance);
  for (const value of shade) expect(value).toBeLessThan(0.75 * luminance(lit));
  expect(Math.max(...shade) - Math.min(...shade)).toBeLessThan(6);
});

test("the near map shades what is near the view and follows it, and the far map is drawn once", async ({
  page,
}) => {
  const { lit, late_shadows } = await readings(page);
  expect(luminance(late_shadows.near), "the near map is not used, or not redrawn").toBeLessThan(
    0.75 * luminance(lit),
  );
  expect(luminance(late_shadows.far), "the far map was drawn again").toBeCloseTo(luminance(lit), 0);
});
