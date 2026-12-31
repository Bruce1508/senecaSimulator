import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { FOLLOW } from "../src/follow";
import { AA, contrast } from "./a11y";
import node from "./route.node.json" with { type: "json" };

/**
 * The public page (`--mode release`), served with its host's headers by release/serve.ts: around the fixture bake in
 * `make verify`, and around the packaged world in `npm run release:smoke`.
 */

/** A CI runner draws in software: the campus and each frame of it can take long. */
const LOAD = { timeout: 45_000 };
// CI draws in software, where one of these pages can take most of a minute before it has been used much.
test.describe.configure({ timeout: 120_000 });

/** Drawn in software, a second of walking takes minutes. `make verify` tests the page here, not the picture, so it draws nothing. */
test.beforeEach(async ({ page }, { project }) => {
  if (project.name !== "public") return;
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    gl.drawElements = gl.drawArrays = gl.drawElementsInstanced = gl.drawArraysInstanced = () => {};
  });
});

function record(page: Page) {
  const errors: string[] = [];
  const requests: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  page.on("request", (request) => requests.push(request.url()));
  return { errors, requests };
}

const ready = (page: Page) =>
  expect(page.locator("body")).toHaveAttribute("data-ready", "true", LOAD);
const metres = async (page: Page) =>
  Number.parseInt((await page.locator("#distance").textContent()) ?? "", 10);
const failure = (page: Page) => page.locator("#failed");

/** Holds back the campus's collision file until the returned function is called. */
async function holdCampus(page: Page): Promise<() => void> {
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  await page.route("**/collision.glb", async (route) => {
    await held;
    await route.continue();
  });
  return () => release();
}

async function begin(page: Page, address = "/") {
  await page.goto(address);
  await ready(page);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute("data-screen", "play");
  await expect(page.locator("#distance")).toHaveText(/\d+ m/, LOAD);
}

/** Serves the world with its start a few steps before the goal, on the recorded route. */
async function nearGoal(page: Page) {
  await page.route("**/manifest.json", async (route) => {
    const response = await route.fetch();
    const manifest = await response.json();
    const [x = 0, , z = 0] = manifest.gameplay.goal.position;
    const start = node.checkpoints.findLast(([cx = 0, , cz = 0]) => Math.hypot(cx - x, cz - z) > 4);
    manifest.gameplay.spawn.position = start;
    await route.fulfill({ response, json: manifest });
  });
}

test("title, play, pause and restart, whatever the address asks for", async ({ page }) => {
  const seen = record(page);
  await page.goto(
    "/?utm_source=linkedin&perf&profile&stop=0,20,0,0,0&view=x&replay=/no-such-route.json",
  );
  await expect(page.getByRole("heading", { name: "Seneca Simulator" })).toBeVisible();
  await ready(page);
  await expect(page.locator("body")).toHaveAttribute("data-screen", "title");
  await expect(page.locator("canvas")).toHaveCount(1);
  await page.getByRole("button", { name: "Play", exact: true }).dblclick();
  await expect(page.locator("#first-steps")).toBeVisible(LOAD);
  await expect(page.locator("#distance")).toHaveText(/\d+ m/, LOAD);
  const from = await metres(page);

  await page.keyboard.down("w");
  await expect.poll(() => metres(page), LOAD).toBeLessThan(from - 3);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const pause = page.getByRole("dialog", { name: "Paused" });
  await expect(pause).toBeVisible();
  const at = await metres(page);
  await page.waitForTimeout(600);
  expect(await metres(page), "the held key must not walk on behind the menu").toBe(at);

  await page.keyboard.up("w");
  await page.keyboard.press("Escape");
  await expect(pause).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(pause).toBeHidden();
  await page.waitForTimeout(600);
  expect(Math.abs((await metres(page)) - at), "resuming must not move the player").toBeLessThan(2);

  await page.getByRole("button", { name: "Menu" }).evaluate((menu: HTMLElement) => menu.click());
  await expect(pause).toHaveCount(1);
  await expect(page.locator("#pause-distance")).toHaveText(/\d+ m/);
  await pause.getByRole("button", { name: "Restart route" }).click();
  await expect.poll(() => metres(page), LOAD).toBe(from);
  expect(seen.errors).toEqual([]);
  const origin = new URL(page.url()).origin;
  expect(
    seen.requests.filter((url) => !/^(data|blob):/.test(url) && !url.startsWith(origin)),
  ).toEqual([]);
  expect(seen.requests.filter((url) => new URL(url).pathname.includes("no-such-route"))).toEqual(
    [],
  );
});

for (const reducedMotion of ["no-preference", "reduce"] as const)
  test(`the view ${reducedMotion === "reduce" ? "stays where it is" : "turns behind a player who walks to the side"} with motion: ${reducedMotion}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await begin(page);
    await expect(page.locator("body")).toHaveAttribute("data-avatar", "ready", LOAD);
    const lesson = (name: string) => page.locator(`#first-steps [data-lesson="${name}"]`);
    // The mouse that pressed Play holds the view for this long; a walk aside that is over sooner turns nothing.
    await page.waitForTimeout((FOLLOW.rest_s + FOLLOW.resume_s) * 1000);
    // The start faces the goal. Walked aside for 3 m, ahead is still that way only if the view has not turned.
    await page.keyboard.down("d");
    await expect(lesson("move")).toBeHidden(LOAD);
    await page.keyboard.up("d");
    const from = await metres(page);
    await page.keyboard.down("Shift");
    await page.keyboard.down("w");
    await expect(lesson("run")).toBeHidden(LOAD);
    const nearer = from - (await metres(page));
    await page.keyboard.up("w");
    if (reducedMotion === "reduce") expect(nearer).toBeGreaterThanOrEqual(3);
    else expect(nearer).toBeLessThanOrEqual(2);
    await expect(lesson("look"), "a view that turns by itself teaches no looking").toBeVisible();
  });

test("a first step leaves the view once it is used, and Controls can bring them all back", async ({
  page,
}) => {
  await begin(page);
  const lesson = (name: string) => page.locator(`#first-steps [data-lesson="${name}"]`);
  for (const name of ["move", "look", "run"]) await expect(lesson(name)).toBeVisible();
  const from = await metres(page);
  await page.keyboard.down("w");
  await expect(lesson("move")).toBeHidden(LOAD);
  expect(from - (await metres(page)), "a touch of the key is not yet a use").toBeGreaterThan(1);
  await expect(lesson("run")).toBeVisible();
  await page.keyboard.down("Shift");
  await expect(lesson("run")).toBeHidden(LOAD);
  await page.keyboard.up("Shift");
  await page.keyboard.up("w");
  await expect(lesson("look")).toBeVisible();

  await page.keyboard.press("h");
  await page.getByRole("button", { name: "Show the first steps again" }).click();
  await page.getByRole("button", { name: "Resume" }).click();
  for (const name of ["move", "look", "run"]) await expect(lesson(name)).toBeVisible(LOAD);

  await page.keyboard.press("h");
  await page
    .getByRole("dialog", { name: "Controls" })
    .getByRole("button", { name: "Close" })
    .click();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-early", "false", LOAD);
  await expect(page.locator("#first-steps"), "whoever read Controls needs no hints").toBeHidden();
});

/** The creator's panel, one of its outfits, and the wait until the figure wears what was chosen. */
function wardrobe(page: Page) {
  const creator = page.locator("#creator");
  return {
    creator,
    outfit: (name: string) => creator.getByRole("button", { name }),
    fitted: () => expect(creator).not.toHaveAttribute("data-fitting", "true", LOAD),
  };
}

test("the character can be changed from the title, which comes back", async ({ page }) => {
  const seen = record(page);
  await page.goto("/");
  await expect(page.locator("body")).toHaveAttribute("data-avatar", "ready", LOAD);
  const opener = page.locator("#title").getByRole("button", { name: "Character" });
  const { creator, outfit, fitted } = wardrobe(page);
  const saved = () => page.evaluate(() => localStorage.getItem("seneca.appearance"));

  await opener.click();
  await expect(creator).toBeVisible();
  await expect(outfit("Newnham campus")).toHaveAttribute("aria-pressed", "true");
  await outfit("Game day").click();
  await expect(outfit("Game day")).toHaveAttribute("aria-pressed", "true", LOAD);
  await fitted();
  await page.keyboard.press("Escape");
  await expect(creator).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-screen", "title");
  await expect(opener).toBeFocused();
  expect(await saved(), "a cancelled look must not be saved").toBeNull();
  await opener.click();
  await expect(outfit("Newnham campus")).toHaveAttribute("aria-pressed", "true", LOAD);
  await outfit("Game day").click();
  await expect(outfit("Game day")).toHaveAttribute("aria-pressed", "true", LOAD);
  await creator.getByRole("button", { name: "Done" }).click();
  await expect(opener).toBeFocused();
  expect(await saved()).not.toBeNull();
  await opener.click();
  await expect(outfit("Game day")).toHaveAttribute("aria-pressed", "true", LOAD);
  expect(seen.errors).toEqual([]);
});

test("the character can be changed from the pause menu, which comes back", async ({ page }) => {
  const seen = record(page);
  await page.goto("/");
  await expect(page.locator("body")).toHaveAttribute("data-avatar", "ready", LOAD);
  const { outfit, fitted } = wardrobe(page);
  await page.locator("#play").press("Space");
  await expect(page.locator("body")).toHaveAttribute("data-screen", "play");
  await expect(page.locator("#distance")).toHaveText(/\d+ m/, LOAD);
  const from = await metres(page);
  await page.keyboard.down("w");
  await expect.poll(() => metres(page), LOAD).toBeLessThan(from - 2);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.keyboard.up("w");
  const pause = page.getByRole("dialog", { name: "Paused" });
  const at = await metres(page);
  await pause.getByRole("button", { name: "Character" }).click();
  await expect(outfit("Newnham campus")).toHaveAttribute("aria-pressed", "true", LOAD);
  await outfit("Study session").click();
  await fitted();
  await page.evaluate(() => {
    const own = window as unknown as { restored: number };
    const creator = document.getElementById("creator") as HTMLDialogElement;
    const gl = WebGL2RenderingContext.prototype;
    const { drawElements } = gl;
    own.restored = 0;
    gl.drawElements = function (...given) {
      if (!creator.open && creator.dataset.fitting === undefined) own.restored++;
      drawElements.apply(this, given);
    };
  });
  await page.keyboard.press("Escape");
  await expect(pause).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { restored: number }).restored), {
      ...LOAD,
      message: "the look that was put back must be drawn behind the menu",
    })
    .toBeGreaterThan(0);
  await expect(pause.getByRole("button", { name: "Character" })).toBeFocused();
  await pause.getByRole("button", { name: "Resume" }).click();
  await page.waitForTimeout(600);
  expect(Math.abs((await metres(page)) - at), "the creator must not move the player").toBeLessThan(
    2,
  );
  expect(seen.errors).toEqual([]);
});

for (const [width, height] of [
  [640, 360],
  [320, 256],
] as const)
  test(`a window of ${width} by ${height}, as at a high zoom, still reaches every choice`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await expect(page.locator("body")).toHaveAttribute("data-avatar", "ready", LOAD);
    for (const name of ["Play", "Character", "Controls", "About & Credits"]) {
      const item = page.locator("#title").getByRole("button", { name, exact: true });
      await item.scrollIntoViewIfNeeded();
      await expect(item).toBeInViewport({ ratio: 0.99 });
    }
    await page.locator("#character-title").click();
    for (const name of ["Newnham campus", "Cancel", "Done"]) {
      const item = page.locator("#creator").getByRole("button", { name });
      await item.scrollIntoViewIfNeeded();
      await expect(item).toBeInViewport({ ratio: 0.99 });
    }
  });

test("Play pressed while loading starts the game when it is ready; Escape takes it back", async ({
  page,
}) => {
  const release = await holdCampus(page);
  await page.goto("/");
  const play = page.locator("#play");
  await play.click();
  await expect(play).toHaveText("Starting when ready…");
  await play.press("Escape");
  await expect(play).toHaveText("Play");
  await play.click();
  await expect(page.locator("#loading-text")).toHaveText(/^Downloading the campus: .* of .* MB$/);
  release();
  await expect(page.locator("body")).toHaveAttribute("data-screen", "play", LOAD);
});

test("the game waits when a dialog is open or the window is left at the moment it is ready", async ({
  page,
}) => {
  const release = await holdCampus(page);
  await page.goto("/");
  await page.locator("#play").click();
  await page.locator("#title").getByRole("button", { name: "Controls" }).click();
  release();
  await ready(page);
  await expect(page.getByRole("dialog", { name: "Controls" })).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-screen", "title");
  await expect(page.locator("#play")).toHaveText("Play");

  await page.unroute("**/collision.glb");
  const releaseAgain = await holdCampus(page);
  await page.addInitScript(() => {
    document.hasFocus = () => false;
  });
  await page.reload();
  await page.locator("#play").click();
  releaseAgain();
  await ready(page);
  await expect(page.locator("body")).toHaveAttribute("data-screen", "title");
});

test("reaching the entrance shows one card: keep exploring, then restart from it", async ({
  page,
}) => {
  const seen = record(page);
  await nearGoal(page);
  await begin(page);
  const begun = Date.now();
  await expect(page.locator("body")).toHaveAttribute("data-avatar", "ready", LOAD);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.locator("#character-open").click();
  await page.waitForTimeout(3000);
  await page.keyboard.press("Escape");
  await page.locator("#resume").click();
  const card = page.getByRole("dialog", { name: "You found the CITE entrance" });
  await page.keyboard.down("w");
  await expect(card).toBeVisible(LOAD);
  const [min = 0, s = 0] = ((await page.locator("#complete-time").textContent()) ?? "")
    .split(":")
    .map(Number);
  expect(min * 60 + s, "time in the menus must not count").toBeLessThan(
    (Date.now() - begun) / 1000 - 3,
  );
  await expect(page.locator("#complete-time")).toHaveText(/\d/);
  const time = await page.locator("#complete-time").textContent();
  await page.waitForTimeout(400);
  await expect(page.locator("dialog[open]")).toHaveCount(1);
  await page.keyboard.up("w");
  await card.getByRole("button", { name: "Keep exploring" }).click();
  // The game goes on at the dialog's close event, a moment after it is hidden, and forgets keys pressed before that.
  await page.waitForTimeout(300);
  await expect(card).toBeHidden();
  await page.keyboard.down("s");
  await expect.poll(() => metres(page), LOAD).toBeGreaterThan(4);
  await page.keyboard.up("s");
  await page.keyboard.down("w");
  await page.waitForTimeout(2500);
  await expect(card, "arriving again after Keep exploring must not open the card").toBeHidden();
  await page.keyboard.up("w");

  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const pause = page.getByRole("dialog", { name: "Paused" });
  await pause.getByRole("button", { name: "Restart route" }).click();
  await page.keyboard.down("w");
  await expect(card, "a restarted route must be able to arrive again").toBeVisible(LOAD);
  await page.keyboard.up("w");
  expect(time).not.toBeNull();
  await card.getByRole("button", { name: "Restart route" }).click();
  await expect(card).toBeHidden();
  await expect.poll(() => metres(page), LOAD).toBeGreaterThan(2);
  expect(seen.errors).toEqual([]);
});

test("without the pointer lock a drag looks around and the page says so", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLElement.prototype.requestPointerLock = () => {
      throw new Error("refused");
    };
  });
  await begin(page);
  await expect(page.locator("#drag-look")).toBeVisible();
  const from = await metres(page);
  // Half a turn: pi / 0.002 rad a pixel, in three drags.
  for (let n = 0; n < 3; n++) {
    await page.mouse.move(100, 250);
    await page.mouse.down();
    await page.mouse.move(624, 250, { steps: 8 });
    await page.mouse.up();
  }
  await page.keyboard.down("w");
  await expect.poll(() => metres(page), LOAD).toBeGreaterThan(from + 2);
  await page.keyboard.up("w");

  // Without the lock the page itself hears Escape: the key that opens the menu must not close it, nor any after it.
  const pause = page.getByRole("dialog", { name: "Paused" });
  for (let n = 0; n < 4; n++) {
    await page.keyboard.press("Escape");
    await expect(pause).toBeVisible();
  }
  // A browser may close a dialog whatever the page says: the game must then go on, not stand still without a menu.
  await pause.evaluate((menu: HTMLDialogElement) => menu.close());
  await expect(pause).toBeHidden();
  await page.waitForTimeout(300);
  // Back towards the start: a wall is near on this side.
  const at = await metres(page);
  await page.keyboard.down("s");
  await expect.poll(() => metres(page), LOAD).toBeLessThan(at - 2);
  await page.keyboard.up("s");
});

test("dialogs: Escape closes the top one only, focus returns, text has AA contrast", async ({
  page,
}) => {
  await page.goto("/");
  await ready(page);
  const opener = page.locator("#title").getByRole("button", { name: "About & Credits" });
  await opener.focus();
  await page.keyboard.press("Enter");
  const credits = page.getByRole("dialog", { name: "About & Credits" });
  await expect(credits).toBeVisible();
  await expect(credits.getByRole("link", { name: "© OpenStreetMap contributors" })).toHaveAttribute(
    "href",
    "https://www.openstreetmap.org/copyright",
  );
  await expect(credits.getByRole("link", { name: "full texts" })).toBeVisible();
  for (const text of await credits.locator("p, li, h2, h3").all())
    expect(await contrast(text)).toBeGreaterThanOrEqual(AA);
  await page.keyboard.press("Escape");
  await expect(credits).toBeHidden();
  await expect(opener).toBeFocused();
  // Safari gives a clicked button no focus of its own, and neither does a click sent straight to it.
  const controls = page.locator("#title").getByRole("button", { name: "Controls" });
  await controls.dispatchEvent("click");
  await page.keyboard.press("Escape");
  await expect(controls, "the opener has to take the focus before its dialog opens").toBeFocused();
  for (const text of await page.locator("#title :is(h1, p, button):visible").all())
    expect(await contrast(text)).toBeGreaterThanOrEqual(AA);

  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator("#distance")).toHaveText(/\d+ m/, LOAD);
  await page.keyboard.press("h");
  const help = page.getByRole("dialog", { name: "Controls" });
  await expect(help).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await expect(page.getByRole("dialog", { name: "Paused" })).toBeVisible();
});

const faults: [string, (page: Page) => Promise<unknown>, string][] = [
  [
    "a missing asset",
    (page) =>
      page.route("**/ground*.glb", (route) => route.fulfill({ status: 404, body: "not found" })),
    "A campus file is missing",
  ],
  [
    "a network that stops",
    (page) => page.route("**/manifest.json", (route) => route.abort()),
    "The download stopped",
  ],
  [
    "a page of HTML in place of an asset",
    (page) =>
      page.route("**/collision.glb", (route) =>
        route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html>" }),
      ),
    "A campus file did not match",
  ],
  [
    "a broken manifest",
    (page) => page.route("**/manifest.json", (route) => route.fulfill({ body: "{" })),
    "A campus file did not match",
  ],
  [
    "game code that does not arrive",
    (page) => page.route("**/assets/main-*.js", (route) => route.abort()),
    "The download stopped",
  ],
  [
    "a page script that does not arrive",
    (page) => page.route("**/assets/index-*.js", (route) => route.abort()),
    "The game's code did not load",
  ],
  [
    "no WebGL 2",
    (page) =>
      page.addInitScript(() => {
        HTMLCanvasElement.prototype.getContext = () => null;
      }),
    "3D graphics are not available",
  ],
  [
    "an address that is not secure",
    (page) =>
      page.addInitScript(() => Object.defineProperty(crypto, "subtle", { value: undefined })),
    "This address is not secure",
  ],
];
for (const [name, breaks, title] of faults)
  test(`${name}: the page says so, offers a retry and does not reload by itself`, async ({
    page,
  }) => {
    let loads = 0;
    page.on("load", () => loads++);
    await breaks(page);
    await page.goto("/");
    await expect(failure(page).getByRole("heading")).toHaveText(title, LOAD);
    await expect(failure(page).getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeHidden();
    await expect(failure(page)).not.toContainText(/at .*:\d+:\d+|Error:/);
    // Whatever button is still shown must do something, also when the page's own script never came.
    const report = failure(page).getByRole("button", { name: "Copy bug report" });
    if (name === "a page script that does not arrive") {
      await expect(report).toBeHidden();
      await expect(page.getByRole("button", { name: "About & Credits" })).toBeHidden();
    } else await expect(report).toBeVisible();
    await page.waitForTimeout(800);
    expect(loads).toBe(1);
  });

test("a retry after the network is back loads the game", async ({ page }) => {
  await page.route("**/manifest.json", (route) => route.abort(), { times: 1 });
  await page.goto("/");
  await expect(failure(page)).toBeVisible();
  await failure(page).getByRole("button", { name: "Try again" }).click();
  await ready(page);
});

test("a lost graphics context ends in a message, also from the creator, and never a reload loop", async ({
  page,
}) => {
  let loads = 0;
  page.on("load", () => loads++);
  await begin(page);
  await expect(page.locator("body")).toHaveAttribute("data-avatar", "ready", LOAD);
  await page.keyboard.press("c");
  await expect(page.locator("#creator")).toBeVisible();
  await page.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
    canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
  });
  await expect(failure(page).getByRole("heading")).toHaveText("The graphics were interrupted");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.waitForTimeout(800);
  await expect(page.locator("body")).toHaveAttribute("data-screen", "title");
  expect(loads).toBe(1);
});

test("a graphics context lost while the campus loads is reported, not hidden by a game that cannot draw", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const { getContext } = HTMLCanvasElement.prototype;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...asked: never) {
      const context = Reflect.apply(getContext, this, asked);
      if (context instanceof WebGL2RenderingContext) Object.assign(window, { context });
      return context;
    } as typeof getContext;
  });
  const release = await holdCampus(page);
  await page.goto("/");
  await page.waitForFunction(() => "context" in window);
  await page.evaluate(() => {
    const { context } = window as unknown as { context: WebGL2RenderingContext };
    context.getExtension("WEBGL_lose_context")?.loseContext();
  });
  release();
  await expect(failure(page).getByRole("heading")).toHaveText(
    "The graphics were interrupted",
    LOAD,
  );
  await page.waitForTimeout(3000);
  await expect(failure(page)).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-state", "error");
  await expect(page.locator("body")).not.toHaveAttribute("data-ready", "true");
});

test("without the character's worker the campus can still be walked", async ({ page }) => {
  await page.route("**/assets/worker-*.js", (route) => route.abort());
  await begin(page);
  await expect(page.locator("#status")).toHaveText(
    "Your character could not be made. You can still walk.",
    LOAD,
  );
  const from = await metres(page);
  await page.keyboard.down("w");
  await expect.poll(() => metres(page), LOAD).toBeLessThan(from - 1);
  await page.keyboard.up("w");
});

test("blocked storage does not stop the game", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get: () => {
        throw new DOMException("denied", "SecurityError");
      },
    }),
  );
  const seen = record(page);
  await begin(page);
  expect(seen.errors).toEqual([]);
});

test("the report and the link are copied, or shown selected without a clipboard", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
    }),
  );
  await page.goto("/?utm_source=linkedin");
  await page.locator("#title").getByRole("button", { name: "About & Credits" }).click();
  await page
    .getByRole("dialog", { name: "About & Credits" })
    .getByRole("button", { name: "Copy bug report" })
    .click();
  const box = page.locator("#copy-text");
  await expect(box).toHaveValue(
    /^Seneca Simulator bug report\nVersion: alpha [0-9a-f]{8} · world /,
  );
  expect(await box.inputValue()).not.toContain("utm_source");
  expect(
    await box.evaluate((area: HTMLTextAreaElement) => area.selectionEnd - area.selectionStart),
  ).toBeGreaterThan(50);
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    screen: { width: 390, height: 844 },
  });

  test("the page offers itself to a computer and downloads no game until asked", async ({
    page,
  }) => {
    const seen = record(page);
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();
    await expect(page.locator("#play")).toBeHidden();
    await page.waitForLoadState("networkidle");
    expect(seen.requests.filter((url) => /\.glb|\.bin|manifest|main-/.test(url))).toEqual([]);
    const { scroll, client } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(scroll).toBe(client);
    await page.getByRole("button", { name: /^Load it here anyway/ }).click();
    await expect(page.locator("#play")).toBeFocused();
    await ready(page);
  });
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the page still says what it is and what it needs", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Seneca Simulator" })).toBeVisible();
    await expect(page.getByText("The game needs JavaScript.")).toBeVisible();
    await expect(page.locator("#play")).toBeHidden();
  });
});

test("a missing address answers 404 with a way back", async ({ page }) => {
  const missing = await page.goto("/no/such/page");
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole("link", { name: "Go to Seneca Simulator" })).toHaveAttribute(
    "href",
    "/",
  );
  expect((await page.request.get("/ground.glb")).status()).toBe(404);
});

test("every file has its type, a policy, and a cache rule that suits it", async ({ page }) => {
  const at = async (path: string) => (await page.request.get(path)).headers();
  const home = await page.request.get("/");
  expect(home.headers()["content-security-policy"]).toContain("default-src 'none'");
  expect(home.headers()["cache-control"]).toContain("must-revalidate");
  const { assets } = await (await page.request.get("/manifest.json")).json();
  expect((await at("/manifest.json"))["content-type"]).toBe("application/json");
  for (const { uri } of assets) {
    const headers = await at(`/${uri}`);
    expect(headers["content-type"], uri).toMatch(
      /^(model\/gltf-binary|application\/octet-stream)$/,
    );
    expect(headers["cache-control"], uri).toContain("must-revalidate");
  }
  const script = /src="\.\/(assets\/index-[^"]+\.js)"/.exec(await home.text())?.[1];
  const headers = await at(`/${script}`);
  expect(headers["content-type"]).toMatch(/^(text|application)\/javascript/);
  expect(headers["cache-control"]).toContain("immutable");
});

test("@candidate the whole route can be walked from the start to the entrance", async ({
  page,
}) => {
  test.setTimeout(170_000);
  const seen = record(page);
  // Animation frames run here on a made-up 60 Hz clock, so the recorded keys and turns meet the steps they were made for.
  await page.addInitScript(() => {
    const own = window as unknown as { next?: FrameRequestCallback };
    window.requestAnimationFrame = (callback) => {
      own.next = callback;
      return 1;
    };
  });
  await page.goto("/");
  const drain = page.evaluate(async () => {
    const own = window as unknown as { next?: FrameRequestCallback };
    while (document.body.dataset.avatar !== "ready") {
      own.next?.(1000);
      await new Promise((done) => setTimeout(done, 20));
    }
  });
  await drain;
  await page.locator("#play").click();
  const inputs = readFileSync(new URL("./route.json", import.meta.url), "utf8");
  const walked = await page.evaluate(async (recorded) => {
    interface Frame {
      forward: number;
      run: boolean;
      yaw: number;
    }
    const own = window as unknown as { next?: FrameRequestCallback };
    const canvas = document.querySelector("canvas");
    const key = (type: string, code: string) =>
      window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
    const down = new Set<string>();
    const hold = (code: string, on: boolean) => {
      if (on === down.has(code)) return;
      key(on ? "keydown" : "keyup", code);
      if (on) down.add(code);
      else down.delete(code);
    };
    const distances: string[] = [];
    let yaw = 0;
    let turned = 0;
    let steps = 0;
    for (const { forward, run, yaw: turn } of JSON.parse(recorded) as Frame[]) {
      hold("KeyW", forward === 1);
      hold("ShiftLeft", run);
      yaw += turn;
      const px = Math.round(-yaw / 0.002) - turned;
      turned += px;
      if (px !== 0) {
        const move = { movementX: px, movementY: 0, buttons: 1, bubbles: true };
        // The game listens to one or the other, by whether it has the pointer lock.
        if (document.pointerLockElement === null)
          canvas?.dispatchEvent(new PointerEvent("pointermove", move));
        else document.dispatchEvent(new MouseEvent("mousemove", move));
      }
      own.next?.(1000 + (++steps * 1000) / 60);
      if (steps % 200 === 0) distances.push(document.getElementById("distance")?.textContent ?? "");
      if (steps % 10 === 0) await new Promise((done) => setTimeout(done, 0));
      if (document.querySelector("#complete[open]") !== null) break;
    }
    return { distances, steps, time: document.getElementById("complete-time")?.textContent };
  }, inputs);
  console.log(`route: ${walked.steps} steps, ${walked.time}, ${walked.distances.join(", ")}`);
  await expect(page.getByRole("dialog", { name: "You found the CITE entrance" })).toBeVisible();
  expect(seen.errors).toEqual([]);
});
