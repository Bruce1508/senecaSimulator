import { expect, type Page, test } from "@playwright/test";
import type { LightReadings } from "./light/probe";

const luminance = ([r, g, b]: readonly [number, number, number]) => 0.21 * r + 0.72 * g + 0.07 * b;

async function readings(page: Page, tolerated?: string): Promise<LightReadings> {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (tolerated !== undefined && message.text().includes(tolerated)) return;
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

test("shade shows where light comes from: the sky above, and its bright side towards the sun", async ({
  page,
}) => {
  const { shade, lit } = await readings(page);
  expect(luminance(shade.up)).toBeLessThan(0.75 * luminance(lit));
  expect(luminance(shade.up)).toBeGreaterThan(luminance(shade.down) + 8);
  expect(luminance(shade.sunward)).toBeGreaterThan(luminance(shade.leeward) + 4);
});

test("the sky that lights the scene has no sun in it: that is the sun lamp's to give", async ({
  page,
}) => {
  // The halo around the sun reads about 243; its disc in the capture reads 254.
  expect(luminance((await readings(page)).mirror)).toBeLessThan(249);
});

test("at most 1 % of the sky is burnt white, the sun apart", async ({ page }) => {
  expect((await readings(page)).sky_clipped).toBeLessThanOrEqual(0.01);
});

function expectHazeOfSky({ haze }: LightReadings): void {
  for (const { wall, sky } of haze)
    for (const c of [0, 1, 2] as const) expect(Math.abs(wall[c] - sky[c])).toBeLessThanOrEqual(8);
}

test("what the fog hides takes the colour of the sky behind it, towards the sun and away", async ({
  page,
}) => {
  expectHazeOfSky(await readings(page));
});

test("fog keeps the sky's colour on a GPU that draws half floats but not full ones", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const context = WebGL2RenderingContext.prototype;
    const get = context.getExtension;
    context.getExtension = function (this: WebGL2RenderingContext, name: string) {
      return name === "EXT_color_buffer_float" ? null : Reflect.apply(get, this, [name]);
    } as typeof get;
  });
  expectHazeOfSky(await readings(page, "EXT_color_buffer_float extension not supported"));
});

test("only the drawn sky and the light made from it stay in GPU memory: the capture between them is freed with its render target", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const context = WebGL2RenderingContext.prototype;
    const faces = new Map<WebGLTexture, number>();
    Object.assign(window, { cubeFaces: () => [...faces.values()] });
    const { texImage2D, deleteTexture } = context;
    context.texImage2D = function (this: WebGL2RenderingContext, ...args: unknown[]) {
      const texture = this.getParameter(this.TEXTURE_BINDING_CUBE_MAP) as WebGLTexture | null;
      const [face, mip, , width] = args.map(Number);
      // three also binds an empty cube of 1 px.
      if (
        face === this.TEXTURE_CUBE_MAP_POSITIVE_X &&
        mip === 0 &&
        texture !== null &&
        Number(width) > 1
      )
        faces.set(texture, Number(width));
      Reflect.apply(texImage2D, this, args);
    } as typeof texImage2D;
    context.deleteTexture = function (texture) {
      if (texture !== null) faces.delete(texture);
      deleteTexture.call(this, texture);
    };
  });
  await readings(page);
  const live = await page.evaluate(() =>
    (window as unknown as { cubeFaces: () => number[] }).cubeFaces(),
  );
  expect(live).toEqual([512, 256]);
});
