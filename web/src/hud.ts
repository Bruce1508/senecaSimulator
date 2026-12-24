import type { Manifest, Source } from "./contracts";
import { DT } from "./loop";
import { formatDistance, formatTime, type Play } from "./objective";

/** The element `index.html` gives this id. */
export function byId<T extends HTMLElement>(id: string, kind: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof kind)) throw new Error(`index.html has no #${id}`);
  return element;
}

function child<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className?: string) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className !== undefined) element.className = className;
  return element;
}

/** One manifest source on the attribution screen: its licence, id, URL and pin, as text nodes only. */
function credit(source: Source): HTMLLIElement {
  const item = document.createElement("li");
  item.dataset.source = source.id;
  const meta = child("p", `${source.id} · sha256 ${source.sha256.slice(0, 12)}…`, "meta");
  if (source.url !== undefined) {
    const link = child("a", source.url);
    link.href = source.url;
    link.rel = "noreferrer";
    meta.append(document.createElement("br"), link);
  }
  item.append(child("p", source.licence, "licence"), meta);
  return item;
}

/**
 * Fills the attribution screen from the manifest's sources and opens it from the Credits buttons of the page and of
 * the completion card. For a world with gameplay, shows the objective and returns the update to run on each frame:
 * it writes the distance to the goal and opens the completion card, with the time in steps, once the simulation
 * reports the arrival. A world without gameplay has no objective.
 */
export function hud(manifest: Manifest): (play: Play) => void {
  const credits = byId("credits", HTMLDialogElement);
  byId("credits-list", HTMLUListElement).replaceChildren(...manifest.sources.map(credit));
  for (const id of ["credits-open", "complete-credits"])
    byId(id, HTMLButtonElement).addEventListener("click", () => credits.showModal());

  if (manifest.gameplay === undefined) return () => {};
  const distance = byId("distance", HTMLElement);
  const complete = byId("complete", HTMLDialogElement);
  byId("objective", HTMLElement).hidden = false;
  let shown = "";
  let arrived = false;
  return (play) => {
    const text = formatDistance(play.distance_m);
    if (text !== shown) {
      distance.textContent = text;
      shown = text;
    }
    if (arrived || play.arrived_step === undefined) return;
    arrived = true;
    complete.dataset.steps = String(play.arrived_step);
    byId("complete-time", HTMLElement).textContent = formatTime(play.arrived_step, DT);
    byId("complete-steps", HTMLElement).textContent =
      `${play.arrived_step.toLocaleString("en")} simulation steps at ${Math.round(1 / DT)} Hz`;
    if (document.pointerLockElement !== null) document.exitPointerLock();
    complete.showModal();
  };
}
