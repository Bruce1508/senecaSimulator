import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DoubleSide, Ray, Vector3 } from "three";
import { beforeAll, describe, expect, test, vi } from "vitest";
import recording from "../e2e/route.json";
import type { SimWorld } from "./capsule";
import type { Fence, Gameplay, Vec2, Vec3 } from "./contracts";
import { DT } from "./loop";
import { begin, type Play, play } from "./objective";
import { checkpoints, feet, isRecording, replay, scoreRoute, spawnState } from "./route";
import { atRest, type InputFrame, type State, step } from "./sim";
import { box, level, syntheticWorld } from "./testworld";
import { loadManifest, loadWorld, type World } from "./world";

/** The navslice fixture bake (`make slice`), or another bake of the slice such as the real one, in SLICE_WORLD. */
const SLICE = resolve(process.env.SLICE_WORLD ?? "../data/slice/processed/k_cite");

/** navcheck's Recast path on the slice (navcheck.json path_2952) without its end, as EPSG:2952 easting, northing. */
const RECAST_PATH: readonly Vec2[] = [
  [316937.63, 4850718.94],
  [316940.9, 4850694.3],
  [316947.9, 4850689.8],
  [316956.2, 4850683.1],
  [316963.23, 4850680.43],
  [316963.48, 4850680.43],
  [316965.48, 4850677.43],
  [316966.19, 4850677.57],
  [316970.8, 4850677.6],
  [316975.5, 4850679.8],
  [316978.6, 4850679.8],
  [316989.5, 4850673.9],
  [316996.0, 4850671.0],
  [317004.0, 4850667.0],
  [317008.5, 4850663.4],
  [317020.0, 4850657.7],
  [317038.5, 4850646.8],
  [317046.8, 4850642.4],
  [317054.0, 4850634.4],
  [317060.0, 4850628.8],
  [317075.0, 4850621.6],
  [317078.6, 4850616.0],
  [317081.1, 4850605.1],
  [317082.3, 4850601.2],
  [317083.9, 4850594.3],
  [317085.1, 4850591.0],
];
const TURN_RAD_PER_STEP = 4 * DT;
const REACHED_M = 0.3;
const STOP_M = 0.25;
const SETTLE_STEPS = 30;

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const quantise = (a: number): number => Math.round(a * 1e4) / 1e4;

/**
 * Makes the recording: a player that runs along the waypoints, turning at most 4 rad/s toward the next one (on the
 * spot when it faces more than 1 rad away), stops within STOP_M of the last and stands for SETTLE_STEPS.
 */
function steer(start: State, waypoints: readonly Vec2[], world: SimWorld): InputFrame[] {
  const frames: InputFrame[] = [];
  let state = start;
  let next = 0;
  const push = (input: InputFrame) => {
    frames.push(input);
    state = step(state, input, DT, world);
  };
  while (next < waypoints.length && frames.length < 20_000) {
    const [x, , z] = feet(state, world.agent);
    const [wx, wz] = waypoints[next] as Vec2;
    const last = next === waypoints.length - 1;
    if (Math.hypot(wx - x, wz - z) < (last ? STOP_M : REACHED_M)) {
      next++;
      continue;
    }
    const error = wrap(Math.atan2(x - wx, z - wz) - state.yaw);
    const yaw = quantise(Math.min(Math.max(error, -TURN_RAD_PER_STEP), TURN_RAD_PER_STEP));
    push({ forward: Math.abs(error) > 1 ? 0 : 1, right: 0, run: true, yaw, pitch: 0 });
  }
  for (let i = 0; i < SETTLE_STEPS; i++)
    push({ forward: 0, right: 0, run: false, yaw: 0, pitch: 0 });
  return frames;
}

describe("the slice route", () => {
  let world: World;
  let gameplay: Gameplay;
  let sim: SimWorld;

  beforeAll(async () => {
    // The façade GLB embeds PNGs: three reads them through `self`, a blob URL and createImageBitmap, which Node lacks.
    // The route only needs the collision geometry, so the decoded images are placeholders.
    const nodeFetch = fetch;
    vi.stubGlobal("self", globalThis);
    vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1, close() {} }));
    vi.stubGlobal("fetch", async (url: URL | string) =>
      typeof url === "string" && url.startsWith("blob:")
        ? nodeFetch(url)
        : new Response(await readFile(url as URL)),
    );
    try {
      const base = pathToFileURL(`${SLICE}/`);
      world = await loadWorld(base, await loadManifest(base));
    } catch (error) {
      throw new Error(`no slice world at ${SLICE} (run make slice, or set SLICE_WORLD): ${error}`);
    } finally {
      vi.unstubAllGlobals();
    }
    if (world.manifest.gameplay === undefined) throw new Error(`${SLICE} has no gameplay block`);
    gameplay = world.manifest.gameplay;
    sim = { agent: world.manifest.agent, collider: world.collider };
  }, 60_000);

  test("the committed recording is the steered run along navcheck's route", async () => {
    const waypoints: Vec2[] = RECAST_PATH.map(([e, n]) => [e - 317000, -(n - 4850700)]);
    const goal = gameplay.goal.position;
    waypoints.push([goal[0], goal[2]]);
    const frames = steer(spawnState(gameplay, sim.agent), waypoints, sim);
    await expect(`${JSON.stringify(frames)}\n`).toMatchFileSnapshot("../e2e/route.json");
  }, 60_000);

  test("replaying it reaches the goal through the passage, never inside the fence or a solid, and arrives", async () => {
    expect(isRecording(recording)).toBe(true);
    const path = replay(spawnState(gameplay, sim.agent), recording as InputFrame[], sim);
    const goal = gameplay.goal.position;
    const score = scoreRoute(path, sim, world.manifest.fences, gameplay);
    console.log("route score (Node):", JSON.stringify(score));
    expect(score.pass).toBe(true);
    expect(score.endpoint_error_m).toBeLessThanOrEqual(gameplay.acceptance.endpoint_error_m);
    expect(score.building_m).toBe(0);
    expect(score.construction_m).toBe(0);
    expect(score.passages).toEqual(["1227543906"]);
    let walked: Play = begin(spawnState(gameplay, sim.agent), sim.agent, gameplay);
    for (const frame of recording as InputFrame[]) walked = play(walked, frame, DT, sim, gameplay);
    expect(feet(walked.player, sim.agent)).toEqual(path[path.length - 1]);
    expect(walked.arrived_step).toBeDefined();
    const arrived = path.findIndex(
      ([x, y, z]) => Math.hypot(x - goal[0], y - goal[1], z - goal[2]) <= (gameplay.arrival_m ?? 0),
    );
    expect(walked.arrived_step).toBe(arrived);
    const round = (p: Vec3) => p.map((v) => Math.round(v * 1e6) / 1e6);
    const node = {
      checkpoints: checkpoints(path).map(round),
      passages: score.passages,
      arrived_step: walked.arrived_step,
    };
    await expect(`${JSON.stringify(node)}\n`).toMatchFileSnapshot("../e2e/route.node.json");
  }, 60_000);

  test("a click and the camera pass over the fence, where the player's boundary is unseen", () => {
    const [a, b] = world.manifest.fences[0]?.polyline ?? [];
    if (a === undefined || b === undefined) throw new Error("the slice has no fence");
    const [x, z] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const across = new Vector3(b[1] - a[1], 0, a[0] - b[0]).normalize();
    const top = world.manifest.bounds.max[1] - 1;
    const ray = new Ray(new Vector3(x, top, z).addScaledVector(across, -1), across);
    expect(world.collider.raycastFirst(ray, DoubleSide, 0, 2)).not.toBeNull();
    expect(world.seen.raycastFirst(ray, DoubleSide, 0, 2)).toBeNull();
  });

  test("a player already above the fence cannot get over it: it is a boundary up to the sky", () => {
    const fence = world.manifest.fences[0];
    if (fence === undefined) throw new Error("the slice has no fence");
    fence.polyline.slice(1).forEach(([bx, bz], i) => {
      const [ax, az] = fence.polyline[i] as Vec2;
      const length = Math.hypot(bx - ax, bz - az);
      const [nx, nz] = [(bz - az) / length, (ax - bx) / length];
      const side = (x: number, z: number) => (x - ax) * nx + (z - az) * nz;
      for (const from of [1, -1]) {
        const x = (ax + bx) / 2 + nx * from;
        const z = (az + bz) / 2 + nz * from;
        let state: State = atRest([x, 40, z], Math.atan2(nx * from, nz * from));
        for (let n = 0; n < 60; n++)
          state = step(state, { forward: 1, right: 0, run: true, yaw: 0, pitch: 0 }, DT, sim);
        const [sx, , sz] = state.position;
        expect(side(sx, sz) * from, `crossed panel ${i}`).toBeGreaterThan(
          sim.agent.radius_m - 0.01,
        );
      }
    });
  });
});

describe("scoreRoute", () => {
  /** Flat ground at y = 0, a 4 m × 4 m building at x ∈ [4, 8] and a fence along z = 6. */
  const world = syntheticWorld(level(0, -20, 20, -20, 20), box([4, 0, -2], [8, 3, 2]));
  const fences: Fence[] = [
    {
      id: "f",
      polyline: [
        [-20, 6],
        [20, 6],
      ],
      height_m: 2.5,
      label: "Construction site",
    },
  ];
  const gameplay: Gameplay = {
    spawn: { osm_node: "1", position: [0, 0, -6] },
    goal: { osm_node: "2", position: [0, 0, 4] },
    passages: [
      {
        osm_way: "9",
        building: "bld:1",
        centreline: [
          [-1, -1],
          [1, -1],
        ],
        width_m: 1,
      },
    ],
    acceptance: {
      start_error_m: 1,
      endpoint_error_m: 1,
      construction_m: 0,
      building_m: 0,
      clearance_tol_m: 0.01,
    },
  };
  /** Feet on the ground every 5 cm along straight segments between plan-view (x, z) corners. */
  const walk = (...corners: Vec2[]): Vec3[] => {
    const path: Vec3[] = [];
    for (const [i, b] of corners.slice(1).entries()) {
      const a = corners[i] as Vec2;
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.05));
      for (let k = i === 0 ? 0 : 1; k <= n; k++)
        path.push([a[0] + ((b[0] - a[0]) * k) / n, 0, a[1] + ((b[1] - a[1]) * k) / n]);
    }
    return path;
  };
  const score = (path: Vec3[]) => scoreRoute(path, world, fences, gameplay);

  test("passes a walk from spawn to goal through the passage", () => {
    const s = score(walk([0, -6], [-1.5, -1], [1.5, -1], [0, 4]));
    expect(s).toMatchObject({ pass: true, building_m: 0, construction_m: 0, passages: ["9"] });
    expect(s.endpoint_error_m).toBeCloseTo(0, 9);
  });

  test("a walk past one mouth, outside the passage, does not traverse it", () => {
    expect(score(walk([0, -6], [-1.5, -1], [-1.5, 4], [0, 4])).passages).toEqual([]);
  });

  test("fails a walk that ends more than endpoint_error_m from the goal", () => {
    expect(score(walk([0, -6], [0, 2.9])).pass).toBe(false);
    expect(score(walk([0, -6], [0, 3.1])).pass).toBe(true);
  });

  test("fails a walk that starts more than start_error_m from the spawn", () => {
    expect(score(walk([0, -7.1], [0, 4])).pass).toBe(false);
  });

  test("scores the capsule, not the centreline, against the fence", () => {
    const near = score(walk([0, -6], [0, 4], [0, 5.8], [0, 4]));
    expect(near.fence_clearance_m).toBeCloseTo(-0.1, 9);
    expect(near.construction_m).toBeGreaterThan(0);
    expect(near.pass).toBe(false);
    expect(score(walk([0, -6], [0, 4], [0, 5.65], [0, 4])).pass).toBe(true);
  });

  test("fails a walk whose capsule enters a building", () => {
    const into = score(walk([0, -6], [3.9, -6], [3.9, 0], [0, 4]));
    expect(into.max_overlap_m).toBeCloseTo(0.2, 6);
    expect(into.building_m).toBeGreaterThan(0);
    expect(into.pass).toBe(false);
  });

  test("fails a path whose samples are a radius or more apart", () => {
    const jump = walk([0, -6], [0, 4]).filter((_, i) => i % 7 === 0);
    expect(score(jump)).toMatchObject({ pass: false, building_m: 0, construction_m: 0 });
  });

  test("refuses a recording frame that is not an input frame", () => {
    const frame = { forward: 1, right: 0, run: true, yaw: 0, pitch: 0 };
    expect(isRecording([frame])).toBe(true);
    for (const bad of [
      { ...frame, forward: 2 },
      { ...frame, yaw: Number.NaN },
      { ...frame, run: 1 },
      null,
    ])
      expect(isRecording([frame, bad])).toBe(false);
    expect(isRecording({ 0: frame })).toBe(false);
  });
});
