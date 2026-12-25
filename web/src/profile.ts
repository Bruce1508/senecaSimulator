import type { Camera, DirectionalLight, Scene, WebGLRenderer } from "three";
import { Quaternion, Vector3 } from "three";
import { start } from "./loop";
import { canvasBytes, type GpuFrame, gpuBytes, gpuTimer } from "./perf";

/** What the page was doing when a frame was drawn; `alone` is playable with the character still being made. */
export type Phase = "startup" | "alone" | "handoff" | "steady" | "hidden" | "resize";

/** One animation frame: `delta_ms` is the wait before it, so the work that caused it is in the frame before. */
export interface ProfileFrame {
  readonly at_ms: number;
  readonly delta_ms: number;
  phase: Phase;
  mode: string;
  /** CPU time of each part of the frame. `render` is the time to submit the draws, not the GPU's. */
  readonly cpu_ms: Record<string, number>;
  steps: number;
  /** Simulated time the loop gave up because the frame before took too long. */
  dropped_ms: number;
  /** Patches of grass or leaves made for the first time, and bytes of them marked for upload. */
  new_patches: number;
  upload_bytes: number;
  /** Programs three made while drawing: each holds the frame up. */
  new_programs: number;
  shadows: string[];
  camera_m: number;
  camera_deg: number;
  gpu?: GpuFrame;
}

export interface Interval {
  readonly at_ms: number;
  readonly delta_ms: number;
  readonly phase: Phase;
  readonly mode: string;
  /** Busiest first. `unknown` is what the page's own work does not explain: the browser, the GPU or the system. */
  readonly causes: readonly string[];
}

type Mark = Pick<PerformanceEntry, "name" | "startTime" | "duration">;

/** Frames after the character appears that still belong to its arrival. */
const HANDOFF_MS = 1000;
const RESIZE_MS = 500;
const CAPTURE_S = 60;

/** The `count` longest waits, each with what the page did during it. */
export function worstIntervals(
  frames: readonly ProfileFrame[],
  measures: readonly Mark[],
  count = 10,
): Interval[] {
  return frames
    .map((frame, i) => ({ frame, before: frames[i - 1] }))
    .sort((a, b) => b.frame.delta_ms - a.frame.delta_ms)
    .slice(0, count)
    .map(({ frame, before }) => {
      const { at_ms, delta_ms, phase, mode } = frame;
      const from = at_ms - delta_ms;
      const work = [
        ...Object.entries(before?.cpu_ms ?? {}),
        ...measures.map(({ name, startTime, duration }): [string, number] => [
          name,
          Math.min(startTime + duration, at_ms) - Math.max(startTime, from),
        ]),
      ].filter(([, ms]) => ms >= 1);
      const busy = Object.values(before?.cpu_ms ?? {}).reduce((a, b) => a + b, 0);
      const causes = work
        .sort(([, a], [, b]) => b - a)
        .map(([name, ms]) => `${name} ${ms.toFixed(1)} ms`);
      if (before !== undefined) {
        const { new_patches, upload_bytes, new_programs, shadows } = before;
        if (new_patches > 0) causes.push(`${new_patches} new patches`);
        if (upload_bytes > 0) causes.push(`${upload_bytes} bytes to upload`);
        if (new_programs > 0) causes.push(`${new_programs} new programs`);
        if (shadows.length > 0) causes.push(`shadows redrawn: ${shadows.join(", ")}`);
      }
      // A measure of something awaited overlaps the wait without filling it, so only the frame's own work counts here.
      if (busy < delta_ms / 2) causes.push(`unknown ${(delta_ms - busy).toFixed(1)} ms`);
      return { at_ms, delta_ms, phase, mode, causes };
    });
}

/**
 * Records a visit opened with `?profile=1` frame by frame, from the page's start, and saves it as a file on this
 * computer; nothing is sent anywhere. It holds when input arrived, never which key.
 */
export class Profile {
  readonly #frames: ProfileFrame[] = [];
  readonly #marks: Record<string, number> = {};
  readonly #position = new Vector3();
  readonly #turn = new Quaternion();
  #seen = false;
  #handoff = Number.NaN;
  #resized = Number.NEGATIVE_INFINITY;
  #hidden = false;
  #work: Readonly<{ patches: number; bytes: number }> = { patches: 0, bytes: 0 };
  #redrawn: string[] = [];
  #capture: { from_ms: number; to_ms: number } | "asked" | undefined;
  #timed: ((draw: () => void) => GpuFrame) | undefined;
  #settings: () => object = () => ({});
  readonly #button = document.createElement("button");

  constructor() {
    start((elapsed) => this.#tick(elapsed * 1000));
    addEventListener("resize", () => {
      this.#resized = performance.now();
    });
    document.addEventListener("visibilitychange", () => {
      this.#hidden = true;
    });
    for (const event of ["keydown", "mousemove", "pointerdown"])
      addEventListener(event, () => this.mark("first-input"), { once: true });
    const save = document.createElement("button");
    this.#button.textContent = `Record ${CAPTURE_S} s`;
    save.textContent = "Save profile";
    this.#button.addEventListener("click", () => {
      this.#capture = "asked";
      this.#button.textContent = "Click the view to start";
    });
    save.addEventListener("click", () => this.#save());
    const panel = document.createElement("p");
    panel.id = "profile";
    panel.className = "panel";
    panel.style.cssText = "top: 40px; left: 8px; display: flex; gap: 6px";
    panel.append(this.#button, save);
    document.body.append(panel);
  }

  #tick(delta_ms: number): void {
    const at_ms = performance.now();
    const { mode = "loading" } = document.body.dataset;
    this.#frames.push({
      at_ms,
      delta_ms,
      phase: this.#phase(at_ms),
      mode,
      cpu_ms: {},
      steps: 0,
      dropped_ms: 0,
      new_patches: 0,
      upload_bytes: 0,
      new_programs: 0,
      shadows: [],
      camera_m: 0,
      camera_deg: 0,
    });
    if (this.#capture === "asked" && mode === "walk") {
      this.#capture = { from_ms: at_ms, to_ms: at_ms + CAPTURE_S * 1000 };
      this.#button.textContent = "Recording…";
    } else if (typeof this.#capture === "object" && at_ms > this.#capture.to_ms)
      this.#button.textContent = `Recorded; press Esc, then Save`;
  }

  #phase(at_ms: number): Phase {
    if (this.#hidden) {
      this.#hidden = document.hidden;
      return "hidden";
    }
    if (at_ms - this.#resized < RESIZE_MS) return "resize";
    if (this.#marks["first-world-draw"] === undefined) return "startup";
    if (Number.isNaN(this.#handoff)) return "alone";
    return at_ms - this.#handoff < HANDOFF_MS ? "handoff" : "steady";
  }

  get #now(): ProfileFrame | undefined {
    return this.#frames.at(-1);
  }

  /** Notes the first time `name` happens. */
  mark(name: string): void {
    this.#marks[name] ??= performance.now();
  }

  /** The character is about to be shown. */
  handoff(): void {
    this.#handoff = performance.now();
    this.mark("avatar-shown");
  }

  /** Runs `work` as the part `name` of the current frame. */
  part<T>(name: string, work: () => T): T {
    const begun = performance.now();
    try {
      return work();
    } finally {
      const now = this.#now;
      if (now !== undefined) now.cpu_ms[name] = (now.cpu_ms[name] ?? 0) + performance.now() - begun;
    }
  }

  stepped(dropped_s: number, steps: number): void {
    const now = this.#now;
    if (now === undefined) return;
    now.steps += steps;
    now.dropped_ms += dropped_s * 1000;
  }

  /** Watches what `renderer` does from here on. */
  watch(renderer: WebGLRenderer, scene: Scene): void {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    this.#timed = gpuTimer(gl);
    const { shadowMap } = renderer;
    const pass = shadowMap.render.bind(shadowMap);
    shadowMap.render = (lights, ...rest) => {
      if (shadowMap.needsUpdate || shadowMap.autoUpdate)
        this.#redrawn = (lights as unknown as DirectionalLight[])
          .filter(({ shadow }) => shadow.needsUpdate || shadow.autoUpdate)
          .map(({ name }) => name);
      pass(lights, ...rest);
    };
    this.#settings = () => ({
      canvas_px: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      pixel_ratio: renderer.getPixelRatio(),
      samples: gl.getParameter(gl.SAMPLES),
      tone_mapping: renderer.toneMapping,
      exposure: renderer.toneMappingExposure,
      gpu_bytes: { ...gpuBytes(scene), canvas: canvasBytes(gl) },
      memory: { ...renderer.info.memory },
      programs: renderer.info.programs?.length ?? 0,
      gpu_timer: gl.getExtension("EXT_disjoint_timer_query_webgl2") !== null,
    });
  }

  /** Draws with `submit` as this frame's render, and notes what it did (`work` since the start) and how the view moved. */
  drawn(
    submit: () => void,
    renderer: WebGLRenderer,
    camera: Camera,
    { patches, bytes }: Readonly<{ patches: number; bytes: number }>,
  ): void {
    this.#redrawn = [];
    const made = () => renderer.info.programs?.length ?? 0;
    const programs = made();
    const gpu = this.#timed?.(() => this.part("render", submit));
    const now = this.#now;
    const at = new Vector3().setFromMatrixPosition(camera.matrixWorld);
    const turn = new Quaternion().setFromRotationMatrix(camera.matrixWorld);
    if (now !== undefined) {
      now.new_programs += made() - programs;
      now.new_patches += patches - this.#work.patches;
      now.upload_bytes += bytes - this.#work.bytes;
      now.shadows.push(...this.#redrawn);
      if (gpu !== undefined) now.gpu = gpu;
      if (this.#seen) {
        now.camera_m += at.distanceTo(this.#position);
        now.camera_deg += (turn.angleTo(this.#turn) * 180) / Math.PI;
      }
    }
    this.#seen = true;
    this.#work = { patches, bytes };
    this.#position.copy(at);
    this.#turn.copy(turn);
    this.mark("first-world-draw");
    if (this.#marks["first-input"] !== undefined) this.mark("first-draw-after-input");
  }

  report(): object {
    const measures = performance
      .getEntriesByType("measure")
      .map(({ name, startTime, duration }) => ({ name, startTime, duration }));
    const window_ms = typeof this.#capture === "object" ? this.#capture : undefined;
    const steady = this.#frames.filter(({ at_ms, phase }) =>
      window_ms === undefined
        ? phase === "steady"
        : at_ms >= window_ms.from_ms && at_ms <= window_ms.to_ms,
    );
    const settled = this.#frames.find(
      ({ at_ms, camera_m }) => at_ms > this.#handoff && camera_m < 0.001,
    );
    const { memory } = performance as Performance & { memory?: { usedJSHeapSize: number } };
    return {
      note: "Times are in ms since the page was opened. delta_ms is the wait between animation frames and cpu_ms the page's own work: neither is GPU time, which is null or missing where the browser cannot measure it.",
      browser: navigator.userAgent,
      cores: navigator.hardwareConcurrency,
      device_pixel_ratio: devicePixelRatio,
      viewport: [innerWidth, innerHeight],
      js_heap_bytes: memory?.usedJSHeapSize ?? null,
      settings: this.#settings(),
      milestones: {
        ...this.#marks,
        ...(settled === undefined ? {} : { "camera-settled": settled.at_ms }),
      },
      measures,
      capture: window_ms ?? null,
      worst: {
        all: worstIntervals(this.#frames, measures),
        captured_or_steady: worstIntervals(steady, measures),
      },
      frames: this.#frames,
    };
  }

  #save(): void {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(this.report())], { type: "application/json" }),
    );
    Object.assign(document.createElement("a"), {
      href: url,
      download: "seneca-profile.json",
    }).click();
    URL.revokeObjectURL(url);
  }
}
