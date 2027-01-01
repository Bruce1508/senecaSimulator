import {
  type Browser,
  type BrowserContext,
  test as base,
  expect,
  type Locator,
  type Page,
  request,
} from "@playwright/test";
import { AA, contrast, tabKey } from "./a11y";

/**
 * Accounts from the player's side, over https against the real account server (playwright.accounts.config.ts). Each
 * device is a browser context of its own: nothing is shared between two but the server.
 */

const LOAD = { timeout: 45_000 };
const API = "https://api.playseneca.test";
/** The same server without the proxy, through which Playwright's own requests now and then hang up on themselves. */
const DIRECT = "https://127.0.0.1:8444";
const LOOK = {
  campus: "Newnham campus",
  game: "Game day",
  study: "Study session",
  summer: "Summer term",
};

let people = 0;
/** Somebody no other test signs in as. */
const somebody = (name: string) => `${name}${process.pid}x${people++}`;

class Device {
  readonly errors: string[] = [];
  readonly requests: string[] = [];
  /** Addresses that a test takes away. */
  readonly lost = [API];
  constructor(
    readonly context: BrowserContext,
    readonly page: Page,
  ) {
    context.on("request", (request) => this.requests.push(request.url()));
    context.on("page", (opened) => this.watch(opened));
    this.watch(page);
  }
  watch(page: Page): void {
    page.on("pageerror", (error) => this.errors.push(`pageerror: ${error.message}`));
    page.on("console", (message) => {
      // The browser logs every refusal and lost connection itself; the tests look at what the page made of them.
      const refused =
        this.lost.some((address) => message.location().url.startsWith(address)) &&
        message.text().startsWith("Failed to load resource");
      if (message.type() === "error" && !refused)
        this.errors.push(`console.error: ${message.text()}`);
    });
  }

  async open(): Promise<void> {
    await this.page.goto("/");
    await this.arrived();
  }
  async arrived(): Promise<void> {
    const body = this.page.locator("body");
    await expect(body).toHaveAttribute("data-ready", "true", LOAD);
    await expect(body).toHaveAttribute("data-avatar", "ready", LOAD);
  }
  /** The account line of the screen in front. */
  line(screen = "#title"): { open: Locator; state: Locator; again: Locator } {
    const line = this.page.locator(`${screen} .account`);
    return {
      open: line.locator('[data-account="open"]'),
      state: line.getByRole("status"),
      again: line.locator('[data-account="again"]'),
    };
  }
  get dialog(): Locator {
    return this.page.locator("#account");
  }
  button(name: string | RegExp): Locator {
    return this.dialog.getByRole("button", { name, exact: true });
  }
  /** What the creator says the figure wears. */
  async wears(outfit: string, screen = "#title"): Promise<void> {
    await this.page.locator(screen).getByRole("button", { name: "Character" }).click();
    const creator = this.page.locator("#creator");
    await expect(creator.getByRole("button", { name: outfit })).toHaveAttribute(
      "aria-pressed",
      "true",
      LOAD,
    );
    await creator.getByRole("button", { name: "Cancel" }).click();
  }
  async dress(outfit: string, screen = "#title"): Promise<void> {
    await this.page.locator(screen).getByRole("button", { name: "Character" }).click();
    const creator = this.page.locator("#creator");
    await creator.getByRole("button", { name: outfit }).click();
    await creator.getByRole("button", { name: "Done" }).click();
    await expect(creator).toBeHidden();
  }
  /** Signs in from the title, in this tab, and comes back to it. */
  async signIn(who: string): Promise<void> {
    await this.line().open.click();
    await this.dialog.getByRole("link", { name: "Continue with Google" }).click();
    await choose(this.page, who);
    await expect(this.page).toHaveURL("https://playseneca.test/", LOAD);
    await expect(this.line().open).toContainText("Account:", LOAD);
    await this.arrived();
  }
  /** The account as the server has it, asked with this browser's own cookie. */
  async account(): Promise<{ signedIn: boolean; appearanceCode?: string | null }> {
    const cookies = await this.context.cookies(API);
    const cookie = cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
    const asked = await request.newContext({ ignoreHTTPSErrors: true, proxy: undefined });
    try {
      return await (await asked.get(`${DIRECT}/v1/session`, { headers: { cookie } })).json();
    } finally {
      await asked.dispose();
    }
  }
  guest(): Promise<string | null> {
    return this.page.evaluate(() => localStorage.getItem("seneca.appearance"));
  }
}

/** Chooses somebody at the pretend provider. */
async function choose(page: Page, who: string): Promise<void> {
  await expect(page.getByRole("heading", { name: "Pretend provider" })).toBeVisible(LOAD);
  await page.goto(`${page.url()}&as=${who}`);
}

/** Drawn in software a second of the game takes minutes, and these tests look at the page around it. */
async function device(browser: Browser, options: Parameters<Browser["newContext"]>[0] = {}) {
  const context = await browser.newContext(options);
  await context.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    gl.drawElements = gl.drawArrays = gl.drawElementsInstanced = gl.drawArraysInstanced = () => {};
  });
  return new Device(context, await context.newPage());
}

/** `one` is a device; `another()` gives more, all closed at the end, none with an error in its console. */
const test = base.extend<{ another: () => Promise<Device>; one: Device }>({
  another: async ({ browser }, use) => {
    const devices: Device[] = [];
    await use(async () => {
      const made = await device(browser);
      devices.push(made);
      return made;
    });
    for (const { context, errors } of devices) {
      expect(errors).toEqual([]);
      await context.close();
    }
  },
  one: async ({ another }, use) => use(await another()),
});

test("a guest plays with one click, and neither asks for nor downloads anything of accounts", async ({
  one,
}) => {
  await one.open();
  await one.dress(LOOK.game);
  await expect(one.line().state).toHaveText("Saved in this browser.");
  await expect(one.line().open).toHaveText("Sync across devices");
  await one.page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(one.page.locator("body")).toHaveAttribute("data-screen", "play");
  await expect(one.page.locator("#distance")).toHaveText(/\d+ m/, LOAD);
  await one.page.reload();
  await one.arrived();
  await one.wears(LOOK.game);
  const beyond = one.requests.filter(
    (url) => /panel|google/.test(url) || !/^(data|blob):|^https:\/\/playseneca\.test\//.test(url),
  );
  expect(beyond).toEqual([]);
});

test("a guest's character goes to the account on yes, and to a second device", async ({
  one,
  another,
}) => {
  const who = somebody("ada");
  await one.open();
  await one.dress(LOOK.game);
  await one.signIn(who);
  await expect(
    one.page.getByRole("dialog", { name: "Save this character to your account?" }),
  ).toBeVisible(LOAD);
  await expect(one.dialog).toContainText("Navy varsity");
  expect((await one.account()).appearanceCode).toBeNull();
  await one.button("Save to account").click();
  await expect(one.dialog.getByRole("status").first()).toHaveText("Saved to account");
  await one.button("Close").click();

  const two = await another();
  await two.open();
  await two.wears(LOOK.campus);
  await two.signIn(who);
  await expect(two.line().state).toHaveText("Saved to account");
  await expect(two.dialog).toBeHidden();
  await two.wears(LOOK.game);
  expect(await two.guest(), "an account's look must not become this browser's guest").toBeNull();
});

test("two devices: the second edit over a look it has not seen waits for a choice", async ({
  one,
  another,
}) => {
  const who = somebody("ada");
  const two = await another();
  for (const each of [one, two]) {
    await each.open();
    await each.signIn(who);
  }
  await one.dress(LOOK.game);
  await expect(one.line().state).toHaveText("Saved to account");
  const theirs = (await one.account()).appearanceCode;

  await two.dress(LOOK.study);
  const question = two.page.getByRole("dialog", { name: "Which character do you want to keep?" });
  await expect(question).toBeVisible();
  expect((await two.account()).appearanceCode).toBe(theirs);
  await two.button("Keep my edit").click();
  await expect(two.dialog.getByRole("heading")).toHaveText("Replace your account's character?");
  expect((await two.account()).appearanceCode, "replacing asks once more").toBe(theirs);
  const goes = two.dialog.getByRole("figure").first();
  const shown = (await goes.textContent()) ?? "";
  await one.dress(LOOK.summer);
  await expect(one.line().state).toHaveText("Saved to account");
  const newest = (await one.account()).appearanceCode;
  await two.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(goes, "the question is about the look the account has now").not.toHaveText(shown);
  await two.button("Replace it").click();
  await expect.poll(async () => (await two.account()).appearanceCode).not.toBe(newest);

  await one.dress(LOOK.game);
  await one.button("Use account version").click();
  await expect(one.dialog.getByRole("status").first()).toHaveText("Saved to account");
  await one.button("Close").click();
  await one.wears(LOOK.study);
});

test("signing in from the pause menu opens another tab, and the run waits where it was", async ({
  one,
}) => {
  const { page, context } = one;
  await one.open();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator("#distance")).toHaveText(/\d+ m/, LOAD);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const pause = page.getByRole("dialog", { name: "Paused" });
  await expect(pause).toBeVisible();
  const at = await page.locator("#pause-distance").textContent();
  await one.line("#pause").open.click();
  const opened = context.waitForEvent("page");
  await one.dialog.getByRole("link", { name: "Continue with Google" }).click();
  const other = await opened;
  await expect(one.dialog.getByRole("heading")).toHaveText("Finish in the other tab");
  await one.button("Check sign-in").click();
  await expect(one.dialog.getByRole("status")).toHaveText("Not signed in yet.");
  await choose(other, somebody("ada"));
  await expect(other.getByRole("heading")).toHaveText("You are signed in", LOAD);
  await other.close();
  await expect(one.line("#pause").open).toContainText("Account:", LOAD);
  await page.keyboard.press("Escape");
  await expect(one.dialog).toBeHidden();
  await expect(pause).toBeVisible();
  await expect(page.locator("#pause-distance")).toHaveText(at ?? "");

  await context.route(`${API}/**`, (route) => route.abort());
  await one.dress(LOOK.study, "#pause");
  await expect(one.line("#pause").state).toHaveText("Unsynced changes on this tab");
  await expect(page.locator("#status"), "who has paused is not told to pause").toHaveText("");
  await expect(page.locator("canvas")).toHaveCount(1);
});

test("a dialog that downloads slowly does not open over a player who has gone on", async ({
  one,
}) => {
  const { page } = one;
  let arrive = () => {};
  const late = new Promise<void>((done) => {
    arrive = done;
  });
  await page.route("**/panel-*.js", async (route) => {
    await late;
    await route.continue();
  });
  await one.open();
  await one.line().open.click();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator("#distance")).toHaveText(/\d+ m/, LOAD);
  const loaded = page.waitForResponse("**/panel-*.js");
  arrive();
  await (await loaded).finished();
  await page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
  await expect(one.dialog).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await one.line("#pause").open.click();
  await expect(one.dialog.getByRole("heading")).toHaveText("Keep your character");
});

test("the next account in a browser sees nothing of the last, and the guest's look comes back", async ({
  one,
}) => {
  await one.open();
  await one.dress(LOOK.summer);
  const guest = await one.guest();
  const [ada, lin] = [somebody("ada"), somebody("lin")];
  await one.signIn(ada);
  await one.button("Skip").click();
  await one.dress(LOOK.game);
  await expect(one.line().state).toHaveText("Saved to account");
  await one.line().open.click();
  await one.dialog.getByLabel("Nickname, optional").fill("Countess");
  await one.button("Save").click();
  await expect(one.dialog.locator("#nickname-note")).toHaveText("Saved.");
  await one.button("Sign out").click();
  await expect(one.line().state).toHaveText("You are signed out.");
  expect(await one.account()).toEqual({ signedIn: false });
  await expect(one.page.locator("body")).not.toContainText("Countess");
  await one.wears(LOOK.summer);

  await one.signIn(lin);
  await expect(one.page.locator("body")).not.toContainText("Countess");
  await one.button("Skip").click();
  await one.wears(LOOK.summer);
  expect((await one.account()).appearanceCode).toBeNull();
  expect(await one.guest()).toBe(guest);
});

const NFD = "Vo\u0303  Thi\u0323 A\u0301nh";

/** Ada wears one look, a guest another, and the creator is open on Ada's with a third chosen. */
async function editing(one: Device, screen: string) {
  const { page } = one;
  await one.open();
  await one.dress(LOOK.summer);
  const guest = await one.guest();
  const who = somebody("ada");
  await one.signIn(who);
  await one.button("Skip").click();
  await one.dress(LOOK.game);
  await expect(one.line().state).toHaveText("Saved to account");
  const ada = (await one.account()).appearanceCode;
  if (screen !== "#title") {
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect(page.locator("#distance")).toHaveText(/\d+ m/, LOAD);
  }
  if (screen === "#pause") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  if (screen === "walk") await page.keyboard.press("c");
  else await page.locator(screen).getByRole("button", { name: "Character" }).click();
  const creator = page.locator("#creator");
  await creator.getByRole("button", { name: LOOK.study }).click();
  return { who, ada, guest, creator };
}

/** Somebody signs in from another tab, and the player comes back to the game. */
async function elsewhere(one: Device, who: string): Promise<void> {
  const other = await one.context.newPage();
  await other.goto("/signin/#start-pause");
  await choose(other, who);
  await expect(other.getByRole("heading")).toHaveText("You are signed in", LOAD);
  await other.close();
  await one.page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

for (const screen of ["#title", "#pause"])
  for (const theirs of [undefined, LOOK.campus])
    test(`the creator over ${screen} closes when another account (${theirs ?? "empty"}) signs in, and nothing crosses over`, async ({
      one,
      another,
    }) => {
      const lin = somebody("lin");
      let look: string | null | undefined = null;
      if (theirs !== undefined) {
        const two = await another();
        await two.open();
        await two.signIn(lin);
        await two.dress(LOOK.game);
        await two.dress(theirs);
        await expect(two.line().state).toHaveText("Saved to account");
        look = (await two.account()).appearanceCode;
      }
      const { who, ada, guest, creator } = await editing(one, screen);
      await elsewhere(one, lin);
      await expect(creator).toBeHidden(LOAD);
      await expect(one.line(screen).state).toHaveText(/was dropped\.$/);
      expect([(await one.account()).appearanceCode, await one.guest()]).toEqual([look, guest]);
      await one.wears(theirs ?? LOOK.summer, screen);

      await one.dress(LOOK.study, screen);
      await expect(one.line(screen).state).toHaveText("Saved to account");
      expect((await one.account()).appearanceCode, "a creator opened since is Lin's").not.toBe(
        look,
      );
      expect(await one.guest()).toBe(guest);
      await elsewhere(one, who);
      await expect.poll(async () => (await one.account()).appearanceCode).toBe(ada);
      await one.wears(LOOK.game, screen);
    });

for (const screen of ["#title", "walk"])
  test(`the creator over the ${screen} closes when another tab signs out, and the guest's look is as it was`, async ({
    one,
  }) => {
    const { guest, creator } = await editing(one, screen);
    // The walk waits, so that the player reads why the creator has gone.
    const now = screen === "walk" ? "#pause" : screen;
    const other = await one.context.newPage();
    await other.goto("/signin/");
    await other.getByRole("button", { name: "Sign out" }).click();
    await expect(other.getByRole("heading")).toHaveText("You are signed out");
    await other.close();
    await expect(creator).toBeHidden();
    await expect(one.line(now).state).toHaveText(
      "You are signed out. The change you were making was not saved.",
    );
    expect(await one.guest()).toBe(guest);
    await one.wears(LOOK.summer, now);
  });

test("a creator opened in the walk after another tab signed out is the guest's", async ({
  one,
}) => {
  const { page } = one;
  await one.open();
  await one.dress(LOOK.summer);
  await one.signIn(somebody("ada"));
  await one.button("Skip").click();
  await one.dress(LOOK.game);
  await expect(one.line().state).toHaveText("Saved to account");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator("#distance")).toHaveText(/\d+ m/, LOAD);
  const other = await one.context.newPage();
  await other.goto("/signin/");
  await other.getByRole("button", { name: "Sign out" }).click();
  await expect(other.getByRole("heading")).toHaveText("You are signed out");
  await other.close();
  await expect(page.locator('#title [data-account="open"]')).toHaveText(
    "Sign in to sync your look",
  );
  await expect(page.locator("body"), "the walk goes on").toHaveAttribute("data-screen", "play");
  await page.keyboard.press("c");
  const creator = page.locator("#creator");
  const wears = (outfit: string) =>
    expect(creator.getByRole("button", { name: outfit })).toHaveAttribute("aria-pressed", "true");
  await wears(LOOK.summer);
  await creator.getByRole("button", { name: LOOK.study }).click();
  const before = await one.guest();
  await creator.getByRole("button", { name: "Done" }).click();
  await expect(creator).toBeHidden();
  expect(await one.guest(), "Done keeps it for the guest").not.toBe(before);
});

test("a session that ends under the open creator: Done waits for that account and never goes to the next", async ({
  one,
}) => {
  const { who, ada, guest, creator } = await editing(one, "#title");
  await one.context.clearCookies();
  await one.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(one.page.locator('#title [data-account="state"]')).toHaveText(/Your sign-in ended/);
  await expect(creator, "the player can go on").toBeVisible();
  await creator.getByRole("button", { name: "Done" }).click();
  await expect(one.line().open).toHaveText("Sign in again");
  expect(await one.guest()).toBe(guest);
  await elsewhere(one, somebody("lin"));
  await expect(one.line().state).toHaveText(/A change that the last one had not saved was dropped/);
  expect((await one.account()).appearanceCode).toBeNull();
  await one.wears(LOOK.summer);
  await elsewhere(one, who);
  await expect.poll(async () => (await one.account()).appearanceCode).toBe(ada);
});

test("a nickname with accents typed in parts or with spare spaces is saved by one request", async ({
  one,
  another,
}) => {
  const who = somebody("ada");
  await one.open();
  await one.signIn(who);
  let sent = 0;
  one.context.on("request", (request) => {
    if (request.method() === "PATCH") sent++;
  });
  const note = one.dialog.locator("#nickname-note");
  const field = one.dialog.getByLabel("Nickname, optional");
  const save = async (name: string, kept: string) => {
    sent = 0;
    await field.fill(name);
    await one.dialog.locator("form").evaluate((form: HTMLFormElement) => {
      form.requestSubmit();
      form.requestSubmit();
    });
    await expect(note).toHaveText("Saved.");
    await expect(field).toHaveValue(kept);
    expect(sent, name).toBe(1);
  };
  await one.line().open.click();
  await save("Bruce  Vo", "Bruce Vo");
  await save(NFD, NFD.normalize("NFC").replace("  ", " "));
  await save("\u{1F98A}".repeat(24), "\u{1F98A}".repeat(24));
  await field.fill("x".repeat(25));
  await one.button("Save").click();
  await expect(note).toHaveText(/Use up to 24/);
  await save("  ", "");

  const two = await another();
  await two.open();
  await two.signIn(who);
  await save("Ada", "Ada");
  await two.line().open.click();
  await two.dialog.getByLabel("Nickname, optional").fill("Countess");
  await two.button("Save").click();
  const theirs = two.dialog.locator("#nickname-note");
  await expect(theirs, "asked before another device's is replaced").toHaveText(
    "It is Ada on another device now. Save again to replace that.",
  );
  await two.button("Save").click();
  await expect(theirs).toHaveText("Saved.");
});

test("what is typed as a nickname stays when a look is saved meanwhile", async ({ one }) => {
  await one.open();
  await one.signIn(somebody("ada"));
  await one.context.route(`${API}/**`, (route) => route.abort());
  await one.dress(LOOK.game);
  await one.line().open.click();
  const field = one.dialog.getByLabel("Nickname, optional");
  await field.fill("Countess");
  await one.context.unroute(`${API}/**`);
  await one.button("Retry").click();
  await expect(one.dialog.getByRole("status").first()).toHaveText("Saved to account");
  await expect(field).toHaveValue("Countess");
  await one.button("Save").click();
  await expect(one.dialog.locator("#nickname-note")).toHaveText("Saved.");
});

test("the nickname field keeps the keyboard when a look is saved while the player types", async ({
  one,
}) => {
  await one.open();
  await one.signIn(somebody("ada"));
  await one.context.route(`${API}/**`, (route) => route.abort());
  await one.dress(LOOK.game);
  await one.context.unroute(`${API}/**`);
  let answer = () => {};
  const answered = new Promise<void>((done) => {
    answer = done;
  });
  await one.context.route(`${API}/**`, async (route) => {
    await answered;
    await route.continue();
  });
  await one.line().open.click();
  await one.button("Retry").click();
  const field = one.dialog.getByLabel("Nickname, optional");
  await field.click();
  await one.page.keyboard.type("Count");
  answer();
  await expect(one.dialog.getByRole("status").first()).toHaveText("Saved to account");
  await one.page.keyboard.type("ess");
  await expect(field).toHaveValue("Countess");
});

test("a look from the www address is asked about even if accounts load only at the second try", async ({
  one,
}) => {
  const { page } = one;
  await one.open();
  await one.dress(LOOK.game);
  const brought = await one.guest();
  await one.dress(LOOK.summer);
  one.lost.push("https://playseneca.test/assets/panel-");
  await page.route("**/assets/panel-*.js", (route) => route.abort());
  await page.goto("about:blank");
  await page.goto(`https://playseneca.test/#from-www=${brought}`);
  await one.arrived();
  await expect(one.line().state).toHaveText(
    "Accounts did not load. Check your connection and try again.",
  );
  await page.unroute("**/assets/panel-*.js");
  await one.line().open.click();
  await expect(
    page.getByRole("dialog", { name: "Use your character from the www address?" }),
  ).toBeVisible(LOAD);
  await one.button("Use it here").click();
  await one.wears(LOOK.game);
  expect(await one.guest()).toBe(brought);
});

test("the www address leads to the game's own, which asks about the look that comes along", async ({
  one,
}) => {
  const WWW = "https://www.playseneca.test";
  const { page } = one;
  await page.goto(`${WWW}/`);
  await expect(page, "nothing is saved there").toHaveURL("https://playseneca.test/", LOAD);
  await one.arrived();
  await one.dress(LOOK.summer);
  const here = await one.guest();
  await page.goto(`${WWW}/signin/#cancelled-pause`);
  await expect(page).toHaveURL("https://playseneca.test/signin/", LOAD);
  await expect(page.getByRole("heading"), "what the address said comes along").toHaveText(
    "Nothing was changed",
  );

  const code = "seneca.appearance";
  const other = await one.context.newPage();
  await other.route(`${WWW}/`, (route) => route.fulfill({ contentType: "text/html", body: "" }));
  await other.goto(`${WWW}/`);
  await one.open();
  await one.dress(LOOK.game);
  const brought = await one.guest();
  await one.dress(LOOK.summer);
  await other.evaluate(
    ([key, value]) => localStorage.setItem(key ?? "", value ?? ""),
    [code, brought],
  );
  await other.close();

  const question = page.getByRole("dialog", { name: "Use your character from the www address?" });
  for (const [answer, kept] of [
    ["Keep this one", here],
    ["Use it here", brought],
  ] as const) {
    await page.goto(`${WWW}/`);
    await one.arrived();
    expect(new URL(page.url()).origin, "a save there keeps the game there").toBe(WWW);
    await one.wears(LOOK.game);
    await expect(one.line().state).toHaveText("Accounts are at playseneca.test.");
    await one.line().open.click();
    await expect(page).toHaveURL("https://playseneca.test/", LOAD);
    await expect(question).toBeVisible(LOAD);
    expect(await one.guest(), "nothing changes unasked").toBe(here);
    await one.button(answer).click();
    await expect(one.dialog).toBeHidden();
    expect(await one.guest()).toBe(kept);
  }
  await one.wears(LOOK.game);
  await one.signIn(somebody("ada"));
  await one.button("Save to account").click();
  await expect(one.dialog.getByRole("status").first()).toHaveText("Saved to account");
  await page.goto(`${WWW}/`);
  await one.arrived();
  expect(await one.guest(), "the save at www stays").toBe(brought);
});

test("a server that wakes up slowly holds nobody up, and the account comes when it answers", async ({
  one,
}) => {
  await one.open();
  await one.signIn(somebody("ada"));
  await one.dress(LOOK.game);
  await expect(one.line().state).toHaveText("Saved to account");
  // The page gives up after ten seconds, and a CI runner takes longer than that to open it.
  await one.context.addInitScript(() => {
    AbortSignal.timeout = () => new AbortController().signal;
  });
  let wake = () => {};
  const awake = new Promise<void>((done) => {
    wake = done;
  });
  await one.context.route(`${API}/**`, async (route) => {
    await awake;
    await route.continue();
  });
  await one.page.reload();
  await one.arrived();
  await expect(one.line().state).toHaveText("Checking your sign-in…");
  wake();
  await expect(one.line().state).toHaveText("Saved to account");
  await one.wears(LOOK.game);
});

test("a sign-out that fails hides the account, says so, and is finished at the next visit", async ({
  one,
}) => {
  await one.open();
  await one.signIn(somebody("ada"));
  await one.context.route(`${API}/v1/logout`, (route) => route.abort());
  await one.line().open.click();
  await one.button("Sign out").click();
  await expect(one.line().state).toHaveText("The server has not confirmed your sign-out.");
  await expect(one.page.locator("body")).not.toContainText("@example.com");
  expect((await one.account()).signedIn).toBe(true);
  await one.page.reload();
  await one.arrived();
  await expect(one.line().state).toHaveText("The server has not confirmed your sign-out.");
  await one.context.unroute(`${API}/v1/logout`);
  await one.line().again.click();
  await expect(one.line().state).toHaveText("You are signed out.");
  expect(await one.account()).toEqual({ signedIn: false });
});

test("a session that ends keeps the change, and saves it after signing in again", async ({
  one,
}) => {
  const who = somebody("ada");
  await one.open();
  await one.signIn(who);
  await one.context.clearCookies();
  await one.dress(LOOK.game);
  await expect(one.line().open).toHaveText("Sign in again");
  await one.line().open.click();
  await expect(one.dialog.getByRole("heading")).toHaveText("Sign in to save your last change");
  const opened = one.context.waitForEvent("page");
  await one.dialog.getByRole("link", { name: "Continue with Google" }).click();
  const other = await opened;
  await choose(other, who);
  await expect(other.getByRole("heading")).toHaveText("You are signed in", LOAD);
  await other.close();
  await expect(one.dialog.getByRole("status").first()).toHaveText("Saved to account", LOAD);
  await one.page.keyboard.press("Escape");
  await expect(one.line().state).toHaveText("Saved to account");
  expect((await one.account()).appearanceCode).not.toBeNull();
});

test("a session that another tab finds ended leaves this tab its change", async ({ one }) => {
  await one.open();
  await one.signIn(somebody("ada"));
  await one.page.route(`${API}/**`, (route) => route.abort());
  await one.dress(LOOK.game);
  await expect(one.line().state).toHaveText("Unsynced changes on this tab");
  await one.context.clearCookies();
  const other = await one.context.newPage();
  await other.goto("/signin/");
  await expect(other.getByRole("heading")).toHaveText("You are not signed in");
  await other.close();
  await one.page.unroute(`${API}/**`);
  await one.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(one.line().open).toHaveText("Sign in again");
  await one.line().open.click();
  await expect(one.dialog.getByRole("figure")).toContainText("Not saved yet");
  await one.button("Discard this change").click();
});

test("without a network a change stays on the page, warns before it is lost, and is saved after", async ({
  one,
}) => {
  await one.open();
  await one.signIn(somebody("ada"));
  await one.context.route(`${API}/**`, (route) => route.abort());
  await one.dress(LOOK.game);
  await expect(one.line().state).toHaveText("Unsynced changes on this tab");
  await one.wears(LOOK.game);
  expect(await one.guest()).toBeNull();
  await one.line().open.click();
  await expect(one.page.locator("#title .board"), "one board at a time").toBeHidden();
  await expect(one.dialog.getByRole("figure")).toContainText("Not saved yet");
  await one.button("Sign out").click();
  await expect(one.dialog.getByRole("heading")).toHaveText("Your last change is not saved");
  await one.page.keyboard.press("Escape");
  const asked = one.page.waitForEvent("dialog");
  const reload = one.page.evaluate(() => window.location.reload());
  await (await asked).dismiss();
  await reload;
  await one.context.unroute(`${API}/**`);
  await one.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(one.line().state).toHaveText("Saved to account");
  expect((await one.account()).appearanceCode).not.toBeNull();
});

test("deleting: the same Google account again, one last question, and nothing left", async ({
  one,
  another,
}) => {
  const [ada, lin] = [somebody("ada"), somebody("lin")];
  await one.open();
  await one.dress(LOOK.summer);
  await one.signIn(ada);
  await one.button("Save to account").click();
  await expect(one.dialog.getByRole("status").first()).toHaveText("Saved to account");
  const two = await another();
  await two.open();
  await two.signIn(ada);

  const opened = one.context.waitForEvent("page");
  await one.dialog.getByRole("link", { name: "Delete PlaySeneca account" }).click();
  const page = await opened;
  const heading = page.getByRole("heading");
  const press = (name: string) => page.getByRole("button", { name }).click();
  await expect(heading).toHaveText("Delete your PlaySeneca account");
  await press("Continue with Google");
  await choose(page, lin);
  await expect(heading).toHaveText("That was another Google account", LOAD);
  expect((await one.account()).signedIn).toBe(true);
  await press("Choose again");
  await press("Continue with Google");
  await choose(page, ada);
  await expect(heading).toHaveText("Delete your PlaySeneca account?", LOAD);
  await press("Keep my account");
  await expect(heading).toHaveText("Account");
  expect((await one.account()).appearanceCode).not.toBeNull();
  await press("Delete PlaySeneca account");
  await press("Continue with Google");
  await choose(page, ada);
  await press("Delete my account");
  await expect(heading).toHaveText("Your account is deleted", LOAD);
  expect([await one.account(), await two.account()]).toEqual([
    { signedIn: false },
    { signedIn: false },
  ]);
  await page.close();
  await expect(one.dialog.getByRole("heading")).toHaveText("Keep your character");
  await one.page.keyboard.press("Escape");
  await expect(one.line().state).toHaveText("You are signed out.");
  await one.wears(LOOK.summer);

  await one.signIn(ada);
  expect((await one.account()).appearanceCode, "an account made after is a new one").toBeNull();
});

test("the account's page never says that something ended which did not", async ({ one }) => {
  const [ada, lin] = [somebody("ada"), somebody("lin")];
  const enter = async (page: Page, who: string) => {
    await page.goto("/signin/#start-pause");
    await choose(page, who);
    await expect(page.getByRole("heading")).toHaveText("You are signed in", LOAD);
  };
  const { page, context } = one;
  const press = (name: string) => page.getByRole("button", { name }).click();
  await enter(page, ada);
  await page.goto("/signin/");
  await expect(page.locator("main")).toContainText("as a•••@");
  const other = await context.newPage();
  await enter(other, lin);
  await press("Sign out");
  await expect(page.locator("main"), "somebody else is signed in now").toContainText("as l•••@");
  expect((await one.account()).signedIn).toBe(true);

  await press("Delete PlaySeneca account");
  await press("Continue with Google");
  await choose(page, lin);
  await expect(page.getByRole("heading")).toHaveText("Delete your PlaySeneca account?", LOAD);
  await context.clearCookies();
  await press("Delete my account");
  await expect(page.getByRole("heading")).toHaveText("This page did not delete your account");
  await press("Check my account");
  await expect(page.getByRole("heading")).toHaveText("You are not signed in");
});

test("a sign-in that is cancelled, has no cookie or is used twice says so and changes nothing", async ({
  one,
}) => {
  const { page, context } = one;
  await one.open();
  const start = async () => {
    await one.line().open.click();
    await one.dialog.getByRole("link", { name: "Continue with Google" }).click();
    await expect(page.getByRole("heading", { name: "Pretend provider" })).toBeVisible(LOAD);
  };
  await start();
  await page.getByRole("link", { name: "Cancel" }).click();
  await one.arrived();
  await expect(one.line().open).toHaveText("Sign in to sync your look");
  await start();
  await context.clearCookies();
  await page.goto(`${page.url()}&as=${somebody("ada")}`);
  await expect(page.getByRole("heading")).toHaveText("Your browser blocked the sign-in", LOAD);
  expect(new URL(page.url()).hash, "what the address asked for is gone").toBe("");
  await page.getByRole("button", { name: "Continue as guest" }).click();
  await one.arrived();
  expect(await one.account()).toEqual({ signedIn: false });
});

test("a browser that stores nothing keeps a guest's look for the tab, and an account still works", async ({
  one,
}) => {
  await one.context.addInitScript(() => {
    for (const name of ["localStorage", "sessionStorage"])
      Object.defineProperty(window, name, {
        get() {
          throw new DOMException("denied", "SecurityError");
        },
      });
  });
  await one.open();
  await one.page.locator("#title").getByRole("button", { name: "Character" }).click();
  const creator = one.page.locator("#creator");
  await creator.getByRole("button", { name: LOOK.game }).click();
  await creator.getByRole("button", { name: "Done" }).click();
  await expect(one.page.locator("#title-note")).toHaveText(
    "Only available until you close this tab.",
  );
  await one.line().open.click();
  // The way out must not cost the look: it opens beside the game.
  const opened = one.context.waitForEvent("page");
  await one.dialog.getByRole("link", { name: "Continue with Google" }).click();
  const other = await opened;
  await choose(other, somebody("ada"));
  await expect(other.getByRole("heading")).toHaveText("You are signed in", LOAD);
  await other.close();
  await one.button("Check sign-in").click();
  await one.button("Save to account").click();
  await expect(one.dialog.getByRole("status").first()).toHaveText("Saved to account");
});

test("a server that does not answer leaves the title and the game as they are", async ({ one }) => {
  await one.open();
  await one.signIn(somebody("ada"));
  await one.context.route(`${API}/**`, () => {});
  await one.page.reload();
  await expect(one.page.locator("body")).toHaveAttribute("data-ready", "true", LOAD);
  await expect(one.line().state).toHaveText("Checking your sign-in…");
  await one.page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(one.page.locator("body")).toHaveAttribute("data-screen", "play");
  await expect(one.page.locator("#distance")).toHaveText(/\d+ m/, LOAD);
});

test("by keyboard alone: into the dialog, through it and back, with AA contrast", async ({
  one,
  browserName,
}) => {
  const { page } = one;
  const next = tabKey(browserName);
  await one.open();
  await one.signIn(somebody("ada"));
  const { open } = one.line();
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(one.dialog).toBeVisible();
  const names: string[] = [];
  for (let i = 0; i < 7; i++) {
    names.push(
      await page.evaluate(() => {
        const at = document.activeElement;
        return at instanceof HTMLInputElement ? at.id : (at?.textContent ?? "");
      }),
    );
    await page.keyboard.press(next);
  }
  expect(names).toEqual([
    "Account",
    "nickname",
    "Save",
    "Close",
    "Sign out",
    "Delete PlaySeneca account",
    "Privacy",
  ]);
  for (const text of await one.dialog.locator("h2, p, label, a, button, strong").all())
    if ((await text.isVisible()) && (await text.textContent()) !== "")
      expect(await contrast(text), (await text.textContent()) ?? "").toBeGreaterThanOrEqual(AA);
  await page.keyboard.press("Escape");
  await expect(one.dialog).toBeHidden();
  await expect(open).toBeFocused();
});

for (const [width, height] of [
  [640, 360],
  [320, 256],
] as const)
  test(`a window of ${width} by ${height}, as at a high zoom, still reaches every account action`, async ({
    one,
  }) => {
    const { page } = one;
    await one.open();
    await one.dress(LOOK.game);
    await one.signIn(somebody("ada"));
    await page.setViewportSize({ width, height });
    const reach = async (item: Locator) => {
      await item.scrollIntoViewIfNeeded();
      await expect(item).toBeInViewport({ ratio: 0.99 });
    };
    const fits = () =>
      page.evaluate(() => {
        const box = document.getElementById("account");
        const root = document.documentElement;
        return (
          (box?.scrollWidth ?? 0) <= (box?.clientWidth ?? 0) && root.scrollWidth <= root.clientWidth
        );
      });
    for (const name of ["Save to account", "Skip"]) await reach(one.button(name));
    expect(await fits()).toBe(true);
    await one.button("Skip").click();
    await reach(one.line().open);
    await one.line().open.click();
    for (const name of ["Save", "Close", "Sign out"]) await reach(one.button(name));
    expect(await fits()).toBe(true);
    for (const address of ["/signin/", "/privacy/"]) {
      await page.goto(address);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await fits(), address).toBe(true);
    }
  });
