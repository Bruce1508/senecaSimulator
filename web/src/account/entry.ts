import { decode, encode, read } from "../avatar/appearance";
import { readHint } from "./hint";
import type { Lent } from "./wardrobe";

/**
 * What the public page carries of accounts before anyone asks for them: the line on the title and in the pause menu,
 * and the guest's own save. The rest (`panel.ts`) is downloaded, and the server asked, only once the player opens it or
 * has signed in before.
 */

type Panel = typeof import("./panel");

let panel: Panel | undefined;
let coming: Promise<Panel> | undefined;
let wardrobe: Lent | undefined;
let edited = false;
let unsaved = false;
/** A look from `www`, kept until the panel is there: the first try to download it may fail. */
let carried: string | undefined;

const parts = (name: string) => document.querySelectorAll<HTMLElement>(`[data-account="${name}"]`);

/** Writes the account line, on the title and in the pause menu alike. */
export function line(label: string, state = "", again = ""): void {
  for (const element of parts("open")) element.textContent = label;
  // Written only when it changes: a screen reader reads out every writing.
  for (const element of parts("state"))
    if (element.textContent !== state) element.textContent = state;
  for (const element of parts("again")) {
    element.textContent = again;
    element.hidden = again === "";
  }
}

export const SIGN_IN = "Sign in to sync your look";

function load(): Promise<Panel> {
  coming ??= import("./panel").then(
    (loaded) => {
      panel = loaded;
      loaded.start({ edited, unsaved }, wardrobe);
      if (carried !== undefined) loaded.receive(carried);
      carried = undefined;
      return loaded;
    },
    (error: unknown) => {
      coming = undefined;
      throw error;
    },
  );
  return coming;
}

/** Whether the server's cookie reaches it from a page at `hostname`. */
function reachable(hostname: string): boolean {
  const server = new URL(__ACCOUNTS__).hostname;
  return server === hostname || server.endsWith(`.${hostname}`);
}

/**
 * The game's own address, where this page is open at its `www` one. Each keeps a save of its own, and only the first has
 * accounts: the server answers no other, so that no other page can act for a player.
 */
export function home(): string | undefined {
  const [, hostname] = /^www\.(.+)$/.exec(window.location.hostname) ?? [];
  return hostname !== undefined && reachable(hostname) ? `https://${hostname}` : undefined;
}

/** Sends a visitor of `www` who has nothing saved there to the game's own address. Says whether the page is being left. */
export function moved(): boolean {
  const to = home();
  if (to === undefined || !["absent", "unavailable"].includes(read().kind)) return false;
  const { pathname, search, hash } = window.location;
  window.location.replace(`${to}${pathname}${search}${hash}`);
  return true;
}

const FROM_WWW = "#from-www=";

/** On `www` the account line leads to the game's own address, which asks about the look that goes with the player. */
function lead(to: string): void {
  line(SIGN_IN, `Accounts are at ${new URL(to).hostname}.`);
  for (const opener of parts("open"))
    opener.addEventListener("click", () => {
      const saved = read();
      const url = `${to}/${saved.kind === "saved" ? `${FROM_WWW}${encode(saved.look)}` : ""}`;
      // A paused game stays open, as it does for a sign-in.
      if (document.body.dataset.screen === "title") window.location.assign(url);
      else window.open(url, "_blank", "noopener");
    });
}

/** The look a visitor brings from `www`. Read once: a reload must not ask again. */
function arrived(): string | undefined {
  const { hash, pathname, search } = window.location;
  if (!hash.startsWith(FROM_WWW)) return undefined;
  window.history.replaceState(null, "", `${pathname}${search}`);
  const code = hash.slice(FROM_WWW.length);
  return decode(code) === undefined ? undefined : code;
}

export function open(): void {
  const to = home();
  if (to !== undefined) return void lead(to);
  if (!reachable(window.location.hostname)) {
    for (const element of parts("line")) element.remove();
    return;
  }
  const missing = () =>
    line(SIGN_IN, "Accounts did not load. Check your connection and try again.");
  for (const opener of parts("open"))
    opener.addEventListener("click", () => {
      // Safari gives a clicked button no focus, and the dialog would have nothing to give it back to.
      opener.focus();
      load().then((loaded) => loaded.show(), missing);
    });
  for (const again of parts("again")) again.addEventListener("click", () => panel?.again());
  carried = arrived();
  if (carried !== undefined || ["in", "leaving"].includes(readHint())) load().catch(missing);
}

/** The character is there. */
export function lend(lent: Lent): void {
  wardrobe = lent;
  panel?.lend(lent);
}

/** The game stands still, at the title or in the pause menu. */
export const rest = (): void => panel?.rest();

/** Done was pressed: keeps the look where the player's looks are kept, and returns what to say in the game. */
export function keep(code: string): string {
  if (panel !== undefined) return panel.keep(code);
  const stored = wardrobe?.save(code) ?? false;
  edited = coming !== undefined;
  unsaved = !stored;
  return kept(stored);
}

let told = false;
/** Says where a guest's look went, and once a visit that it could go further. */
export function kept(stored: boolean): string {
  if (!stored) return "Only available until you close this tab.";
  line(told ? SIGN_IN : "Sync across devices", "Saved in this browser.");
  told = true;
  return "";
}
