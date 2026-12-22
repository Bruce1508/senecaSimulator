import {
  Box3,
  Color,
  DirectionalLight,
  Euler,
  HemisphereLight,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Input } from "./input";
import { DT, FixedStep, start } from "./loop";
import { interpolate, type State, step } from "./sim";
import { loadWorld, type World } from "./world";

/** A press that moves further than this before release is an orbit drag, not a click into walk mode. */
const CLICK_SLOP_PX = 4;

const status = document.querySelector<HTMLElement>("#status");
if (status === null) throw new Error("index.html has no #status element");
document.body.dataset.state = "loading";

/**
 * Renders the world (already in the runtime frame: X east, Y up, Z south) behind an orbit debug camera. A click
 * walks from the current view on the fixed-step loop (WASD or arrows, Shift runs, mouse look under pointer lock);
 * Escape returns to orbit.
 */
function view({ manifest, render }: World): number {
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  const canvas = renderer.domElement;
  document.body.append(canvas);

  const scene = new Scene();
  scene.background = new Color(0xc9d6e3);
  const sun = new DirectionalLight(0xffffff, 2.5);
  sun.position.set(0.4, 1, 0.3);
  scene.add(new HemisphereLight(0xe8f0ff, 0x5a5040, 1.5), sun, render);

  const bounds = new Box3(new Vector3(...manifest.bounds.min), new Vector3(...manifest.bounds.max));
  const centre = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3()).length();
  const camera = new PerspectiveCamera(
    50,
    window.innerWidth / window.innerHeight,
    size / 1000,
    size * 10,
  );
  camera.position.copy(centre).addScaledVector(new Vector3(0.45, 0.5, 0.75), size);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(centre);
  controls.update();
  const draw = () => renderer.render(scene, camera);
  controls.addEventListener("change", draw);
  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    draw();
  });

  const input = new Input();
  window.addEventListener("keydown", (e) => input.key(e.code, true));
  window.addEventListener("keyup", (e) => input.key(e.code, false));
  window.addEventListener("blur", () => input.clear());
  document.addEventListener("mousemove", (e) => {
    if (document.pointerLockElement === canvas) input.look(e.movementX, e.movementY);
  });

  let walk: FixedStep<State> | undefined;
  let reach = 0;
  const enterWalk = () => {
    const { x: pitch, y: yaw } = new Euler().setFromQuaternion(camera.quaternion, "YXZ");
    const { x, y, z } = camera.position;
    walk = new FixedStep<State>({ position: [x, y, z], yaw, pitch });
    reach = camera.position.distanceTo(controls.target);
    controls.enabled = false;
    input.clear();
    document.body.dataset.mode = "walk";
  };
  const leaveWalk = () => {
    walk = undefined;
    const ahead = camera.getWorldDirection(new Vector3()).multiplyScalar(reach);
    controls.target.copy(camera.position).add(ahead);
    controls.enabled = true;
    controls.update();
    input.clear();
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    document.body.dataset.mode = "orbit";
  };
  let pressedAt: [number, number] = [0, 0];
  canvas.addEventListener("pointerdown", (e) => {
    pressedAt = [e.clientX, e.clientY];
  });
  canvas.addEventListener("click", (e) => {
    const [x, y] = pressedAt;
    if (walk !== undefined || Math.hypot(e.clientX - x, e.clientY - y) > CLICK_SLOP_PX) return;
    enterWalk();
    // Without the lock (refused, or a headless browser) the keys still walk; only mouse look needs it.
    Promise.resolve(canvas.requestPointerLock()).catch((error: unknown) =>
      console.warn("pointer lock refused:", error),
    );
  });
  document.addEventListener("pointerlockchange", () => {
    const locked = document.pointerLockElement === canvas;
    if (locked && walk === undefined) document.exitPointerLock();
    else if (!locked && walk !== undefined) leaveWalk();
  });
  window.addEventListener("keydown", (e) => {
    if (e.code === "Escape" && walk !== undefined) leaveWalk();
  });
  document.body.dataset.mode = "orbit";

  draw();
  start((elapsed) => {
    if (walk === undefined) return;
    const alpha = walk.advance(elapsed, (state) => step(state, input.sample(), DT, manifest));
    const pose = interpolate(walk.previous, walk.current, alpha);
    camera.position.set(...pose.position);
    camera.rotation.set(pose.pitch, pose.yaw, 0, "YXZ");
    draw();
  });
  return renderer.info.render.triangles;
}

try {
  const world = await loadWorld(new URL(".", window.location.href));
  document.body.dataset.triangles = String(view(world));
  status.textContent = `world ${world.manifest.world_version}`;
  document.body.dataset.state = "playing";
  performance.mark("playable");
} catch (error: unknown) {
  status.textContent = error instanceof Error ? error.message : String(error);
  status.setAttribute("role", "alert");
  document.body.dataset.state = "error";
}
