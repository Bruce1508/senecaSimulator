import { readHint } from "./hint";
import type { Wardrobe } from "./sync";

/**
 * What the public page carries of accounts before anyone asks for them: the line on the title and in the pause menu,
 * and the guest's own save. The rest (`panel.ts`) is downloaded, and the server asked, only once the player opens it or
 * has signed in before.
 */

type Panel = typeof import("./panel");

let panel: Panel | undefined;
let coming: Promise<Panel> | undefined;
let wardrobe: Wardrobe | undefined;
let edited = false;
let unsaved = false;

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
      return loaded;
    },
    (error: unknown) => {
      coming = undefined;
      throw error;
    },
  );
  return coming;
}

/** Whether the server's cookie reaches it from here: the page can also be open at an address that is not the game's own. */
function reachable(): boolean {
  const { hostname } = window.location;
  const server = new URL(__ACCOUNTS__).hostname;
  return server === hostname || server.endsWith(`.${hostname}`);
}

export function open(): void {
  if (!reachable()) {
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
  if (["in", "leaving"].includes(readHint())) load().catch(missing);
}

/** The character is there. */
export function lend(lent: Wardrobe): void {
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
