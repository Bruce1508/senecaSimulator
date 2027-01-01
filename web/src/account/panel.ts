import { decode } from "../avatar/appearance";
import { byId, element } from "../dom";
import { server } from "./api";
import { kept, line, SIGN_IN } from "./entry";
import googleG from "./google-g.png?inline";
import { HINT_KEY, readHint, writeHint } from "./hint";
import { picture, words } from "./picture";
import { Account, type Before, type Notice } from "./sync";
import type { Lent } from "./wardrobe";

/** The Account dialog over the title or the pause menu, and the account line under their buttons. */

const NOTICES: Readonly<Record<Notice, string>> = {
  expired: "Your sign-in ended. Sign in again to use your account's character.",
  "other-account": "You are now signed in with another account.",
  "signed-out": "You are signed out.",
  dropped:
    "You are now signed in with another account. A change that the last one had not saved was dropped.",
  unkept: "You are signed out. The change you were making was not saved.",
};
const NAME_MAX = 24;
/** What the server reads at all: it counts letters as people do, which a field's own limit does not. */
const NAME_UNITS = NAME_MAX * 8;
const UNSYNCED = "Unsynced changes on this tab. Pause to retry.";
/** Set by the sign-in page for the game it returns to in the same tab. */
const FRESH_KEY = "seneca.account.fresh";

const account = new Account(server, { read: readHint, write: writeHint }, render);
const box = byId("account", HTMLDialogElement);
/** The player has gone to another tab to sign in. */
let awaiting = false;
let lent: Lent | undefined;
/** Kept while the dialog is open: a look that is saved meanwhile rebuilds the screen around what is being typed. */
let naming: { readonly account: string; readonly form: HTMLFormElement } | undefined;
/** A question inside the current screen: whether to replace the account's character, or to sign out and lose a change. */
let asking: "replace" | "bring" | "leave" | undefined;
let shown = "";
let update = () => {};
/** The question the dialog has opened by itself for: each opens it once. */
let prompted = "";
let warned: string | undefined;

const button = (text: string, run: () => void, className = "") => {
  const made = element("button", { type: "button", className }, text);
  made.addEventListener("click", run);
  return made;
};
const paragraph = (text: string, className = "") => element("p", { className }, text);
const status = () => {
  const made = paragraph("", "small");
  made.setAttribute("role", "status");
  return made;
};
const close = () => box.close();
const onTitle = () => document.body.dataset.screen === "title";

/** One look with its name: the picture, and the same in words. */
function look(name: string, code: string): HTMLElement {
  const found = decode(code);
  return element(
    "figure",
    {},
    ...(found === undefined ? [] : [picture(found)]),
    element(
      "figcaption",
      {},
      element("strong", {}, name),
      found === undefined ? "Made with a newer version of the game" : words(found),
    ),
  );
}

/**
 * The way to Google, a link so that no browser blocks it as a pop-up. It leaves this tab only when nothing here would be
 * lost: on the title, with every look stored.
 */
function google(): HTMLAnchorElement {
  const stays = !onTitle() || !account.stored;
  const link = element(
    "a",
    { className: "google", href: `/signin/#${stays ? "start-pause" : "start-title"}` },
    element("img", { src: googleG, alt: "", width: 20, height: 20 }),
    element("span", {}, "Continue with Google"),
  );
  if (stays) {
    link.target = "_blank";
    link.rel = "noopener";
    link.addEventListener("click", () => {
      awaiting = true;
      // After the browser has followed the link, which this would otherwise take away from under it.
      queueMicrotask(render);
    });
  }
  return link;
}

const privacy = () =>
  element("a", { href: "/privacy/", target: "_blank", rel: "noopener" }, "Privacy");

interface Screen {
  readonly key: string;
  readonly title: string;
  build(): (Node | string)[];
}

function screen(): Screen {
  const { phase, profile, offer, sync, edit, brought } = account;
  if (brought !== undefined)
    return {
      key: `brought ${brought} ${account.own}`,
      title: "Use your character from the www address?",
      build: () => [
        paragraph("You made it on this game's other address, where it stays as it is."),
        look("From the www address", brought),
        ...(account.own === undefined ? [] : [look("This browser", account.own)]),
        element(
          "div",
          { className: "menu" },
          button("Use it here", () => answer(true), "primary"),
          button(account.own === undefined ? "Skip" : "Keep this one", () => answer(false)),
        ),
      ],
    };
  if (phase === "leaving")
    return {
      key: "leaving",
      title: "Sign-out is not finished",
      build: () => [
        paragraph(
          "Your account is gone from this page, but the server has not confirmed it. On a shared computer, try again before you leave.",
        ),
        element(
          "div",
          { className: "menu" },
          button("Try again", () => account.retry(), "primary"),
          button("Close", close),
        ),
      ],
    };
  if (phase === "checking" && !awaiting)
    return {
      key: "checking",
      title: "Account",
      build: () => [
        paragraph("Checking your sign-in…"),
        element("div", { className: "menu" }, button("Keep playing as guest", close)),
      ],
    };
  if (phase === "expired" && edit !== undefined)
    return {
      key: `expired ${edit} ${awaiting}`,
      title: "Sign in to save your last change",
      build: () => [
        paragraph(
          "Your sign-in ended before your account had this look. It lasts until you close this tab.",
        ),
        look("Not saved yet", edit),
        element(
          "div",
          { className: "menu" },
          google(),
          ...(awaiting ? [button("Check sign-in", () => void account.check(true))] : []),
          button("Discard this change", () => account.discard()),
        ),
      ],
    };
  if (phase !== "in" || profile === undefined)
    return awaiting
      ? {
          key: "awaiting",
          title: "Finish in the other tab",
          build: () => {
            const said = status();
            const check = async () => {
              said.textContent = "Checking…";
              await account.check(true);
              if (account.phase === "guest") said.textContent = "Not signed in yet.";
              if (account.phase === "unreachable")
                said.textContent = "Your account could not be reached. Try again in a moment.";
            };
            return [
              paragraph(
                "Google opened in a new tab. Sign in there, then come back here. Your game is waiting.",
              ),
              said,
              element(
                "div",
                { className: "menu" },
                button("Check sign-in", () => void check(), "primary"),
                google(),
                button("Keep playing as guest", () => {
                  awaiting = false;
                  close();
                  render();
                }),
              ),
            ];
          },
        }
      : {
          key: `guest ${phase} ${onTitle()} ${account.stored}`,
          title: "Keep your character",
          build: () => [
            paragraph("Save your look and use it on another device."),
            ...(phase === "unreachable"
              ? [
                  paragraph(
                    "Your account could not be reached. You can keep playing as a guest.",
                    "small",
                  ),
                ]
              : []),
            element(
              "div",
              { className: "menu" },
              ...(phase === "unreachable"
                ? [button("Try again", () => void account.check(), "primary")]
                : []),
              google(),
              button("Keep playing as guest", close),
            ),
            element(
              "p",
              { className: "small" },
              onTitle() && account.stored
                ? ""
                : "Google opens in a new tab. Your game waits here. ",
              privacy(),
            ),
          ],
        };
  if (sync === "conflict" && edit !== undefined && profile.appearanceCode !== null) {
    const theirs = profile.appearanceCode;
    return asking === "replace"
      ? {
          key: `replace ${theirs} ${edit}`,
          title: "Replace your account's character?",
          build: () => [
            look("Goes", theirs),
            look("Stays", edit),
            element(
              "div",
              { className: "menu" },
              button(
                "Replace it",
                () => {
                  asking = undefined;
                  account.choose("mine");
                },
                "primary",
              ),
              button("Back", () => ask(undefined)),
            ),
          ],
        }
      : {
          key: `conflict ${theirs} ${edit}`,
          title: "Which character do you want to keep?",
          build: () => [
            paragraph("Your account has another look than the one you made here."),
            look("Your account", theirs),
            look("Your edit", edit),
            element(
              "div",
              { className: "menu" },
              button("Use account version", () => account.choose("account"), "primary"),
              button("Keep my edit", () => ask("replace")),
            ),
          ],
        };
  }
  if (offer !== undefined)
    return {
      key: `offer ${offer}`,
      title: "Save this character to your account?",
      build: () => [
        paragraph(
          "Then it is there on every device you sign in on. It also stays in this browser.",
        ),
        look("This browser", offer),
        element(
          "div",
          { className: "menu" },
          button("Save to account", () => account.bring(offer), "primary"),
          button("Skip", () => {
            account.skip();
            close();
          }),
        ),
      ],
    };
  if (asking === "leave")
    return {
      key: "leave",
      title: "Your last change is not saved",
      build: () => [
        paragraph("Your account does not have it yet, and signing out drops it."),
        element(
          "div",
          { className: "menu" },
          button(
            "Try to save it",
            () => {
              asking = undefined;
              account.retry();
              render();
            },
            "primary",
          ),
          button("Sign out and drop it", () => leave()),
        ),
      ],
    };
  const { here } = account;
  if (asking === "bring" && here !== undefined && profile.appearanceCode !== null) {
    const theirs = profile.appearanceCode;
    return {
      key: `bring ${theirs} ${here}`,
      title: "Replace your account's character?",
      build: () => [
        look("Goes", theirs),
        look("Stays", here),
        element(
          "div",
          { className: "menu" },
          button(
            "Replace it",
            () => {
              asking = undefined;
              account.bring(here);
            },
            "primary",
          ),
          button("Back", () => ask(undefined)),
        ),
      ],
    };
  }
  return {
    key: `in ${profile.account} ${profile.appearanceCode} ${edit} ${here}`,
    title: "Account",
    build: () => {
      const said = status();
      const again = button("Retry", () => account.retry());
      if (naming?.account !== profile.account)
        naming = { account: profile.account, form: nameForm(profile.nickname) };
      const { form } = naming;
      update = () => {
        const [text, retry] = state();
        said.textContent = text;
        again.hidden = retry !== "Retry";
      };
      const worn = edit ?? profile.appearanceCode;
      return [
        paragraph(
          profile.hint === null
            ? "Signed in with Google."
            : `Signed in with Google as ${profile.hint}.`,
        ),
        ...(worn === null
          ? []
          : [look(edit === undefined ? "Your account" : "Not saved yet", worn)]),
        element("div", { className: "sync" }, said, again),
        ...(account.sync === "newer"
          ? [
              paragraph(
                "Reload the page to get the newer version. Nothing in your account was changed.",
                "small",
              ),
            ]
          : []),
        ...(here === undefined || account.sync === "newer"
          ? []
          : [
              look("This browser", here),
              button("Save this one to your account", () => {
                if (profile.appearanceCode === null) account.bring(here);
                else ask("bring");
              }),
            ]),
        form,
        element(
          "div",
          { className: "menu" },
          button("Close", close, "primary"),
          button("Sign out", () => (account.loses ? ask("leave") : leave())),
        ),
        element(
          "p",
          { className: "more small" },
          element(
            "a",
            { href: "/signin/#delete", target: "_blank", rel: "noopener" },
            "Delete PlaySeneca account",
          ),
          privacy(),
        ),
      ];
    },
  };
}

/** `beside`: the nickname the player sees in the field, which another device may have changed since. */
function nameForm(beside: string | null): HTMLFormElement {
  const name = element("input", {
    id: "nickname",
    maxLength: NAME_UNITS,
    autocomplete: "off",
    value: beside ?? "",
  });
  const named = status();
  named.id = "nickname-note";
  named.textContent = "Only you see it.";
  name.setAttribute("aria-describedby", named.id);
  const form = element(
    "form",
    { className: "name" },
    element("label", { htmlFor: "nickname" }, "Nickname, optional"),
    name,
    element("button", { type: "submit" }, "Save"),
    named,
  );
  let sending = false;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (sending) return;
    sending = true;
    named.textContent = "Saving…";
    void account.rename(name.value, beside).then((result) => {
      sending = false;
      if (result === "saved" || result === "changed") beside = account.profile?.nickname ?? null;
      named.textContent = {
        saved: "Saved.",
        invalid: `Use up to ${NAME_MAX} letters, numbers or symbols.`,
        changed: `It is ${account.profile?.nickname ?? "empty"} on another device now. Save again to replace that.`,
        failed: "Not saved. Check your connection and try again.",
      }[result];
      if (result === "saved") name.value = beside ?? "";
    });
  });
  return form;
}

function ask(what: typeof asking): void {
  asking = what;
  render();
}

function answer(yes: boolean): void {
  account.take(yes);
  // The answer can bring up another question, which the dialog then shows.
  if (account.offer === undefined && account.sync !== "conflict") close();
}

function leave(): void {
  asking = undefined;
  close();
  void account.signOut();
}

/** What the account has of the character, and the word on the button beside it. */
function state(): [text: string, again: string] {
  switch (account.sync) {
    case "saved":
      return ["Saved to account", ""];
    case "waiting":
      return ["Loading your character…", ""];
    case "saving":
      return ["Saving…", ""];
    case "unsynced":
      return ["Unsynced changes on this tab", "Retry"];
    case "conflict":
      return ["Two versions of your character", "Choose"];
    case "newer":
      return ["Your account's character needs a newer version of the game", ""];
    default:
      return ["No character in your account yet", ""];
  }
}

function writeLine(): void {
  const { phase, profile } = account;
  const notice = account.notice === undefined ? "" : NOTICES[account.notice];
  if (phase === "in" && profile !== undefined) {
    const [text, again] = state();
    line(`Account: ${profile.nickname ?? profile.hint ?? "signed in"}`, notice || text, again);
  } else if (phase === "checking") line("Account", "Checking your sign-in…");
  else if (phase === "unreachable")
    line("Account", "Your account could not be reached. You can play as a guest.", "Try again");
  else if (phase === "expired")
    line("Sign in again", "Unsynced changes on this tab. Your sign-in ended.");
  else if (phase === "leaving")
    line("Account", "The server has not confirmed your sign-out.", "Try again");
  else if (notice !== "") line(SIGN_IN, notice);
  else line(SIGN_IN);
}

/** Opens the dialog by itself for a question about the character, once, where the player is not playing or reading. */
function prompt(): void {
  const question =
    account.brought !== undefined
      ? `brought ${account.brought}`
      : account.offer !== undefined
        ? `offer ${account.offer}`
        : account.sync === "conflict"
          ? `conflict ${account.edit} ${account.profile?.appearanceCode}`
          : "";
  if (question === "" || question === prompted) return;
  const still =
    (onTitle() && document.body.dataset.ready === "true") || byId("pause", HTMLDialogElement).open;
  const reading = document.querySelector("dialog[open]:not(#pause)") !== null;
  if (!box.open && (!still || reading)) return;
  prompted = question;
  if (!box.open) box.showModal();
}

function render(): void {
  // Before anything of the next player is shown, so that no one goes on changing a character that is not theirs.
  if (account.stray && lent?.quit())
    account.notice = account.profile === undefined ? "unkept" : "dropped";
  if (account.phase === "in") awaiting = false;
  writeLine();
  // In play nothing but the game is on the screen; a change that was not saved is said once.
  const said = byId("status", HTMLElement);
  const due = account.sync === "unsynced" ? account.edit : undefined;
  const paused = byId("pause", HTMLDialogElement).open;
  if ((due === undefined || paused) && said.textContent === UNSYNCED) said.textContent = "";
  if (due === undefined) warned = undefined;
  else if (warned !== due && !paused && document.body.dataset.screen === "play") {
    warned = due;
    said.textContent = UNSYNCED;
  }
  prompt();
  const next = screen();
  if (next.key !== shown) {
    shown = next.key;
    update = () => {};
    const title = element("h2", { id: "account-title", tabIndex: -1 }, next.title);
    const focused = document.activeElement;
    const within = box.contains(focused);
    box.replaceChildren(title, ...next.build());
    // The nickname field outlives the rebuilding, and somebody may be typing in it.
    if (within)
      (focused instanceof HTMLInputElement && box.contains(focused) ? focused : title).focus();
  }
  update();
}

/** The Account dialog. */
export function show(): void {
  // On a slow network this arrives after the click, when the player may have gone on.
  const there = onTitle() || byId("pause", HTMLDialogElement).open;
  if (!there || document.querySelector("dialog[open]:not(#pause, #account)") !== null) return;
  asking = undefined;
  account.notice = undefined;
  naming = undefined;
  // A browser that stores nothing cannot say whether somebody has signed in: the server is asked.
  if (account.phase === "guest" && readHint() === "unknown") void account.check();
  shown = "";
  render();
  if (!box.open) box.showModal();
}

/** The button beside the account line. */
export function again(): void {
  if (account.sync === "conflict") show();
  else account.retry();
}

export function lend(wardrobe: Lent): void {
  lent = wardrobe;
  account.lend(wardrobe);
}

/** A look that came with the visitor from the `www` address. */
export const receive = (code: string): void => account.receive(code);

export const rest = (): void => account.rest();

export function keep(code: string): string {
  const where = account.keep(code);
  if (where === "account" || where === "dropped") return "";
  account.notice = undefined;
  const note = kept(where === "browser");
  if (account.phase !== "guest") render();
  return note;
}

function fresh(): boolean {
  try {
    const found = sessionStorage.getItem(FRESH_KEY) !== null;
    sessionStorage.removeItem(FRESH_KEY);
    return found;
  } catch {
    return false;
  }
}

export function start(before: Before, wardrobe: Lent | undefined): void {
  account.before(before);
  if (wardrobe !== undefined) lend(wardrobe);
  if (readHint() === "in" || readHint() === "leaving") account.resume(fresh());
  window.addEventListener("focus", () => {
    if (awaiting || account.phase === "in") void account.check(awaiting);
  });
  window.addEventListener("online", () => {
    if (account.loses || account.phase === "unreachable") account.retry();
  });
  window.addEventListener("storage", ({ key }) => {
    if (key === HINT_KEY || key === null) account.hinted(awaiting);
  });
  // A page that Back brings to life again has missed what other pages did meanwhile.
  window.addEventListener("pageshow", ({ persisted }) => {
    if (!persisted) return;
    if (readHint() === "unknown") void account.check();
    else account.hinted(false);
  });
  window.addEventListener("beforeunload", (e) => {
    if (account.loses) e.preventDefault();
  });
  box.addEventListener("close", () => {
    asking = undefined;
  });
}
