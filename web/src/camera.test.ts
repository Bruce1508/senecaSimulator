import { BoxGeometry, DoubleSide, PerspectiveCamera, Ray, Vector3 } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MeshBVH } from "three-mesh-bvh";
import { expect, test } from "vitest";
import { CLEARANCE_M, HIDE_WITHIN_M, MAX_DISTANCE_M, MIN_DISTANCE_M, PlayerCamera } from "./camera";

const DT = 1 / 60;

/** Boxes given by centre and size. */
const scene = (...boxes: [centre: number[], size: number[]][]) =>
  new MeshBVH(
    mergeGeometries(
      boxes.map(([[x = 0, y = 0, z = 0], [w, h, d]]) =>
        new BoxGeometry(w, h, d).translate(x, y, z),
      ),
    ),
  );
const FLOOR: [number[], number[]] = [
  [0, -0.5, 0],
  [100, 1, 100],
];
const open = scene(FLOOR);
const EYE = new Vector3(0, 1.62, 0);

function settle(sight: PlayerCamera, collider: MeshBVH, view = { yaw: 0, pitch: 0 }, eye = EYE) {
  const camera = new PerspectiveCamera(50, 16 / 9, 0.1, 1000);
  for (let i = 0; i < 240; i++) sight.update(camera, { eye, ...view }, collider, DT);
  return camera;
}

test("first person sits exactly at the eye with the simulated look, and hides the avatar", () => {
  const sight = new PlayerCamera(false);
  const camera = settle(sight, open, { yaw: 0.7, pitch: -0.3 });
  expect(camera.position.equals(EYE)).toBe(true);
  expect([camera.rotation.x, camera.rotation.y]).toEqual([-0.3, 0.7]);
  expect(sight.showsAvatar).toBe(false);
});

test("a switch turns the view no further than the third-person tilt, moves it smoothly and never shows the avatar from inside", () => {
  const sight = new PlayerCamera(false);
  const camera = settle(sight, open);
  sight.toggle();
  const last = camera.position.clone();
  for (let i = 0; i < 60; i++) {
    sight.update(camera, { eye: EYE, yaw: 0, pitch: 0 }, open, DT);
    expect(camera.position.distanceTo(last), "a jump in the glide").toBeLessThan(0.4);
    expect(camera.rotation.y).toBe(0);
    expect(Math.abs(camera.rotation.x)).toBeLessThan(0.2);
    if (sight.showsAvatar) expect(camera.position.distanceTo(EYE)).toBeGreaterThan(HIDE_WITHIN_M);
    last.copy(camera.position);
  }
  expect(sight.showsAvatar).toBe(true);
});

test("reduced motion cuts between the views in one frame", () => {
  const sight = new PlayerCamera(false, true);
  const camera = new PerspectiveCamera();
  sight.toggle();
  sight.update(camera, { eye: EYE, yaw: 0, pitch: 0 }, open, DT);
  expect(camera.position.distanceTo(EYE)).toBeGreaterThan(3);
});

test("the wheel keeps the distance in its range, and scrolls into first person and back out", () => {
  const sight = new PlayerCamera(true);
  for (let i = 0; i < 50; i++) sight.zoom(100);
  expect(sight.distance).toBe(MAX_DISTANCE_M);
  while (sight.distance > MIN_DISTANCE_M) sight.zoom(-100);
  expect(sight.third).toBe(true);
  sight.zoom(-100);
  expect(sight.third).toBe(false);
  sight.zoom(-100);
  expect(sight.third).toBe(false);
  sight.zoom(100);
  expect([sight.third, sight.distance]).toEqual([true, MIN_DISTANCE_M]);
});

test("no wall, corner, floor or ceiling around the player gets between the camera and them, in any direction", () => {
  const room = scene(
    FLOOR,
    [
      [0, 1.5, 1.2],
      [6, 3, 0.2],
    ],
    [
      [1, 1.5, 0],
      [0.2, 3, 6],
    ],
    [
      [0, 2.3, 0],
      [6, 0.2, 6],
    ],
  );
  for (let yaw = 0; yaw < Math.PI * 2; yaw += 0.1)
    for (const pitch of [-1.2, -0.5, 0, 0.5, 1.2]) {
      const { position } = settle(new PlayerCamera(true), room, { yaw, pitch });
      const to = position.clone().sub(EYE);
      const reach = to.length();
      const at = `yaw ${yaw.toFixed(1)}, pitch ${pitch}`;
      const between = room.raycastFirst(new Ray(EYE, to.normalize()), DoubleSide, 0, reach);
      expect(between, at).toBeNull();
      // Farther from every surface than the near plane's corners reach (0.1 m ahead, at a 50° view and 16:9).
      expect(room.closestPointToPoint(position)?.distance, at).toBeGreaterThan(0.12);
    }
}, 30_000);

test("a view that turns by itself comes in ahead of a wall instead of jumping at its edge, and stays out of it", () => {
  const cornered = scene(FLOOR, [
    [3, 1.5, 1.8],
    [6, 3, 0.2],
  ]);
  /** The longest move of the camera towards or away from the eye in one frame of a turn past the wall's end. */
  const jump = (drift: number | undefined) => {
    const sight = new PlayerCamera(true);
    let yaw = -0.9;
    const camera = settle(sight, cornered, { yaw, pitch: 0 });
    let last = camera.position.distanceTo(EYE);
    let most = 0;
    for (let i = 0; i < 120; i++) {
      yaw += 1.4 * DT;
      sight.update(camera, { eye: EYE, yaw, pitch: 0, ...(drift && { drift }) }, cornered, DT);
      const away = camera.position.distanceTo(EYE);
      most = Math.max(most, Math.abs(away - last));
      last = away;
      expect(cornered.closestPointToPoint(camera.position)?.distance).toBeGreaterThan(0.12);
    }
    return most;
  };
  expect(jump(undefined), "by hand it comes in at once").toBeGreaterThan(0.8);
  expect(jump(1.4)).toBeLessThan(0.25);
});

test("a wall pulls the camera in on the first frame and lets it out over several", () => {
  const sight = new PlayerCamera(true);
  const camera = settle(sight, open);
  const walled = scene(FLOOR, [
    [0, 1.5, 2],
    [10, 3, 0.2],
  ]);
  const view = { eye: EYE, yaw: 0, pitch: 0 };
  sight.update(camera, view, walled, DT);
  expect(camera.position.z).toBeLessThanOrEqual(1.9 - CLEARANCE_M + 0.02);
  const near = camera.position.z;
  sight.update(camera, view, open, DT);
  expect(camera.position.z - near).toBeGreaterThan(0);
  expect(camera.position.z - near).toBeLessThan(0.5);
});

test("a stair step moves the third-person view up over several frames, not in one", () => {
  const sight = new PlayerCamera(true);
  const camera = settle(sight, open);
  const { y } = camera.position;
  sight.update(camera, { eye: EYE.clone().setY(1.8), yaw: 0, pitch: 0 }, open, DT);
  expect(camera.position.y - y).toBeLessThan(0.06);
  expect(settle(sight, open, undefined, EYE.clone().setY(1.8)).position.y - y).toBeCloseTo(0.18, 2);
});

test("a wall close behind the player leaves their head in the view, or hides it", () => {
  for (let gap = 0.35; gap < 3; gap += 0.05) {
    const wall = scene(FLOOR, [
      [0, 1.5, gap + 0.1],
      [10, 3, 0.2],
    ]);
    const sight = new PlayerCamera(true);
    const camera = settle(sight, wall);
    if (!sight.showsAvatar) continue;
    camera.updateMatrixWorld();
    const head = EYE.clone().project(camera);
    expect(
      Math.abs(head.x),
      `head at the edge with a wall ${gap.toFixed(2)} m behind`,
    ).toBeLessThan(0.6);
    expect(Math.abs(head.y)).toBeLessThan(0.75);
  }
});

test("running past a post does not throw the view in, but the camera does not stay in one", () => {
  const post = (z: number) =>
    scene(FLOOR, [
      [0.38, 1.5, z],
      [0.25, 3, 0.25],
    ]);
  const sight = new PlayerCamera(true);
  const camera = settle(sight, open);
  const view = { eye: EYE, yaw: 0, pitch: 0 };
  let was = camera.position.z;
  // The post goes by at a run, from beside the player to behind the camera.
  for (let z = 0.8; z < 6; z += 8 * DT) {
    sight.update(camera, view, post(z), DT);
    expect(Math.abs(camera.position.z - was), `with the post ${z.toFixed(1)} m back`).toBeLessThan(
      0.15,
    );
    was = camera.position.z;
  }
  const inside = post(settle(new PlayerCamera(true), open).position.z);
  const { position } = settle(sight, inside);
  expect(inside.closestPointToPoint(position)?.distance).toBeGreaterThan(0.12);
});

test("a wall beside the player stays between them and what is behind it, however slightly the view turns into it", () => {
  for (const x of [0.3, 0.5, 0.8])
    for (const beside of [-1, 1]) {
      const wall = scene(FLOOR, [
        [beside * (x + 0.05), 1.5, 0],
        [0.1, 3, 60],
      ]);
      for (let turn = 0; turn < 0.6; turn += 0.01) {
        const { position } = settle(new PlayerCamera(true), wall, { yaw: beside * turn, pitch: 0 });
        expect(
          beside * position.x,
          `a wall ${x} m to the side, the view turned ${turn.toFixed(2)} rad into it`,
        ).toBeLessThan(x - 0.12);
      }
      const sight = new PlayerCamera(true);
      const camera = settle(sight, wall);
      for (let turn = 0; turn < 0.6; turn += 0.01) {
        sight.update(camera, { eye: EYE, yaw: beside * turn, pitch: 0 }, wall, DT);
        expect(beside * camera.position.x, "while turning into it").toBeLessThan(x - 0.12);
      }
    }
}, 30_000);

test("a wall that ends behind the player, or is lower than their eye, is no post: the camera stays on their side", () => {
  const walls = [
    ...[0.31, 0.45, 0.7].flatMap((x) => [
      { x, start: 0.3, high: 3, pitch: 0 },
      { x: -x, start: 0.3, high: 3, pitch: 0 },
      { x: -x, start: 1.5, high: 3, pitch: 0 },
    ]),
    ...[-1, 1].map((beside) => ({ x: beside * 0.31, start: -15, high: 1.5, pitch: 0.4 })),
  ];
  for (const { x, start, high, pitch } of walls) {
    const wall = scene(FLOOR, [
      [x + Math.sign(x) * 0.05, high / 2, start + 15],
      [0.1, high, 30],
    ]);
    // Turned further, the camera looks round the wall's end from over the shoulder, as it does without the post rule.
    for (let turn = 0; turn < 0.46; turn += 0.02) {
      const { position } = settle(new PlayerCamera(true), wall, {
        yaw: Math.sign(x) * turn,
        pitch,
      });
      const to = position.clone().sub(EYE);
      const reach = to.length();
      expect(
        wall.raycastFirst(new Ray(EYE, to.normalize()), DoubleSide, 0, reach),
        `a ${high} m wall from ${start} m behind, ${x} m aside, the view turned ${turn.toFixed(2)} rad`,
      ).toBeNull();
    }
  }
}, 30_000);
