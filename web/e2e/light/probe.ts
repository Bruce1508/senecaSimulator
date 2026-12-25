import {
  Box3,
  BoxGeometry,
  DoubleSide,
  Group,
  Light,
  Mesh,
  MeshLambertMaterial,
  MeshStandardMaterial,
  type Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { backdrop, environment } from "../../src/environment";
import { NEAR_BOX_M, NEAR_MAP_PX, NEAR_STEP_TEXELS, SUN } from "../../src/sun";

type Rgb = readonly [number, number, number];

/** Displayed colours (0–255) of known surfaces in a small scene lit by `environment`. */
export interface LightReadings {
  readonly lit: Rgb;
  /** Ground in the shadow of a post 6 m, 21 m (where the near map blends into the far one), 60 m and 120 m from the view. */
  readonly post_shadows: readonly Rgb[];
  /** The same behind posts added after the first frame, when only the near map is drawn again: 6 m and 60 m away. */
  readonly late_shadows: { readonly near: Rgb; readonly far: Rgb };
  /** Share of the sky, outside 3° of the sun, burnt to white. */
  readonly sky_clipped: number;
  /** A wall beyond the fog's end and the sky it hides, towards the sun and away from it. */
  readonly haze: readonly { readonly wall: Rgb; readonly sky: Rgb }[];
  /** A grey cube in full shade, by the way each face looks. */
  readonly shade: Readonly<Record<"up" | "down" | "sunward" | "leeward", Rgb>>;
  /** A mirror in the same shade, turned to show the eye where the sun stands. */
  readonly mirror: Rgb;
}

declare global {
  interface Window {
    light?: LightReadings;
  }
}

const PX = 128;
const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(PX, PX);
document.body.append(renderer.domElement);
const gl = renderer.getContext();
const scene = new Scene();
const camera = new PerspectiveCamera(20, 1, 0.1, 4000);

/** Lambert, because the page weathers standard materials with noise. */
const grey = new MeshLambertMaterial({ color: 0x808080, side: DoubleSide });
const block = (w: number, h: number, d: number, at: Vector3) => {
  const mesh = new Mesh(new BoxGeometry(w, h, d), grey);
  mesh.position.copy(at);
  return mesh;
};
const sunward = SUN.direction.clone().setY(0).normalize();
const slope = SUN.direction.y / Math.hypot(SUN.direction.x, SUN.direction.z);
const across = SUN.across;

const render = new Group();
const ground = new Mesh(new PlaneGeometry(300, 300), grey);
ground.rotation.x = -Math.PI / 2;
// As the bake's ground: it receives shadows and casts none.
ground.userData.shadow = false;
render.add(ground);
/** Posts 4 m wide and 8 m high, so the far map's texels are small against their shadows. */
const POSTS = [6, 21, 60, 120].map((d) => across.clone().multiplyScalar(d));
const post = (at: Vector3) => block(4, 8, 4, at.clone().setY(4));
for (const at of POSTS) render.add(post(at));
/** In the shade of a wall 12 m towards the sun, above the ground; far to one side, so neither stands in another reading. */
const CUBE = across.clone().multiplyScalar(-100).setY(6);
const cube = block(2, 2, 2, CUBE);
cube.lookAt(CUBE.clone().add(sunward));
const wall = block(30, 60, 1, CUBE.clone().addScaledVector(sunward, 12).setY(30));
wall.lookAt(wall.position.clone().add(sunward));
const MIRROR = CUBE.clone().addScaledVector(across, 5);
const mirror = new Mesh(
  new BoxGeometry(2, 2, 0.2),
  new MeshStandardMaterial({ metalness: 1, roughness: 0.1 }),
);
mirror.position.copy(MIRROR);
mirror.lookAt(MIRROR.clone().add(sunward));
render.add(cube, wall, mirror);
render.updateMatrixWorld(true);
scene.add(render);

const bounds = new Box3(new Vector3(-150, -1, -150), new Vector3(150, 60, 150));
const { follow } = await environment(
  scene,
  renderer,
  render,
  {},
  false,
  bounds,
  await backdrop(renderer),
);
follow(new Vector3());

function pixels(): Uint8Array {
  renderer.render(scene, camera);
  const out = new Uint8Array(4 * PX * PX);
  gl.readPixels(0, 0, PX, PX, gl.RGBA, gl.UNSIGNED_BYTE, out);
  return out;
}

/** The mean of the middle 16 × 16 pixels, seen from `eye` towards `at`. */
function colour(eye: Vector3, at: Vector3): Rgb {
  camera.up.set(0, Math.abs(eye.y - at.y) > 0.9 * eye.distanceTo(at) ? 0 : 1, 0);
  if (camera.up.y === 0) camera.up.copy(sunward);
  camera.position.copy(eye);
  camera.lookAt(at);
  const all = pixels();
  const sum = [0, 0, 0];
  for (let y = PX / 2 - 8; y < PX / 2 + 8; y++)
    for (let x = PX / 2 - 8; x < PX / 2 + 8; x++)
      for (const c of [0, 1, 2]) sum[c] = (sum[c] ?? 0) + (all[4 * (y * PX + x) + c] ?? 0);
  return [(sum[0] ?? 0) / 256, (sum[1] ?? 0) / 256, (sum[2] ?? 0) / 256];
}

const above = (at: Vector3) => colour(at.clone().setY(12), at);
/** The ground 6 m behind a post, inside its shadow at every sun this page is used with. */
const behind = (post: Vector3) => post.clone().addScaledVector(sunward, -Math.min(6, 4 / slope));

const lit = above(across.clone().multiplyScalar(-20));
const post_shadows = POSTS.map((at) => above(behind(at)));

const [lateNear, lateFar] = [across.clone().multiplyScalar(-6), across.clone().multiplyScalar(-60)];
for (const at of [lateNear, lateFar]) {
  const late = post(at);
  late.castShadow = true;
  scene.add(late);
}
// Into the next cell of the near box, which draws the near map again.
follow(across.clone().multiplyScalar((-NEAR_STEP_TEXELS * NEAR_BOX_M) / NEAR_MAP_PX));

/** Reads with nothing but the sky (and `extra`) in the scene, the late posts and plants out of the way too. */
function alone<T>(read: () => T, ...extra: Object3D[]): T {
  const hidden = scene.children.filter((child) => child.visible && !(child instanceof Light));
  for (const child of hidden) child.visible = false;
  if (extra.length > 0) scene.add(...extra);
  const out = read();
  scene.remove(...extra);
  for (const child of hidden) child.visible = true;
  return out;
}

/** Eight views around, from the horizon to 50° up. */
function clippedSky(): number {
  camera.fov = 50;
  camera.updateProjectionMatrix();
  camera.up.set(0, 1, 0);
  camera.position.set(0, 2, 0);
  let [white, all] = [0, 0];
  const ray = new Vector3();
  for (let turn = 0; turn < 8; turn++) {
    const yaw = (turn * Math.PI) / 4;
    camera.lookAt(Math.sin(yaw), 2 + Math.tan(Math.PI / 7.2), Math.cos(yaw));
    const seen = pixels();
    for (let i = 0; i < PX * PX; i++) {
      ray.set((2 * ((i % PX) + 0.5)) / PX - 1, (2 * (Math.floor(i / PX) + 0.5)) / PX - 1, 0.5);
      if (ray.unproject(camera).sub(camera.position).angleTo(SUN.direction) < Math.PI / 60)
        continue;
      all++;
      if ([0, 1, 2].every((c) => (seen[4 * i + c] ?? 0) >= 250)) white++;
    }
  }
  camera.fov = 20;
  camera.updateProjectionMatrix();
  return white / all;
}

/** Called last: whichever frame is drawn first after `follow` redraws the near map with what the scene then holds. */
const hazeWalls = () =>
  [1, -1].map((side) => {
    const far = block(
      400,
      400,
      1,
      sunward
        .clone()
        .multiplyScalar(1000 * side)
        .setY(50),
    );
    far.lookAt(0, 50, 0);
    const eye = new Vector3(0, 2, 0);
    // 3° up: the middle of the band the fog takes its colour from.
    const at = far.position.clone().setY(2 + 1000 * Math.tan(Math.PI / 60));
    return { wall: alone(() => colour(eye, at), far), sky: alone(() => colour(eye, at)) };
  });

window.light = {
  lit,
  post_shadows,
  late_shadows: { near: above(behind(lateNear)), far: above(behind(lateFar)) },
  shade: {
    up: colour(CUBE.clone().add(new Vector3(0, 5, 0)), CUBE),
    down: colour(CUBE.clone().add(new Vector3(0, -5, 0)), CUBE),
    sunward: colour(CUBE.clone().addScaledVector(sunward, 5), CUBE),
    leeward: colour(CUBE.clone().addScaledVector(sunward, -5), CUBE),
  },
  // The sun's direction mirrored in an upright face: as far towards the sun, and as much below as the sun is above.
  mirror: colour(
    MIRROR.clone()
      .addScaledVector(sunward, 5)
      .setY(MIRROR.y - 5 * slope),
    MIRROR,
  ),
  sky_clipped: alone(clippedSky),
  haze: hazeWalls(),
};
document.body.dataset.light = "done";
