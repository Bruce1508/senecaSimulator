import {
  BatchedMesh,
  BoxGeometry,
  BufferGeometry,
  DataTexture,
  DepthTexture,
  DirectionalLight,
  HalfFloatType,
  InstancedMesh,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  RedFormat,
  Scene,
  UnsignedShortType,
  WebGLCubeRenderTarget,
  type WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import { expect, test } from "vitest";
import { canvasBytes, gpuBytes, gpuTimer, shadowPassCalls } from "./perf";

/** A GL whose timer queries finish when the test says so. */
function fakeGl(extension = true) {
  const results = new Map<object, number>();
  const state = { disjoint: false, open: 0 };
  const gl = {
    QUERY_RESULT: 1,
    QUERY_RESULT_AVAILABLE: 2,
    getExtension: () => (extension ? {} : null),
    getParameter: () => {
      const was = state.disjoint;
      state.disjoint = false;
      return was;
    },
    createQuery: () => ({}),
    deleteQuery: () => {},
    beginQuery: () => state.open++,
    endQuery: () => state.open--,
    getQueryParameter: (query: object, name: number) =>
      name === 2 ? results.has(query) : results.get(query),
  };
  const queries: object[] = [];
  gl.createQuery = () => {
    const query = {};
    queries.push(query);
    return query;
  };
  return {
    gl: gl as unknown as WebGL2RenderingContext,
    state,
    finish: (i: number, ns: number) => results.set(queries[i] as object, ns),
  };
}

test("each drawn frame gets its own GPU time once its query is ready", () => {
  const { gl, finish, state } = fakeGl();
  const timed = gpuTimer(gl);
  const first = timed(() => expect(state.open).toBe(1));
  const second = timed(() => {});
  expect([first.ms, second.ms]).toEqual([null, null]);
  finish(0, 4_000_000);
  finish(1, 5_500_000);
  timed(() => {});
  expect([first.ms, second.ms]).toEqual([4, 5.5]);
});

test("a disjoint clock drops every pending frame, not later ones", () => {
  const { gl, finish, state } = fakeGl();
  const timed = gpuTimer(gl);
  const lost = timed(() => {});
  finish(0, 9_000_000);
  state.disjoint = true;
  const kept = timed(() => {});
  finish(1, 3_000_000);
  timed(() => {});
  expect([lost.ms, kept.ms]).toEqual([null, 3]);
});

test("without the timer extension frames are drawn and stay untimed", () => {
  const { gl } = fakeGl(false);
  let drawn = 0;
  expect(gpuTimer(gl)(() => drawn++).ms).toBeNull();
  expect(drawn).toBe(1);
});

test("gpuBytes counts each geometry once, the matrices of instanced meshes and the data textures of batches", () => {
  const box = new BoxGeometry();
  const bytes =
    Object.values(box.attributes).reduce((n, a) => n + a.array.byteLength, 0) +
    (box.index?.array.byteLength ?? 0);
  const material = new MeshBasicMaterial();
  const root = new Mesh(box, material).add(
    new Mesh(box, material),
    new InstancedMesh(box, material, 5),
  );
  expect(gpuBytes(root)).toEqual({
    geometry: bytes + 5 * 16 * 4,
    shadow_maps: 0,
    textures: 0,
    render_targets: 0,
  });
  const batch = new BatchedMesh(3, 24, 36, material);
  batch.addInstance(batch.addGeometry(box));
  // Per instance: a matrix and a colour of floats, and its place in the draw order.
  expect(gpuBytes(batch)).toEqual({
    geometry: bytes + 3 * (16 + 4 + 1) * 4,
    shadow_maps: 0,
    textures: 0,
    render_targets: 0,
  });
});

test("gpuBytes counts an image once with its mips however many textures share it, a cube target with six faces and its depth, and interleaved arrays once", () => {
  const map = new DataTexture(new Uint8Array(64 * 64 * 4), 64, 64);
  map.generateMipmaps = true;
  const cube = new WebGLCubeRenderTarget(32, { type: HalfFloatType });
  const shared = new InterleavedBuffer(new Float32Array(6 * 3), 6);
  const geometry = new BufferGeometry()
    .setAttribute("position", new InterleavedBufferAttribute(shared, 3, 0))
    .setAttribute("normal", new InterleavedBufferAttribute(shared, 3, 3));
  const scene = new Scene().add(
    new Mesh(geometry, new MeshBasicMaterial({ map })),
    new Mesh(geometry, new MeshBasicMaterial({ map: map.clone() })),
  );
  scene.background = cube.texture;
  expect(gpuBytes(scene)).toEqual({
    geometry: 6 * 3 * 4,
    shadow_maps: 0,
    textures: Math.round((64 * 64 * 4 * 4) / 3),
    render_targets: 32 * 32 * (8 + 4) * 6,
  });
});

test("gpuBytes counts a shadow map's colour and depth", () => {
  const sun = new DirectionalLight();
  sun.shadow.map = new WebGLRenderTarget(16, 16);
  expect(gpuBytes(sun).shadow_maps).toBe(16 * 16 * (4 + 4));
});

test("gpuBytes adds no depth to a target drawn without a depth buffer", () => {
  const target = new WebGLRenderTarget(16, 16, { depthBuffer: false });
  const mesh = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ map: target.texture }));
  expect(gpuBytes(mesh).render_targets).toBe(16 * 16 * 4);
});

test("canvasBytes counts colour and depth of every sample and the resolved colour", () => {
  const gl = (samples: number) =>
    ({
      drawingBufferWidth: 8,
      drawingBufferHeight: 4,
      SAMPLES: 1,
      getParameter: () => samples,
    }) as unknown as WebGL2RenderingContext;
  expect([canvasBytes(gl(4)), canvasBytes(gl(0))]).toEqual([8 * 4 * 36, 8 * 4 * 12]);
});

test("gpuBytes reads a shadow map's formats: a red colour beside 16-bit depth is 3 bytes a texel", () => {
  const sun = new DirectionalLight();
  const map = new WebGLRenderTarget(16, 16, { format: RedFormat });
  map.depthTexture = new DepthTexture(16, 16, UnsignedShortType);
  sun.shadow.map = map;
  expect(gpuBytes(sun).shadow_maps).toBe(16 * 16 * 3);
});

test("the shadow pass is counted per frame, and the first frame that drew a map is kept as the load", () => {
  const info = { render: { calls: 0 } };
  let next = 0;
  const renderer = {
    info,
    shadowMap: { render: () => (info.render.calls += next) },
  } as unknown as WebGLRenderer;
  const shadows = shadowPassCalls(renderer);
  const frame = (calls: number) => {
    next = calls;
    renderer.shadowMap.render([], new Scene(), new PerspectiveCamera());
    return shadows.frame();
  };
  // A frame drawn before any map is due counts for neither.
  expect([frame(0), shadows.load()]).toEqual([0, 0]);
  expect([frame(70), frame(0), frame(31), shadows.load()]).toEqual([70, 0, 31, 70]);
});
