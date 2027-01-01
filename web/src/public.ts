import * as accounts from "./account/entry";
import { failed, forPhone, loading, open } from "./shell";

/** The public page's entry: small, so that a phone is offered the page for a computer before the game is downloaded. */
const start = () => {
  loading();
  import("./main").catch((error: unknown) =>
    failed(new Error(`the game's code did not load: ${String(error)}`, { cause: "offline" })),
  );
};

document.documentElement.dataset.started = "true";
const leaving = __ACCOUNTS_ENTRY__ && accounts.moved();
open(start);
const fine = window.matchMedia("(any-pointer: fine)").matches;
const { width, height } = window.screen;
if (forPhone(fine, navigator.maxTouchPoints, Math.min(width, height)))
  document.body.dataset.handoff = "true";
else if (!leaving) start();
if (__ACCOUNTS_ENTRY__) accounts.open();
