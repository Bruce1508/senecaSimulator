import type { Asset } from "./contracts";
import { byId } from "./dom";
import { Lessons } from "./lessons";
import { formatBytes, report } from "./report";
import type { InputFrame } from "./sim";

/**
 * The public page around the game (release/index.html): the title and its loading, the pause menu, the first controls,
 * and what to say when something fails. The page's entry (`public.ts`) opens it before the game is downloaded; the game
 * (`main.ts`) calls it only where `__PUBLIC__`.
 */

/** Why the game cannot run: the `cause` of the error that stopped it. */
export type Fault =
  "offline" | "missing" | "damaged" | "insecure" | "graphics" | "lost" | "unknown";

const EXPLAINED: Readonly<Record<Fault, readonly [title: string, advice: string]>> = {
  offline: [
    "The download stopped",
    "The campus files did not arrive. Check your connection, then try again. A content blocker or a strict network can also stop them.",
  ],
  missing: [
    "A campus file is missing",
    "The site may have been updated while this page was open. Try again to load the current version.",
  ],
  damaged: [
    "A campus file did not match",
    "A file arrived incomplete or changed, so the game did not use it. Try again; if it happens twice, clear this site's cached files in your browser.",
  ],
  insecure: [
    "This address is not secure",
    "The game checks its files before using them, and browsers allow that only on https. Open the https address of this page.",
  ],
  graphics: [
    "3D graphics are not available",
    "The game needs WebGL 2. Turn on hardware acceleration in your browser's settings, or open the page in a current Chrome, Edge, Firefox or Safari on a computer.",
  ],
  lost: [
    "The graphics were interrupted",
    "The browser took the graphics card away from this page, often after sleep or when many 3D pages are open. Reload to start again; your character is kept.",
  ],
  unknown: [
    "The game could not start",
    "Something unexpected happened. Try again, and if it happens twice, copy a bug report.",
  ],
};

/** What stopped the game, from the `cause` that `world.ts`, `main.ts` or `public.ts` gave its error. */
export function fault(error: unknown): Fault {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === "string" && Object.hasOwn(EXPLAINED, cause)
    ? (cause as Fault)
    : "unknown";
}

/** What the page asks of the game. */
export interface Game {
  /** Goes on from where the player stands. */
  resume(): void;
  /** Stops the steps and calls `paused`. */
  pause(): void;
  /** Puts the player back at the start with a new time, and goes on. */
  restart(): void;
  /** Opens the character creator, which calls `dressed` when it closes. */
  dress(): void;
}

/** Without a byte for this long, the page says that it is still waiting. */
const SLOW_MS = 15_000;

let game: Game | undefined;
/** Play was pressed before the game was ready. */
let asked = false;
let failure: string | undefined;
/** The character is still being made, which goes on after the campus can be walked. */
let arriving = true;
let slow: ReturnType<typeof setTimeout> | undefined;
let lessons = new Lessons();
let dismissed = false;
/** Goes back to the screen the character creator was opened from. */
let undress: (() => void) | undefined;

const button = (id: string) => byId(id, HTMLButtonElement);
const dialog = (id: string) => byId(id, HTMLDialogElement);
const say = (text: string) => {
  byId("loading-text", HTMLElement).textContent = text;
};
const sayReady = () => {
  if (game !== undefined) say(arriving ? "Ready. Your character is still loading…" : "Ready");
};
const screen = (name: "title" | "character" | "play") => {
  document.body.dataset.screen = name;
  byId("title", HTMLElement).inert = name !== "title";
};
/** Opens the creator from `from`; when it closes, `back` shows the screen of that button again. */
const dress = (from: HTMLButtonElement, back: () => void) => {
  undress = () => {
    back();
    from.focus();
  };
  game?.dress();
};

function waiting(on: boolean): void {
  clearTimeout(slow);
  byId("slow", HTMLElement).hidden = true;
  if (on)
    slow = setTimeout(() => {
      byId("slow", HTMLElement).hidden = false;
    }, SLOW_MS);
}

/** Copies `text`, or shows it selected where the browser refuses the clipboard. */
async function copy(text: string, from: HTMLButtonElement): Promise<void> {
  const label = from.dataset.label ?? from.textContent;
  from.dataset.label = label;
  from.ariaLive = "polite";
  from.addEventListener("blur", () => (from.textContent = label), { once: true });
  try {
    await navigator.clipboard.writeText(text);
    from.textContent = "Copied";
  } catch {
    const box = byId("copy-text", HTMLTextAreaElement);
    box.value = text;
    dialog("copy").showModal();
    box.select();
  }
}

/** Wires the page's buttons and dialogs. `start` downloads and starts the game. */
export function open(start: () => void): void {
  for (const opener of document.querySelectorAll<HTMLButtonElement>("[data-opens]"))
    opener.addEventListener("click", () => {
      // Safari gives a clicked button no focus, and the dialog would have nothing to give it back to.
      opener.focus();
      if (opener.dataset.opens === "help") help();
      else dialog(opener.dataset.opens ?? "").showModal();
    });
  for (const element of document.querySelectorAll<HTMLButtonElement>("[data-copies]"))
    element.addEventListener("click", () => {
      const link = window.location.origin + window.location.pathname;
      const { build = "" } = document.body.dataset;
      const text =
        element.dataset.copies === "link" ? link : report(build, navigator.userAgent, failure);
      void copy(text, element);
    });
  // A key still held down when a card opens must not press the card's button.
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.repeat && (e.code === "Space" || e.code === "Enter") && e.target instanceof Element)
        if (e.target.closest("dialog, #title") !== null) e.preventDefault();
    },
    true,
  );
  button("play").addEventListener("click", () => {
    if (game !== undefined) return play(game);
    asked = true;
    button("play").textContent = "Starting when ready…";
  });
  byId("title", HTMLElement).addEventListener("keydown", (e) => {
    if (e.code !== "Escape" || game !== undefined) return;
    asked = false;
    button("play").textContent = "Play";
  });
  button("anyway").addEventListener("click", () => {
    document.body.dataset.handoff = "false";
    button("play").focus();
    start();
  });
  button("character-title").addEventListener("click", ({ currentTarget }) => {
    if (!(currentTarget instanceof HTMLButtonElement)) return;
    screen("character");
    dress(currentTarget, () => screen("title"));
  });
  button("lessons-again").addEventListener("click", () => {
    lessons = new Lessons();
    dismissed = false;
  });
  button("again").addEventListener("click", () => window.location.reload());
  button("wait-again").addEventListener("click", () => window.location.reload());

  const pause = dialog("pause");
  // Escape has just opened this menu, and a browser gives the mouse back to the game only after a click or a key press
  // that is not Escape: Resume is that press.
  pause.addEventListener("cancel", (e) => e.preventDefault());
  pause.addEventListener("keydown", (e) => {
    if (e.code === "Escape") e.preventDefault();
  });
  let left = false;
  const leave = (then: (game: Game) => void) => () => {
    left = true;
    pause.close();
    if (game !== undefined) then(game);
  };
  // A browser can close a dialog although the page refused; the game must not stand still without its menu.
  pause.addEventListener("close", () => {
    if (!left) game?.resume();
    left = false;
  });
  button("resume").addEventListener(
    "click",
    leave((g) => g.resume()),
  );
  button("restart").addEventListener(
    "click",
    leave((g) => g.restart()),
  );
  button("character-open").addEventListener(
    "click",
    leave(() => dress(button("character-open"), () => pause.showModal())),
  );
  button("menu").addEventListener("click", () => game?.pause());

  const complete = dialog("complete");
  let again = false;
  button("complete-restart").addEventListener("click", () => {
    again = true;
    complete.close();
  });
  complete.addEventListener("close", () => {
    if (again) game?.restart();
    else game?.resume();
    again = false;
  });

  const look = (how: "mouse" | "drag") => {
    document.body.dataset.look = how;
  };
  document.addEventListener("pointerlockchange", () =>
    look(document.pointerLockElement === null ? "drag" : "mouse"),
  );
  document.addEventListener("pointerlockerror", () => look("drag"));
  look("drag");
  screen("title");
}

/** Whether to offer the page to a computer instead of downloading the game: no mouse or trackpad, or a phone. */
export function forPhone(fine: boolean, touches: number, shortSide_px: number): boolean {
  return !fine || (touches > 0 && shortSide_px < 500);
}

/** Counts the bytes of `assets` as they arrive. */
export function downloading(assets: readonly Asset[]): (bytes: number) => void {
  const total = assets.reduce((sum, { bytes }) => sum + bytes, 0);
  const bar = byId("loading", HTMLProgressElement);
  let done = 0;
  bar.max = total;
  return (bytes) => {
    done += bytes;
    bar.value = done;
    if (done >= total) {
      waiting(false);
      bar.removeAttribute("value");
      say("Building the campus…");
      return;
    }
    waiting(true);
    say(`Downloading the campus: ${formatBytes(done)} of ${formatBytes(total)}`);
  };
}

/** The game's code is on its way. */
export function loading(): void {
  byId("progress", HTMLElement).hidden = false;
  say("Starting the download…");
  waiting(true);
}

function play(ready: Game): void {
  screen("play");
  performance.mark("play");
  ready.resume();
}

/**
 * The player can walk: Play works from now on, or starts the game that was already asked for, unless the player is
 * reading a dialog or has gone to another window.
 */
export function ready(started: Game): void {
  if (failure !== undefined) return;
  game = started;
  waiting(false);
  byId("loading", HTMLProgressElement).hidden = true;
  sayReady();
  byId("announce", HTMLElement).textContent = "The game is ready to play.";
  button("play").textContent = "Play";
  document.body.dataset.ready = "true";
  if (asked && document.hasFocus() && document.querySelector("dialog[open]") === null)
    play(started);
}

/** A step of play moved the player `moved_m` metres under `frame`. */
export function practised(frame: InputFrame, moved_m: number): void {
  lessons.practise(frame, moved_m);
}

/** Steps of play have run: shows the first controls that are still of use. */
export function played(): void {
  const { dataset } = document.body;
  const early = String(!dismissed && !lessons.over);
  if (dataset.early !== early) dataset.early = early;
  if (dataset.learned !== lessons.learned) dataset.learned = lessons.learned;
}

/** Tells the player `text` about the character, on the title and in the game. */
export function note(text: string): void {
  arriving = false;
  sayReady();
  for (const id of ["title-note", "status"]) byId(id, HTMLElement).textContent = text;
}

/** The character is there: the title can offer to change it. */
export function characterReady(): void {
  button("character-title").disabled = false;
  arriving = false;
  sayReady();
}

/** The creator that a menu had opened has closed. */
export function dressed(): void {
  if (failure === undefined) undress?.();
  undress = undefined;
}

export function paused(): void {
  byId("pause-distance", HTMLElement).textContent = byId("distance", HTMLElement).textContent;
  dialog("pause").showModal();
}

/** The full controls, over the title or the pause menu. A player who has seen them all needs no first steps. */
export function help(): void {
  const playing = document.body.dataset.screen === "play";
  if (playing) dismissed = true;
  button("lessons-again").hidden = !playing;
  dialog("help").showModal();
}

/** Says what stopped the game and offers a reload. Nothing reloads by itself, so a fault that comes back cannot loop. */
export function failed(error: unknown): void {
  // What fails after the first fault is its consequence.
  if (failure !== undefined) return;
  const kind = fault(error);
  failure = `${kind}: ${error instanceof Error ? error.message : String(error)}`;
  console.warn(failure);
  waiting(false);
  game = undefined;
  for (const shown of document.querySelectorAll("dialog")) if (shown.open) shown.close();
  if (document.pointerLockElement !== null) document.exitPointerLock();
  const [title, advice] = EXPLAINED[kind];
  byId("failed-title", HTMLElement).textContent = title;
  byId("failed-advice", HTMLElement).textContent = advice;
  document.body.dataset.state = "error";
  screen("title");
  byId("failed", HTMLElement).focus();
}
