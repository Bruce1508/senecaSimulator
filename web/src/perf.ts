import {
  BatchedMesh,
  type BufferAttribute,
  BufferGeometry,
  CubeTexture,
  DirectionalLight,
  HalfFloatType,
  InstancedMesh,
  type InterleavedBufferAttribute,
  Mesh,
  type Object3D,
  RedFormat,
  type RenderTarget,
  Scene,
  Texture,
  UnsignedShortType,
  type WebGLRenderer,
} from "three";

/** Raw measurements of a `?perf` replay, published on `window.perf` when the replay ends (docs/PERFORMANCE_BUDGET.md). */
export interface PerfRun {
  /** Time between animation frames while walking, in ms. */
  readonly frame_ms: number[];
  /** Wall time of each simulation step (`play`, around the pure `step`), in ms. */
  readonly step_ms: number[];
  /** `renderer.info.render` per frame: every draw call, the shadow pass's, and triangles. */
  readonly calls: number[];
  readonly shadow_calls: number[];
  /** Shadow draw calls of the first frame, which draws both sun maps; no sampled frame holds it. */
  readonly load_shadow_calls: number;
  readonly triangles: number[];
  /** GPU time of each frame, the shadow pass included, in ms; null where it was not measured. */
  readonly gpu_ms: (number | null)[];
  /** GPU memory computed from sizes, in bytes: buffers, shadow maps, textures, textures drawn at load and the canvas. */
  readonly gpu_bytes: Readonly<
    Record<"geometry" | "shadow_maps" | "textures" | "render_targets" | "canvas", number>
  >;
  readonly textures: number;
  readonly geometries: number;
  /** Chrome's `performance.memory.usedJSHeapSize` at the end, or null where the browser has none. */
  readonly js_heap_bytes: number | null;
  readonly webgl_renderer: string;
  readonly canvas_px: readonly [number, number];
}

declare global {
  interface Window {
    perf?: PerfRun;
    /** The frames sampled at the fixed `?stop=` camera, after the replay if there is one, published with `data-stop="done"`. */
    perfStop?: PerfRun;
  }
}

/** A fixed camera: eye position in the world frame, yaw and pitch in radians (yaw 0 looks north, towards -Z). */
export interface Stop {
  readonly position: readonly [number, number, number];
  readonly yaw: number;
  readonly pitch: number;
}

/** The camera stop named by `?stop=x,y,z,yaw,pitch`, or undefined without one; a malformed one throws. */
export function parseStop(search: string): Stop | undefined {
  const raw = new URLSearchParams(search).get("stop");
  if (raw === null) return undefined;
  const values = raw.split(",").map(Number);
  const [x, y, z, yaw, pitch] = values;
  if (
    values.length !== 5 ||
    x === undefined ||
    y === undefined ||
    z === undefined ||
    yaw === undefined ||
    pitch === undefined ||
    !values.every(Number.isFinite)
  )
    throw new Error(`stop=${raw}: expected x,y,z,yaw,pitch (metres and radians)`);
  return { position: [x, y, z], yaw, pitch };
}

/** GPU time of one drawn frame, in ms: null until its query is read, and for good if the GPU's clock was disturbed. */
export interface GpuFrame {
  ms: number | null;
}

/** EXT_disjoint_timer_query_webgl2, whose constants TypeScript's DOM types lack. */
const TIME_ELAPSED_EXT = 0x88bf;
const GPU_DISJOINT_EXT = 0x8fbb;

/**
 * Draws a frame inside a GPU timer query and returns its time, filled in some frames later (the GPU runs behind the
 * page). Browsers without the extension (Safari, Firefox) leave every frame null.
 */
export function gpuTimer(gl: WebGL2RenderingContext): (draw: () => void) => GpuFrame {
  const available = gl.getExtension("EXT_disjoint_timer_query_webgl2") !== null;
  let pending: { query: WebGLQuery; frame: GpuFrame }[] = [];
  const read = () => {
    // Reading the flag clears it, and it spoils every query then in flight.
    const disturbed = gl.getParameter(GPU_DISJOINT_EXT) === true;
    pending = pending.filter(({ query, frame }) => {
      if (!disturbed) {
        if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) !== true) return true;
        frame.ms = Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6;
      }
      gl.deleteQuery(query);
      return false;
    });
  };
  return (draw) => {
    const frame: GpuFrame = { ms: null };
    if (!available) {
      draw();
      return frame;
    }
    read();
    const query = gl.createQuery();
    gl.beginQuery(TIME_ELAPSED_EXT, query);
    draw();
    gl.endQuery(TIME_ELAPSED_EXT);
    pending.push({ query, frame });
    return frame;
  };
}

/** The nearest-rank percentile p (0–100) of values; NaN for none. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(Math.max(Math.ceil((p / 100) * sorted.length), 1), sorted.length);
  return sorted[rank - 1] ?? Number.NaN;
}

/** A batch keeps its instances' matrices, colours and draw order in float and integer textures; three has no public way to them. */
const batchTextures = (mesh: BatchedMesh) =>
  mesh.maxInstanceCount * (16 + 4 + 1) * Float32Array.BYTES_PER_ELEMENT;

/** Bytes of a texture on the GPU: every format this page uses is 4 bytes a texel, half-float 8. */
function textureBytes(texture: Texture): number {
  const image: unknown = Array.isArray(texture.image) ? texture.image[0] : texture.image;
  const { width = 0, height = 0 } = (image ?? {}) as { width?: number; height?: number };
  const faces = texture instanceof CubeTexture ? 6 : 1;
  const mips = texture.generateMipmaps || texture.mipmaps.length > 1 ? 4 / 3 : 1;
  return Math.round(width * height * faces * mips * (texture.type === HalfFloatType ? 8 : 4));
}

/** A texel of depth buffer, which stays on the GPU beside a render target's colour texture. */
const DEPTH_BYTES = 4;

/**
 * Bytes of what `root` keeps on the GPU, each buffer and texture once: vertex and index buffers with the data of
 * instances, shadow maps, textures, and what was drawn at load (sky, reflections, far trees).
 */
export function gpuBytes(root: Object3D): Omit<PerfRun["gpu_bytes"], "canvas"> {
  const seen = new Set<unknown>();
  const bytes = { geometry: 0, shadow_maps: 0, textures: 0, render_targets: 0 };
  const once = (key: unknown, size: () => number) => {
    if (seen.has(key)) return 0;
    seen.add(key);
    return size();
  };
  const texture = (value: unknown) => {
    if (!(value instanceof Texture)) return;
    // three uploads an image once however many textures share it.
    bytes[value.isRenderTargetTexture ? "render_targets" : "textures"] += once(value.source, () => {
      const size = textureBytes(value);
      // A texture not linked to its target is assumed to have a depth buffer, which can only overcount.
      if (!value.isRenderTargetTexture || value.renderTarget?.depthBuffer === false) return size;
      const { width, height } = (
        Array.isArray(value.image) ? value.image[0] : value.image
      ) as RenderTarget;
      return size + width * height * (value instanceof CubeTexture ? 6 : 1) * DEPTH_BYTES;
    });
  };
  if (root instanceof Scene)
    for (const value of [root.background, root.environment]) texture(value);
  root.traverse((object) => {
    if (object instanceof Mesh && object.geometry instanceof BufferGeometry) {
      const { attributes, index } = object.geometry;
      for (const { array } of [
        ...Object.values<BufferAttribute | InterleavedBufferAttribute>(attributes),
        ...(index === null ? [] : [index]),
      ])
        bytes.geometry += once(array, () => array.byteLength);
      if (object instanceof InstancedMesh)
        bytes.geometry +=
          object.instanceMatrix.array.byteLength + (object.instanceColor?.array.byteLength ?? 0);
      if (object instanceof BatchedMesh) bytes.geometry += batchTextures(object);
      for (const material of [object.material].flat()) Object.values(material).forEach(texture);
    }
    const map = object instanceof DirectionalLight ? object.shadow.map : null;
    if (map !== null) {
      // The page's maps are a red byte beside 16-bit depth; three's own are RGBA beside 32-bit depth.
      const colour = map.texture.format === RedFormat ? 1 : 4;
      const depth = map.depthTexture?.type === UnsignedShortType ? 2 : DEPTH_BYTES;
      bytes.shadow_maps += map.width * map.height * (colour + (map.depthBuffer ? depth : 0));
    }
  });
  return bytes;
}

/** The canvas: colour and depth of every sample, and the resolved colour. */
export const canvasBytes = (gl: WebGLRenderingContext | WebGL2RenderingContext) =>
  gl.drawingBufferWidth *
  gl.drawingBufferHeight *
  (Math.max(Number(gl.getParameter(gl.SAMPLES)), 1) * (4 + 4) + 4);

/** Per-frame and per-step samples a replay collects before `perfRun` adds the end-of-run totals. */
export type PerfSamples = Pick<
  PerfRun,
  "frame_ms" | "step_ms" | "calls" | "shadow_calls" | "triangles"
> & { readonly gpu: GpuFrame[] };

export const emptySamples = (): PerfSamples => ({
  frame_ms: [],
  step_ms: [],
  calls: [],
  shadow_calls: [],
  triangles: [],
  gpu: [],
});

/** Counts the draw calls of the renderer's shadow pass: of the last frame rendered, and of the first that had any. */
export function shadowPassCalls(renderer: WebGLRenderer): {
  frame: () => number;
  load: () => number;
} {
  const pass = renderer.shadowMap.render.bind(renderer.shadowMap);
  let calls = 0;
  let load = 0;
  renderer.shadowMap.render = (...args: Parameters<typeof pass>) => {
    const before = renderer.info.render.calls;
    pass(...args);
    calls = renderer.info.render.calls - before;
    load ||= calls;
  };
  return { frame: () => calls, load: () => load };
}

/** The samples with the scene's GPU buffers, the renderer's counts, the JS heap and the GPU's name. */
export function perfRun(
  samples: PerfSamples,
  scene: Object3D,
  renderer: WebGLRenderer,
  loadShadowCalls: number,
): PerfRun {
  const gl = renderer.getContext();
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  const { gpu, ...counts } = samples;
  return {
    ...counts,
    load_shadow_calls: loadShadowCalls,
    gpu_ms: gpu.map(({ ms }) => ms),
    gpu_bytes: { ...gpuBytes(scene), canvas: canvasBytes(gl) },
    textures: renderer.info.memory.textures,
    geometries: renderer.info.memory.geometries,
    js_heap_bytes: memory?.usedJSHeapSize ?? null,
    webgl_renderer: String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)),
    canvas_px: [gl.drawingBufferWidth, gl.drawingBufferHeight],
  };
}
