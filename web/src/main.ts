import {
  Box3,
  DoubleSide,
  Euler,
  Matrix4,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { load } from "./avatar/appearance";
import { type Avatar, createAvatar, workerBuilder } from "./avatar/build";
import { Creator } from "./avatar/creator";
import { Figure } from "./avatar/figure";
import { PlayerCamera } from "./camera";
import { groundCos, type SimWorld } from "./capsule";
import type { Vec3 } from "./contracts";
import { environment } from "./environment";
import { byId, hud } from "./hud";
import { Input } from "./input";
import { DT, FixedStep, start } from "./loop";
import { begin, type Play, play } from "./objective";
import {
  emptySamples,
  gpuTimer,
  type PerfSamples,
  parseStop,
  perfRun,
  type Stop,
  shadowPassCalls,
} from "./perf";
import { checkpoints, feet, isRecording, scoreRoute, spawnState } from "./route";
import { atRest, CROUCHED, type InputFrame, interpolate, type State } from "./sim";
import { AVATAR_LAYER, NEAR_BOX_M } from "./sun";
import { loadWorld, type World } from "./world";

/** A press that moves further than this before release is an orbit drag, not a click into walk mode. */
const CLICK_SLOP_PX = 4;

const status = byId("status", HTMLElement);
document.body.dataset.state = "loading";

/**
 * Renders the world (already in the runtime frame: X east, Y up, Z south). A world with a gameplay block starts the
 * player at its spawn, facing the goal; one without starts in an orbit debug camera. The player walks on the
 * fixed-step loop (WASD or arrows, Shift runs, mouse look under pointer lock after a click) with the capsule
 * controller; Escape returns to orbit, where a click on walkable ground stands the player there. The steps also count
 * the objective's time and decide its arrival (`play`), which the HUD shows. With a `recording` the steps take its
 * frames instead of the keys, and when it runs out the page publishes the walked route's score on `window.route`
 * and sets `data-route="done"`; with `?perf` too, it also publishes the frame, step, draw-call and memory
 * measurements of the replay on `window.perf`. `?stop=x,y,z,yaw,pitch` fixes the camera there: without a replay it is a
 * still view (screenshots). With `?perf`, STOP_FRAMES are timed at that camera, at once or after the replay, and
 * published on `window.perfStop` with `data-stop="done"`.
 *
 * The `avatar` stands in for the player once it is built: seen over the shoulder, or only by its shadow in first
 * person (V or the wheel switches), and dressed in the creator (C), which pauses the steps while it is open.
 */
function view(
  { manifest, render, collider, plants: records }: World,
  recording: readonly InputFrame[] | undefined,
  avatar: Avatar | Promise<Avatar> | undefined,
): number {
  const sim: SimWorld = { agent: manifest.agent, collider };
  const { gameplay } = manifest;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const update = hud(manifest);
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  const canvas = renderer.domElement;
  // Focusable by script only: a closed creator hands the keys back to the page.
  canvas.tabIndex = -1;
  document.body.append(canvas);
  // three.js uploads its meshes again after a lost context, but not what was drawn once at load (sky light, far trees).
  canvas.addEventListener("webglcontextrestored", () => window.location.reload());

  const params = new URLSearchParams(window.location.search);
  // Wrapped before the first frame, which draws both sun maps.
  const shadowPass = params.has("perf") ? shadowPassCalls(renderer) : undefined;
  const scene = new Scene();
  scene.add(render);
  // A replay for the tests is watched by nobody, so its plants stand still; `?perf` measures them moving.
  const wind = !calm && (recording === undefined || params.has("perf"));
  const bounds = new Box3(new Vector3(...manifest.bounds.min), new Vector3(...manifest.bounds.max));
  const { follow, shadeAvatar, plants } = environment(
    scene,
    renderer,
    render,
    records,
    wind,
    bounds,
  );

  const centre = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3()).length();
  const orbitNear = size / 1000;
  const camera = new PerspectiveCamera(
    50,
    window.innerWidth / window.innerHeight,
    orbitNear,
    size * 10,
  );
  camera.position.copy(centre).addScaledVector(new Vector3(0.45, 0.5, 0.75), size);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(centre);
  controls.update();
  let walk: FixedStep<Play> | undefined;
  const sight = new PlayerCamera(false, calm);
  let figure: Figure | undefined;
  let creator: Creator | undefined;
  /** The play when walk mode was left: walking again keeps its steps and arrival. */
  let left: Play | undefined;
  const ahead = new Vector3();
  const drawnFrom = new Matrix4();
  /** Seconds the plants have moved in the wind. */
  let time = 0;
  /** The middle of the figure's body. */
  const middle = () => {
    const at = figure?.avatar.group.position.clone() ?? new Vector3();
    at.y += manifest.agent.height_m / 2;
    return at;
  };
  /** Renders a frame with the shadow box on what the view shows: ahead of the walker, or around the orbit target. */
  const draw = () => {
    if (walk === undefined) follow(controls.target);
    else {
      camera.getWorldDirection(ahead).setY(0).normalize();
      follow(ahead.multiplyScalar(NEAR_BOX_M / 3).add(camera.position));
    }
    if (figure !== undefined) {
      const { group } = figure.avatar;
      group.visible = walk !== undefined;
      // Hidden from this camera alone, the avatar still casts the player's shadow in first person.
      if (creator?.open || sight.showsAvatar) camera.layers.enable(AVATAR_LAYER);
      else camera.layers.disable(AVATAR_LAYER);
      // Out of walk mode too: its map keeps the last shadow drawn into it.
      shadeAvatar(middle());
    }
    const shown = walk !== undefined && !creator?.open && sight.showsAvatar;
    plants.update(camera, time, shown ? middle() : undefined);
    renderer.render(scene, camera);
    drawnFrom.copy(camera.matrixWorld);
  };
  controls.addEventListener("change", draw);
  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    draw();
  });

  const input = new Input();
  // Keys pressed on the completion card or the credits neither walk the player behind them nor leave walk mode.
  const dialogOf = (e: KeyboardEvent) =>
    e.target instanceof Element ? e.target.closest("dialog[open]") : null;
  const onDialog = (e: KeyboardEvent) => dialogOf(e) !== null;
  window.addEventListener("keydown", (e) => {
    // Space on a focused button presses the button.
    const presses = e.code === "Space" && e.target instanceof HTMLButtonElement;
    if (!onDialog(e) && !presses) input.key(e.code, true);
  });
  window.addEventListener("keyup", (e) => input.key(e.code, false));
  window.addEventListener("blur", () => input.clear());
  document.addEventListener("mousemove", (e) => {
    if (document.pointerLockElement === canvas) input.look(e.movementX, e.movementY);
  });

  let reach = 0;
  const raycaster = new Raycaster();
  /** The walkable point under the pointer, if any: the first collision hit whose face is within the slope limit. */
  const groundAt = (clientX: number, clientY: number): Vector3 | undefined => {
    const rect = canvas.getBoundingClientRect();
    const ndc = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(ndc, camera);
    const hit = collider.raycastFirst(raycaster.ray, DoubleSide);
    const normal = hit?.face?.normal.clone();
    if (hit === null || normal === undefined) return undefined;
    if (normal.dot(raycaster.ray.direction) > 0) normal.negate();
    return normal.y >= groundCos(manifest.agent) ? hit.point : undefined;
  };
  const motion = (state: State) => ({
    feet: new Vector3(...feet(state, manifest.agent)),
    yaw: state.yaw,
    pitch: state.pitch,
    grounded: state.grounded,
    crouch: (1 - state.height) / (1 - CROUCHED),
    traverse: state.traverse,
  });
  /** Puts the camera, and the avatar, where `state` is, `elapsed` seconds after the last frame. */
  const pose = (state: State, elapsed = 0) => {
    const { yaw, pitch } = state;
    const eye = new Vector3(...state.position);
    eye.y += state.lag - (1 - state.height) * manifest.agent.height_m;
    sight.update(camera, { eye, yaw, pitch }, collider, elapsed);
    figure?.follow(motion(state), elapsed);
  };
  const enterWalk = (state: State) => {
    walk = new FixedStep(begin(state, manifest.agent, gameplay, left?.steps, left?.arrived_step));
    reach = camera.position.distanceTo(controls.target);
    // A near plane inside the capsule radius, so a wall the player touches is not clipped open.
    camera.near = manifest.agent.radius_m / 3;
    camera.updateProjectionMatrix();
    controls.enabled = false;
    input.clear();
    sight.reset();
    figure?.resume(motion(state));
    pose(state);
    // Drawn before the mode says so: the loop only redraws on its next frame.
    draw();
    document.body.dataset.mode = "walk";
  };
  const leaveWalk = () => {
    if (creator?.open) creator.cancel();
    left = walk?.current;
    walk = undefined;
    camera.near = orbitNear;
    camera.updateProjectionMatrix();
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
  // Without the lock (refused, or a headless browser) the keys still walk; only mouse look needs it.
  const lock = () =>
    Promise.resolve(canvas.requestPointerLock()).catch((error: unknown) =>
      console.warn("pointer lock refused:", error),
    );
  canvas.addEventListener("click", (e) => {
    // A replay walks only from the spawn, and a measured camera stays put: a click must neither take the lock nor move them.
    if (recording !== undefined || perf !== undefined || creator?.open) return;
    if (walk !== undefined) {
      if (document.pointerLockElement !== canvas) lock();
      return;
    }
    const [x, y] = pressedAt;
    if (Math.hypot(e.clientX - x, e.clientY - y) > CLICK_SLOP_PX) return;
    const at = groundAt(e.clientX, e.clientY);
    if (at === undefined) return;
    const { y: yaw } = new Euler().setFromQuaternion(camera.quaternion, "YXZ");
    const eye = at.y + manifest.agent.eye_height_m;
    enterWalk(atRest([at.x, eye, at.z], yaw));
    lock();
  });
  document.addEventListener("pointerlockchange", () => {
    const locked = document.pointerLockElement === canvas;
    // A lock can be granted after the walk that asked for it has ended or the creator has opened.
    if (locked && (walk === undefined || creator?.open)) document.exitPointerLock();
    else if (!locked && walk !== undefined && !creator?.open) leaveWalk();
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (walk === undefined) return;
      e.preventDefault();
      const pixels = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 33 : e.deltaY;
      if (creator?.open) creator.zoom(pixels);
      else if (figure !== undefined) sight.zoom(pixels);
    },
    { passive: false },
  );
  /** Opens the creator around the player, who first stands on the ground below the view if it was in orbit. */
  const openCreator = () => {
    if (creator === undefined || creator.open) return;
    if (walk === undefined) {
      const { clientWidth, clientHeight } = canvas;
      const at = left === undefined ? groundAt(clientWidth / 2, clientHeight / 2) : undefined;
      const eye = manifest.agent.eye_height_m;
      if (left !== undefined) enterWalk(left.player);
      else if (at !== undefined) enterWalk(atRest([at.x, at.y + eye, at.z], 0, 0, true));
      else return;
    }
    if (walk === undefined) return;
    const { player } = walk.current;
    creator.show(motion(player).feet);
    input.clear();
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  };
  const characterButton = byId("character-open", HTMLButtonElement);
  characterButton.addEventListener("click", openCreator);
  window.addEventListener("keydown", (e) => {
    if (e.code === "Escape" && creator?.open) {
      const dialog = dialogOf(e);
      if (dialog === null || dialog.id === "creator") creator.cancel();
      return;
    }
    if (onDialog(e) || creator?.open || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === "Escape" && walk !== undefined) leaveWalk();
    else if (e.code === "KeyV" && walk !== undefined && figure !== undefined) sight.toggle();
    else if (e.code === "KeyC") openCreator();
  });
  document.body.dataset.mode = "orbit";
  const stop = parseStop(window.location.search);
  const aim = (at: Stop) => {
    camera.position.set(...at.position);
    camera.rotation.set(at.pitch, at.yaw, 0, "YXZ");
  };
  if (stop !== undefined && recording === undefined) {
    aim(stop);
    camera.updateMatrixWorld();
    controls.enabled = false;
    controls.target
      .copy(camera.position)
      .addScaledVector(camera.getWorldDirection(ahead), NEAR_BOX_M / 3);
    document.body.dataset.mode = "stop";
  } else if (gameplay !== undefined) enterWalk(spawnState(gameplay, manifest.agent));

  let next = 0;
  const walked: Vec3[] = [];
  const perf =
    shadowPass !== undefined && (recording !== undefined || stop !== undefined)
      ? {
          samples: emptySamples(),
          shadows: shadowPass,
          timed: gpuTimer(renderer.getContext() as WebGL2RenderingContext),
        }
      : undefined;
  let stopSamples = perf !== undefined && recording === undefined ? emptySamples() : undefined;
  let stopFrames = 0;
  type Perf = NonNullable<typeof perf>;
  const sampleStop = (elapsed: number, samples: PerfSamples, { shadows, timed }: Perf) => {
    if (document.body.dataset.stop === "done") return;
    const gpu = timed(draw);
    stopFrames++;
    if (elapsed > 0 && stopFrames > STOP_WARMUP_FRAMES) {
      samples.frame_ms.push(elapsed * 1000);
      samples.calls.push(renderer.info.render.calls);
      samples.shadow_calls.push(shadows.frame());
      samples.triangles.push(renderer.info.render.triangles);
      samples.gpu.push(gpu);
    }
    if (stopFrames === STOP_WARMUP_FRAMES + STOP_FRAMES) {
      window.perfStop = perfRun(samples, scene, renderer, shadows.load());
      document.body.dataset.stop = "done";
    }
  };
  const stepOnce = (state: Play): Play => {
    if (recording === undefined) return play(state, input.sample(), DT, sim, gameplay);
    const frame = recording[next];
    if (frame === undefined) return state;
    next++;
    const begun = performance.now();
    const after = play(state, frame, DT, sim, gameplay);
    perf?.samples.step_ms.push(performance.now() - begun);
    walked.push(feet(after.player, manifest.agent));
    return after;
  };
  if (recording !== undefined && walk !== undefined)
    walked.push(feet(walk.current.player, manifest.agent));

  const arrive = (built: Avatar) => {
    figure = new Figure(built, collider, !calm);
    scene.add(built.group);
    if (walk !== undefined) figure.resume(motion(walk.current.player));
    sight.third = params.get("view") !== "first";
    document.body.dataset.avatar = "ready";
    if (perf !== undefined) return;
    characterButton.hidden = false;
    creator = new Creator(byId("creator", HTMLDialogElement), figure, canvas, (note) => {
      camera.clearViewOffset();
      if (note !== "") status.textContent = note;
      input.clear();
      if (walk !== undefined) figure?.resume(motion(walk.current.player));
      canvas.focus();
    });
  };
  if (avatar instanceof Promise)
    avatar.then(
      async (built) => {
        // Its shaders compile before it is shown, so its first frame is not a long one.
        await renderer.compileAsync(built.group, camera, scene);
        arrive(built);
      },
      (error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        status.textContent = `Your character could not be made (${reason}); you can still walk.`;
      },
    );
  else if (avatar !== undefined) arrive(avatar);

  if (walk === undefined) draw();
  start((elapsed) => {
    if (stopSamples !== undefined && perf !== undefined)
      return sampleStop(elapsed, stopSamples, perf);
    if (walk === undefined || document.body.dataset.route === "done") return;
    if (creator?.open) {
      time += elapsed;
      creator.frame(camera, collider, manifest.agent.height_m, elapsed);
      return draw();
    }
    let alpha = 0;
    // A replay for the tests steps one simulated second per frame whatever the clock says, so its wall time does not
    // scale with render cost (CI renders in software); `?perf` keeps the real clock it measures.
    if (recording !== undefined && perf === undefined)
      for (let n = 0; n < REPLAY_STEPS_PER_FRAME; n++) alpha = walk.advance(DT, stepOnce);
    else alpha = walk.advance(elapsed, stepOnce);
    pose(interpolate(walk.previous.player, walk.current.player, alpha), elapsed);
    // Only the wind moves the scene, so without it, as in orbit mode, a walker standing still draws nothing; `?perf`
    // draws every frame it times.
    time += elapsed;
    camera.updateMatrixWorld();
    const gpu = perf?.timed(draw);
    if (
      gpu === undefined &&
      (plants.moves || figure?.moves || !camera.matrixWorld.equals(drawnFrom))
    )
      draw();
    update(walk.current);
    if (perf !== undefined && elapsed > 0) {
      const { samples, shadows } = perf;
      samples.frame_ms.push(elapsed * 1000);
      samples.calls.push(renderer.info.render.calls);
      samples.shadow_calls.push(shadows.frame());
      samples.triangles.push(renderer.info.render.triangles);
      if (gpu !== undefined) samples.gpu.push(gpu);
    }
    if (recording !== undefined && gameplay !== undefined && next === recording.length) {
      pose(walk.current.player);
      draw();
      window.route = {
        score: scoreRoute(walked, sim, manifest.fences, gameplay),
        checkpoints: checkpoints(walked),
      };
      if (perf !== undefined)
        window.perf = perfRun(perf.samples, scene, renderer, perf.shadows.load());
      if (perf !== undefined && stop !== undefined) {
        aim(stop);
        stopSamples = emptySamples();
      }
      document.body.dataset.route = "done";
    }
  });
  return renderer.info.render.triangles;
}

/** Async, so that a browser that refuses the worker rejects like any other failed build. */
const makeAvatar = async (height: number): Promise<Avatar> =>
  createAvatar(load(), height, workerBuilder());

const REPLAY_STEPS_PER_FRAME = 60;
/** At a `?stop=` camera: frames drawn before sampling starts (texture upload, shadow map), then frames timed. */
const STOP_WARMUP_FRAMES = 30;
const STOP_FRAMES = 300;

/** The recording named by `?replay=`, on this origin, or undefined without one. */
async function loadRecording(): Promise<InputFrame[] | undefined> {
  const name = new URLSearchParams(window.location.search).get("replay");
  if (name === null) return undefined;
  const url = new URL(name, window.location.href);
  if (url.origin !== window.location.origin) throw new Error(`replay ${name}: not on this origin`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`replay ${url.pathname}: HTTP ${response.status}`);
  const recording: unknown = await response.json();
  if (!isRecording(recording)) throw new Error(`replay ${url.pathname} is not a recording`);
  return recording;
}

try {
  const [world, recording] = await Promise.all([
    loadWorld(new URL(".", window.location.href)),
    loadRecording(),
  ]);
  if (recording !== undefined && world.manifest.gameplay === undefined) {
    throw new Error("replay needs a world with a gameplay block (spawn and goal)");
  }
  // A replay for the tests is watched by nobody and a still view shows the campus alone; `?perf` measures a replay with
  // the avatar, which is built before it starts.
  const params = new URLSearchParams(window.location.search);
  const measured = recording !== undefined && params.has("perf");
  const avatar =
    measured || (recording === undefined && !params.has("stop"))
      ? makeAvatar(world.manifest.agent.height_m)
      : undefined;
  document.body.dataset.triangles = String(
    view(world, recording, measured ? await avatar : avatar),
  );
  status.textContent = `world ${world.manifest.world_version}`;
  document.body.dataset.state = "playing";
  performance.mark("playable");
} catch (error: unknown) {
  status.textContent = error instanceof Error ? error.message : String(error);
  status.setAttribute("role", "alert");
  document.body.dataset.state = "error";
}
