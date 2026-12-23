import {
  BatchedMesh,
  type BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  InstancedMesh,
  type InterleavedBufferAttribute,
  Mesh,
  type Object3D,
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
  readonly triangles: number[];
  /** GPU memory from buffer sizes: vertex and index buffers, instance matrices and shadow maps, in bytes. */
  readonly gpu_bytes: { readonly geometry: number; readonly shadow_maps: number };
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
    /** The frames sampled at the fixed `?stop=` camera after the replay, published with `data-stop="done"`. */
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

/** Bytes of every distinct geometry's buffers, of the data of its instances, and of every shadow map, under root. */
export function gpuBytes(root: Object3D): PerfRun["gpu_bytes"] {
  const seen = new Set<BufferGeometry>();
  let geometry = 0;
  let shadowMaps = 0;
  root.traverse((object) => {
    if (object instanceof Mesh && object.geometry instanceof BufferGeometry) {
      if (!seen.has(object.geometry)) {
        seen.add(object.geometry);
        for (const attribute of Object.values<BufferAttribute | InterleavedBufferAttribute>(
          object.geometry.attributes,
        ))
          geometry += attribute.array.byteLength;
        geometry += object.geometry.index?.array.byteLength ?? 0;
      }
      if (object instanceof InstancedMesh)
        geometry +=
          object.instanceMatrix.array.byteLength + (object.instanceColor?.array.byteLength ?? 0);
      if (object instanceof BatchedMesh) geometry += batchTextures(object);
    }
    const map = object instanceof DirectionalLight ? object.shadow.map : null;
    if (map !== null) shadowMaps += map.width * map.height * 4;
  });
  return { geometry, shadow_maps: shadowMaps };
}

/** Per-frame and per-step samples a replay collects before `perfRun` adds the end-of-run totals. */
export type PerfSamples = Pick<
  PerfRun,
  "frame_ms" | "step_ms" | "calls" | "shadow_calls" | "triangles"
>;

export const emptySamples = (): PerfSamples => ({
  frame_ms: [],
  step_ms: [],
  calls: [],
  shadow_calls: [],
  triangles: [],
});

/** Counts the draw calls of the renderer's shadow pass: returns the count of the last frame rendered. */
export function shadowPassCalls(renderer: WebGLRenderer): () => number {
  const pass = renderer.shadowMap.render.bind(renderer.shadowMap);
  let calls = 0;
  renderer.shadowMap.render = (...args: Parameters<typeof pass>) => {
    const before = renderer.info.render.calls;
    pass(...args);
    calls = renderer.info.render.calls - before;
  };
  return () => calls;
}

/** The samples with the scene's GPU buffers, the renderer's counts, the JS heap and the GPU's name. */
export function perfRun(samples: PerfSamples, scene: Object3D, renderer: WebGLRenderer): PerfRun {
  const gl = renderer.getContext();
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return {
    ...samples,
    gpu_bytes: gpuBytes(scene),
    textures: renderer.info.memory.textures,
    geometries: renderer.info.memory.geometries,
    js_heap_bytes: memory?.usedJSHeapSize ?? null,
    webgl_renderer: String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)),
    canvas_px: [gl.drawingBufferWidth, gl.drawingBufferHeight],
  };
}
