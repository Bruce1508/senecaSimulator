import { type PerspectiveCamera, Vector3 } from "three";
import type { MeshBVH } from "three-mesh-bvh";
import { clearance } from "../camera";
import { SUN } from "../sun";
import {
  type Appearance,
  CATALOGUE,
  type Category,
  choices,
  DEFAULT,
  label,
  OUTFITS,
  parse,
  save,
  shuffle,
  swatch,
} from "./appearance";
import { type Figure, POSES, type Pose } from "./figure";

/** Where the preview looks: a height as a share of the figure's, and how far from it the camera stands, metres. */
interface Framing {
  readonly at: number;
  readonly away: number;
}

const SECTIONS: readonly {
  readonly title: string;
  readonly categories: readonly Category[];
  readonly framing: Framing;
}[] = [
  { title: "Body", categories: ["frame", "build", "skin"], framing: { at: 0.52, away: 2.9 } },
  { title: "Face", categories: ["face", "eyes", "glasses"], framing: { at: 0.92, away: 0.62 } },
  {
    title: "Hair and headwear",
    categories: ["hair", "hairColour", "hat", "hatColour"],
    framing: { at: 0.935, away: 0.8 },
  },
  { title: "Top", categories: ["top", "topColour"], framing: { at: 0.72, away: 1.7 } },
  { title: "Bottoms", categories: ["bottom", "bottomColour"], framing: { at: 0.32, away: 2.0 } },
  { title: "Shoes", categories: ["shoes", "shoeColour"], framing: { at: 0.07, away: 1.2 } },
  { title: "Backpack", categories: ["bag", "bagColour"], framing: { at: 0.72, away: 1.9 } },
];
const WHOLE: Framing = { at: 0.52, away: 2.9 };
/** A colour is offered only while the thing it colours is worn. */
const COLOURS_OF: Partial<Record<Category, Category>> = { hatColour: "hat", bagColour: "bag" };
const TURN_RAD_PER_PX = 0.008;
/** The figure turns its face to the sun, a little to one side of it, so the preview is lit wherever it is opened. */
const YAW = Math.atan2(-SUN.direction.x, -SUN.direction.z) + 0.6;
/** The preview starts a little to one side of the face, and behind for the backpack. */
const START_TURN = 0.4;
const BEHIND_TURN = Math.PI - 0.6;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const named = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

/**
 * The character creator: a panel of choices beside the live figure, which turns under a drag or the panel's slider and
 * is framed by the section in use. Every choice shows at once; Done saves it in this browser, Cancel and Escape put
 * the old look back.
 */
export class Creator {
  readonly #dialog: HTMLDialogElement;
  readonly #figure: Figure;
  readonly #busy = element("p", { className: "meta" });
  readonly #turnSlider = element("input", { type: "range", min: "-180", max: "180", step: "5" });
  readonly #inputs = new Map<string, HTMLInputElement>();
  readonly #fields = new Map<Category, HTMLFieldSetElement>();
  readonly #outfits = new Map<HTMLButtonElement, Partial<Appearance>>();
  readonly #closed: (note: string) => void;
  readonly #worn: () => void;
  /** The look chosen last, which the figure wears once it is made. */
  #look: Appearance;
  #before: Appearance;
  #pose: Pose = "stand";
  #framing: Framing = WHOLE;
  readonly #at = new Vector3();
  #turn = START_TURN;
  #zoom = 1;
  /** The camera's eased turn, height and distance; undefined until the first frame after opening. */
  #eased: { turn: number; at: number; away: number } | undefined;
  #dragging = false;

  /**
   * `closed` runs when the panel closes, whichever way, with a note for the visitor or an empty string. `worn` runs when
   * the figure has the look chosen last, which can be after that.
   */
  constructor(
    dialog: HTMLDialogElement,
    figure: Figure,
    canvas: HTMLCanvasElement,
    closed: (note: string) => void,
    worn: () => void,
  ) {
    this.#dialog = dialog;
    this.#figure = figure;
    this.#closed = closed;
    this.#worn = worn;
    this.#look = this.#before = figure.avatar.look;
    this.#busy.setAttribute("role", "status");
    this.#fill();
    canvas.addEventListener("pointerdown", (e) => {
      if (!this.open) return;
      this.#dragging = true;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (this.open && this.#dragging) this.#rotate(this.#turn - e.movementX * TURN_RAD_PER_PX);
    });
    for (const end of ["pointerup", "pointercancel"] as const)
      canvas.addEventListener(end, () => {
        this.#dragging = false;
      });
  }

  get open(): boolean {
    return this.#dialog.open;
  }

  /** Opens beside the figure standing at `feet`. */
  show(feet: Vector3): void {
    this.#at.copy(feet);
    this.#before = this.#look;
    this.#eased = undefined;
    this.#zoom = 1;
    this.#framing = WHOLE;
    for (const details of this.#dialog.querySelectorAll("details")) details.open = false;
    this.#rotate(START_TURN);
    this.#sync();
    this.#dialog.show();
  }

  zoom(pixels: number): void {
    this.#zoom = Math.min(1.6, Math.max(0.6, this.#zoom * 1.1 ** (pixels / 100)));
  }

  cancel(): void {
    void this.#wear(this.#before);
    this.#close("");
  }

  /** Moves the figure and the camera on by `elapsed` seconds. */
  frame(camera: PerspectiveCamera, collider: MeshBVH, height: number, elapsed: number): void {
    this.#figure.show(this.#pose, this.#at, YAW, elapsed);
    const goal = {
      turn: this.#turn,
      at: this.#framing.at * height,
      away: this.#framing.away * this.#zoom,
    };
    const from = this.#eased ?? goal;
    const share = 1 - Math.exp(-9 * elapsed);
    const turned = Math.atan2(Math.sin(goal.turn - from.turn), Math.cos(goal.turn - from.turn));
    this.#eased = {
      turn: from.turn + turned * share,
      at: from.at + (goal.at - from.at) * share,
      away: from.away + (goal.away - from.away) * share,
    };
    const { turn, at, away } = this.#eased;
    const target = this.#at.clone();
    target.y += at;
    const angle = YAW + Math.PI + turn;
    const out = new Vector3(Math.sin(angle), 0.06, Math.cos(angle)).normalize();
    camera.position.copy(target).addScaledVector(out, clearance(collider, target, out, away));
    camera.lookAt(target);
    // The panel covers a side (or, on a narrow page, the bottom): the figure stands in the middle of the rest.
    const [w, h] = [window.innerWidth, window.innerHeight];
    const panel = this.#dialog.getBoundingClientRect();
    const onLeft = panel.left < w - panel.right;
    const aside = onLeft ? -panel.right / 2 : (w - panel.left) / 2;
    if (panel.width < w * 0.7) camera.setViewOffset(w, h, aside, 0, w, h);
    else camera.setViewOffset(w, h, 0, (h - panel.top) / 2, w, h);
  }

  #close(note: string): void {
    this.#dialog.close();
    this.#dragging = false;
    this.#closed(note);
  }

  #rotate(turn: number): void {
    this.#turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    this.#turnSlider.value = String(Math.round((this.#turn * 180) / Math.PI));
  }

  /** Shows `look` on the figure and in the panel; the latest call wins. */
  async #wear(look: Appearance): Promise<void> {
    this.#look = look;
    this.#sync();
    this.#busy.textContent = "Fitting…";
    this.#dialog.dataset.fitting = "true";
    let note = "";
    try {
      await this.#figure.wear(look);
    } catch (error: unknown) {
      note = `That look could not be shown: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (this.#look !== look) return;
    // A look that cannot be made must not be what Done saves.
    if (note !== "") {
      this.#look = this.#figure.avatar.look;
      this.#sync();
    }
    this.#busy.textContent = note;
    delete this.#dialog.dataset.fitting;
    this.#worn();
  }

  #sync(): void {
    for (const [key, input] of this.#inputs) {
      const [category, id] = key.split(".") as [Category, string];
      input.checked = this.#look[category] === id;
    }
    for (const [button, clothes] of this.#outfits) {
      const worn = (Object.keys(clothes) as Category[]).every((c) => this.#look[c] === clothes[c]);
      button.setAttribute("aria-pressed", String(worn));
    }
    for (const [colour, thing] of Object.entries(COLOURS_OF) as [Category, Category][]) {
      const field = this.#fields.get(colour);
      if (field !== undefined) field.hidden = this.#look[thing] === "none";
    }
  }

  #choice(category: Category): HTMLFieldSetElement {
    const field = element("fieldset", {}, element("legend", {}, CATALOGUE[category].label));
    const group = element("div", { className: "choices" });
    for (const id of choices(category)) {
      const input = element("input", { type: "radio", name: `creator-${category}`, value: id });
      input.addEventListener("change", () => {
        const next = parse({ ...this.#look, [category]: id });
        if (next !== undefined) void this.#wear(next);
      });
      this.#inputs.set(`${category}.${id}`, input);
      const colour = swatch(category, id);
      const face = element("span", {}, colour === undefined ? label(category, id) : "");
      const row = element("label", { className: "option" }, input, face);
      if (colour !== undefined) {
        row.className = "swatch";
        row.title = named(id);
        input.setAttribute("aria-label", named(id));
        face.style.background = colour;
      }
      group.append(row);
    }
    field.append(group);
    this.#fields.set(category, field);
    return field;
  }

  #fill(): void {
    const action = (text: string, run: () => void, className = "") => {
      const button = element("button", { type: "button", className }, text);
      button.addEventListener("click", run);
      return button;
    };
    const outfits = Object.entries(OUTFITS).map(([name, clothes]) => {
      const button = action(name, () => void this.#wear({ ...this.#look, ...clothes }));
      // The first control takes the focus, or the browser gives it to the scrolling list around it.
      button.autofocus = this.#outfits.size === 0;
      this.#outfits.set(button, clothes);
      return button;
    });
    const sections = SECTIONS.map(({ title, categories, framing }) => {
      const details = element("details", { name: "creator" }, element("summary", {}, title));
      details.append(...categories.map((c) => this.#choice(c)));
      details.addEventListener("toggle", () => {
        if (!details.open) {
          if (this.#framing === framing) this.#framing = WHOLE;
          return;
        }
        this.#framing = framing;
        this.#zoom = 1;
        this.#rotate(title === "Backpack" ? BEHIND_TURN : START_TURN);
        details.scrollIntoView({ block: "nearest" });
      });
      return details;
    });
    this.#turnSlider.addEventListener("input", () =>
      this.#rotate((Number(this.#turnSlider.value) * Math.PI) / 180),
    );
    const poses = (Object.keys(POSES) as Pose[]).map((pose) => {
      const checked = pose === this.#pose;
      const input = element("input", { type: "radio", name: "creator-pose", value: pose, checked });
      input.addEventListener("change", () => {
        this.#pose = pose;
      });
      return element("label", { className: "option" }, input, element("span", {}, named(pose)));
    });
    const done = () =>
      this.#close(
        save(this.#look)
          ? ""
          : "This browser does not store your character: it lasts until you close the page.",
      );
    this.#dialog.append(
      element("h2", { id: "creator-title" }, "Your character"),
      element(
        "div",
        { className: "scroll" },
        element(
          "fieldset",
          {},
          element("legend", {}, "Outfits"),
          element("div", { className: "choices" }, ...outfits),
        ),
        ...sections,
        element(
          "fieldset",
          {},
          element("legend", {}, "Preview"),
          element("div", { className: "choices" }, ...poses),
          element("label", { className: "turn" }, "Turn", this.#turnSlider),
        ),
      ),
      this.#busy,
      element(
        "div",
        { className: "actions" },
        action("Surprise me", () => void this.#wear(shuffle())),
        action("Reset", () => void this.#wear(DEFAULT)),
        action("Cancel", () => this.cancel()),
        action("Done", done, "primary"),
      ),
    );
  }
}
