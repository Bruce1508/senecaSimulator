import {
  Box3,
  DoubleSide,
  Euler,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import * as accounts from "./account/entry";
import { wardrobe } from "./account/wardrobe";
import { type Appearance, encode, load, save } from "./avatar/appearance";
import { type Avatar, createAvatar, workerBuilder } from "./avatar/build";
import { Creator } from "./avatar/creator";
import { Figure } from "./avatar/figure";
import { PlayerCamera } from "./camera";
import { groundCos, type SimWorld } from "./capsule";
import { compiled } from "./compile";
import type { Vec3 } from "./contracts";
import { byId } from "./dom";
import { type Backdrop, backdrop, environment } from "./environment";
import { Follow } from "./follow";
import { hud } from "./hud";
import { Input } from "./input";
import { DT, FixedStep, start } from "./loop";
import { timed } from "./marks";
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
import { Profile } from "./profile";
import { checkpoints, feet, isRecording, scoreRoute, spawnState } from "./route";
import * as shell from "./shell";
import { atRest, CROUCHED, type InputFrame, interpolate, type State } from "./sim";
import { AVATAR_LAYER, NEAR_BOX_M } from "./sun";
import { loadManifest, loadWorld, type World } from "./world";

/** A press that moves further than this before release is an orbit drag, not a click into walk mode. */
const CLICK_SLOP_PX = 4;

const status = byId("status", HTMLElement);
const say = (text: string) => {
  if (__PUBLIC__) shell.note(text);
  else status.textContent = text;
};
document.body.dataset.state = "loading";

/** What the address asks for: `?replay`, `?stop`, `?perf`, `?profile` and `?view` are for development, so the public page asks for nothing. */
const SEARCH = __PUBLIC__ ? "" : window.location.search;
const asked = new URLSearchParams(SEARCH);
// `?perf` times the GPU itself, and two such timers cannot nest.
const profile = asked.has("profile") && !asked.has("perf") ? new Profile() : undefined;
/** Runs `work`, timed as a part of the frame while the visit is profiled. */
const part = <T>(name: string, work: () => T): T =>
  profile === undefined ? work() : profile.part(name, work);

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
async function view(
  { manifest, render, collider, seen, plants: records }: World,
  recording: readonly InputFrame[] | undefined,
  avatar: Avatar | Promise<Avatar> | undefined,
  { renderer, behind }: Stage,
): Promise<number> {
  const sim: SimWorld = { agent: manifest.agent, collider };
  const { gameplay } = manifest;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const update = hud(manifest);
  const params = new URLSearchParams(SEARCH);
  // Wrapped before the first frame, which draws both sun maps.
  const shadowPass = params.has("perf") ? shadowPassCalls(renderer) : undefined;
  const scene = new Scene();
  scene.add(render);
  // A replay for the tests is watched by nobody, so its plants stand still; `?perf` measures them moving.
  const wind = !calm && (recording === undefined || params.has("perf"));
  const bounds = new Box3(new Vector3(...manifest.bounds.min), new Vector3(...manifest.bounds.max));
  const { follow, shadeAvatar, plants } = await environment(
    scene,
    renderer,
    render,
    records,
    wind,
    bounds,
    behind,
  );
  // Before the character can say that it could not be made, which this would otherwise replace.
  if (!__PUBLIC__) status.textContent = `world ${manifest.world_version}`;

  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  profile?.watch(renderer, scene);
  const canvas = renderer.domElement;
  // Focusable by script only: a closed creator hands the keys back to the page.
  canvas.tabIndex = -1;
  document.body.append(canvas);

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
  const tracking = new Follow();
  let figure: Figure | undefined;
  let creator: Creator | undefined;
  /** The play when walk mode was left: walking again keeps its steps and arrival. */
  let left: Play | undefined;
  /** Whether the steps wait for the visitor: on the public page behind the title, the pause menu and the arrival card. */
  let held = __PUBLIC__;
  const arrival = byId("complete", HTMLDialogElement);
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
    part("vegetation", () => plants.update(camera, time, shown ? middle() : undefined));
    const submit = () => renderer.render(scene, camera);
    if (profile === undefined) submit();
    else profile.drawn(submit, renderer, camera, plants.work);
    drawnFrom.copy(camera.matrixWorld);
  };
  controls.addEventListener("change", draw);
  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    draw();
  });

  let input = new Input();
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
  window.addEventListener("blur", () => {
    input.clear();
    if (__PUBLIC__) suspend();
  });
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
    const hit = seen.raycastFirst(raycaster.ray, DoubleSide);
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
    part("camera", () =>
      sight.update(camera, { eye, yaw, pitch, drift: tracking.rate }, seen, elapsed),
    );
    part("pose", () => figure?.follow(motion(state), elapsed));
  };
  /** Shows the view the player has, without a glide to it: behind a menu no frame moves the camera there. */
  const settle = () => {
    if (walk === undefined) return;
    sight.reset();
    pose(walk.current.player);
    draw();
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
    tracking.reset();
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
  // Without the lock (refused, or a headless browser) the keys still walk; only mouse look needs it, and on the public
  // page a drag looks around too.
  let locking = false;
  const lock = async () => {
    // A second request while the first is pending can end in no lock at all, which would pause the game.
    if (locking) return;
    locking = true;
    try {
      await canvas.requestPointerLock();
    } catch (error: unknown) {
      console.warn("pointer lock refused:", error);
    }
    locking = false;
  };
  /** Stops the steps where they are and shows the pause menu; the camera and the time stay. */
  const suspend = () => {
    if (held || creator?.open) return;
    held = true;
    input.clear();
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    shell.paused();
    if (__ACCOUNTS_ENTRY__) accounts.rest();
  };
  const resume = () => {
    // The creator that a failure closes would otherwise start the game again behind the message.
    if (document.body.dataset.state === "error") return;
    held = false;
    input.clear();
    canvas.focus();
    void lock();
  };
  canvas.addEventListener("click", (e) => {
    // A replay walks only from the spawn, and a measured camera stays put: a click must neither take the lock nor move them.
    if (recording !== undefined || perf !== undefined || creator?.open) return;
    const [x, y] = pressedAt;
    const dragged = Math.hypot(e.clientX - x, e.clientY - y) > CLICK_SLOP_PX;
    if (walk !== undefined) {
      if (document.pointerLockElement !== canvas && !(__PUBLIC__ && dragged)) void lock();
      return;
    }
    if (dragged) return;
    const at = groundAt(e.clientX, e.clientY);
    if (at === undefined) return;
    const { y: yaw } = new Euler().setFromQuaternion(camera.quaternion, "YXZ");
    const eye = at.y + manifest.agent.eye_height_m;
    enterWalk(atRest([at.x, eye, at.z], yaw));
    void lock();
  });
  document.addEventListener("pointerlockchange", () => {
    const locked = document.pointerLockElement === canvas;
    // A lock can be granted after the walk that asked for it has ended or paused, or the creator has opened.
    if (locked && (walk === undefined || held || creator?.open)) document.exitPointerLock();
    else if (!locked && __PUBLIC__) suspend();
    else if (!locked && walk !== undefined && !creator?.open) leaveWalk();
  });
  if (__PUBLIC__) {
    canvas.addEventListener("pointermove", (e) => {
      if (held || creator?.open || (e.buttons & 1) === 0) return;
      if (document.pointerLockElement !== canvas) input.look(e.movementX, e.movementY);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") suspend();
    });
    canvas.addEventListener("webglcontextlost", () => {
      held = true;
    });
  }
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
  /** Puts on the look that waited for the game to stand still, just before the creator opens or the walk goes on. */
  const redress = () => {
    const was = held;
    held = true;
    accounts.rest();
    held = was;
  };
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
    // What is changed in the creator belongs to whoever is signed in, so it opens on their character.
    if (__ACCOUNTS_ENTRY__) redress();
    creator.show(motion(player).feet);
    input.clear();
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  };
  const characterButton = byId("character-open", HTMLButtonElement);
  // On the public page the menu that holds this button closes first (`shell.open`).
  if (!__PUBLIC__) characterButton.addEventListener("click", openCreator);
  window.addEventListener("keydown", (e) => {
    if (e.code === "Escape" && creator?.open) {
      const dialog = dialogOf(e);
      if (dialog === null || dialog.id === "creator") creator.cancel();
      return;
    }
    if (onDialog(e) || creator?.open || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (__PUBLIC__ && held) return;
    if (e.code === "Escape" && __PUBLIC__) {
      // The same key press would otherwise go on to close the menu it opens.
      e.preventDefault();
      suspend();
    } else if (__PUBLIC__ && e.code === "KeyH") {
      suspend();
      shell.help();
    } else if (e.code === "Escape" && walk !== undefined) leaveWalk();
    else if (e.code === "KeyV" && walk !== undefined && figure !== undefined) sight.toggle();
    else if (e.code === "KeyC") openCreator();
  });
  document.body.dataset.mode = "orbit";
  const stop = parseStop(SEARCH);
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
    if (recording === undefined) {
      const frame = input.sample();
      // The eye's own view turns only by hand, and so does every view of a visitor who prefers reduced motion.
      const turns = sight.third && !calm;
      const steered = tracking.steer(frame, state.player, DT, turns);
      const after = play(state, steered, DT, sim, gameplay);
      if (__PUBLIC__) {
        const [x, , z] = state.player.position;
        shell.practised(
          frame,
          Math.hypot(after.player.position[0] - x, after.player.position[2] - z),
        );
      }
      return after;
    }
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

  /** Out of every camera's sight. */
  const FAR_AWAY_M = 1e6;
  /**
   * The character's meshes still to be drawn a first time, out of sight and in a frame each, and what to call after. The
   * browser finishes a material on the page's thread at its first draw, up to 60 ms in Safari: all at once would hold
   * up the frame the character appears in.
   */
  let rehearsal: { readonly meshes: Mesh[]; readonly after: () => void } | undefined;
  const rehearse = ({ group }: Avatar): Promise<void> => {
    const first = new Map<unknown, Mesh>();
    group.traverse((o) => {
      if (o instanceof Mesh) first.set(o.material, o);
    });
    group.position.x = FAR_AWAY_M;
    scene.add(group);
    const { promise, resolve } = Promise.withResolvers<void>();
    rehearsal = { meshes: [...first.values()], after: resolve };
    return promise;
  };
  const arrive = (built: Avatar) => {
    built.group.position.x = 0;
    figure = new Figure(built, collider, !calm);
    scene.add(built.group);
    if (walk !== undefined) figure.resume(motion(walk.current.player));
    sight.third = params.get("view") !== "first";
    document.body.dataset.avatar = "ready";
    if (__PUBLIC__ && held) settle();
    if (perf !== undefined) return;
    characterButton.hidden = false;
    const closed = (note: string) => {
      camera.clearViewOffset();
      if (note !== "") say(note);
      input.clear();
      if (walk !== undefined) figure?.resume(motion(walk.current.player));
      if (__PUBLIC__ && held) {
        settle();
        shell.dressed();
        if (__ACCOUNTS_ENTRY__) accounts.rest();
      } else if (__PUBLIC__) {
        if (__ACCOUNTS_ENTRY__) redress();
        resume();
      } else canvas.focus();
    };
    // Behind a menu no frame draws the look that a cancelled one gives way to.
    const worn = () => {
      if (__PUBLIC__ && held && !creator?.open) settle();
    };
    const keep = (look: Appearance): string => {
      if (__ACCOUNTS_ENTRY__) return accounts.keep(encode(look));
      return save(look)
        ? ""
        : "This browser does not store your character: it lasts until you close the page.";
    };
    const made = new Creator(
      byId("creator", HTMLDialogElement),
      figure,
      canvas,
      closed,
      worn,
      keep,
    );
    creator = made;
    if (__PUBLIC__) shell.characterReady();
    if (__ACCOUNTS_ENTRY__)
      accounts.lend(
        wardrobe(
          () => made.look,
          (look) => {
            if (!held || made.open) return false;
            if (encode(look) !== encode(made.look)) made.dress(look);
            return true;
          },
          () => {
            if (!made.open) return false;
            made.cancel();
            // One opened in the middle of the walk would leave the player walking on with no word of why it closed.
            suspend();
            return true;
          },
        ),
      );
  };
  if (avatar instanceof Promise)
    avatar.then(
      async (built) => {
        // Its shaders compile before it is shown, so its first frame is not a long one.
        await timed("avatar-shaders", () => compiled(renderer, built.group, camera, scene));
        await rehearse(built);
        profile?.handoff();
        part("arrival", () => arrive(built));
        // Left to the first pair put on, these two programs stop the page for over half a second. The character does not wait for them.
        await compiled(renderer, built.spareGlasses(), camera, scene);
      },
      (error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        if (__PUBLIC__) console.warn("the character could not be made:", reason);
        say(
          __PUBLIC__
            ? "Your character could not be made. You can still walk."
            : `Your character could not be made (${reason}); you can still walk.`,
        );
      },
    );
  else if (avatar !== undefined) arrive(avatar);

  if (walk === undefined) draw();
  const frame = (elapsed: number, must: boolean) => {
    if (stopSamples !== undefined && perf !== undefined)
      return sampleStop(elapsed, stopSamples, perf);
    if (walk === undefined || document.body.dataset.route === "done") {
      if (must) draw();
      return;
    }
    if (creator?.open) {
      time += elapsed;
      creator.frame(camera, seen, manifest.agent.height_m, elapsed);
      return draw();
    }
    if (held) {
      if (must) draw();
      return;
    }
    let alpha = 0;
    // A replay for the tests steps one simulated second per frame whatever the clock says, so its wall time does not
    // scale with render cost (CI renders in software); `?perf` keeps the real clock it measures.
    if (recording !== undefined && perf === undefined)
      for (let n = 0; n < REPLAY_STEPS_PER_FRAME; n++) alpha = walk.advance(DT, stepOnce);
    else {
      const { dropped, current } = walk;
      alpha = part("simulation", () => walk?.advance(elapsed, stepOnce) ?? 0);
      profile?.stepped(walk.dropped - dropped, walk.current.steps - current.steps);
    }
    pose(interpolate(walk.previous.player, walk.current.player, alpha), elapsed);
    // Only the wind moves the scene, so without it, as in orbit mode, a walker standing still draws nothing; `?perf`
    // draws every frame it times.
    time += elapsed;
    camera.updateMatrixWorld();
    const gpu = perf?.timed(draw);
    if (
      gpu === undefined &&
      (must || plants.moves || figure?.moves || !camera.matrixWorld.equals(drawnFrom))
    )
      draw();
    const { current } = walk;
    part("hud", () => update(current));
    if (__PUBLIC__) {
      shell.played();
      if (arrival.open) held = true;
    }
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
  };
  start((elapsed) => {
    const mesh = rehearsal?.meshes.pop();
    mesh?.layers.enable(0);
    frame(elapsed, mesh !== undefined);
    mesh?.layers.disable(0);
    if (rehearsal?.meshes.length !== 0) return;
    const { after } = rehearsal;
    rehearsal = undefined;
    after();
  });
  if (__PUBLIC__)
    shell.ready({
      resume,
      pause: suspend,
      restart: () => {
        if (gameplay === undefined) return;
        input = new Input();
        enterWalk(spawnState(gameplay, manifest.agent));
        resume();
      },
      dress: openCreator,
    });
  return renderer.info.render.triangles;
}

/**
 * Meshes the avatar in a worker from the start, while the world downloads. Async, so that a browser that refuses the
 * worker rejects like any other failed build.
 */
async function makeAvatar(height: Promise<number>): Promise<Avatar> {
  const look = load();
  const build = workerBuilder();
  const first = timed("avatar-meshes", () => build(look));
  const [height_m] = await Promise.all([height, first]);
  return timed("avatar", () =>
    createAvatar(look, height_m, (next) => (next === look ? first : build(next))),
  );
}

interface Stage {
  readonly renderer: WebGLRenderer;
  readonly behind: Backdrop;
}

/** The renderer and what it draws once, neither of which needs the world. */
async function setStage(): Promise<Stage> {
  const renderer = ((): WebGLRenderer => {
    try {
      return new WebGLRenderer({ antialias: true });
    } catch (error: unknown) {
      throw new Error(String(error), { cause: "graphics" });
    }
  })();
  // three.js uploads its meshes again after a lost context, but not what was drawn once at load (sky light, far trees).
  // The public page asks the visitor instead: a context lost at every load would reload for ever.
  if (__PUBLIC__)
    renderer.domElement.addEventListener("webglcontextlost", () =>
      shell.failed(new Error("the WebGL context was lost", { cause: "lost" })),
    );
  else renderer.domElement.addEventListener("webglcontextrestored", () => window.location.reload());
  return { renderer, behind: await backdrop(renderer) };
}

const REPLAY_STEPS_PER_FRAME = 60;
/** At a `?stop=` camera: frames drawn before sampling starts (texture upload, shadow map), then frames timed. */
const STOP_WARMUP_FRAMES = 30;
const STOP_FRAMES = 300;

/** The recording named by `?replay=`, on this origin, or undefined without one. */
async function loadRecording(): Promise<InputFrame[] | undefined> {
  const name = asked.get("replay");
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
  const base = new URL(".", window.location.href);
  const manifest = loadManifest(base);
  // A replay for the tests is watched by nobody and a still view shows the campus alone; `?perf` measures a replay with
  // the avatar, which is built before it starts.
  const params = asked;
  const measured = params.has("replay") && params.has("perf");
  const avatar =
    measured || (!params.has("replay") && !params.has("stop"))
      ? makeAvatar(manifest.then(({ agent }) => agent.height_m))
      : undefined;
  // `view` says why there is none; without a world the page says why there is no world.
  avatar?.catch(() => undefined);
  const [world, recording, stage] = await Promise.all([
    manifest.then((listed) =>
      loadWorld(base, listed, __PUBLIC__ ? shell.downloading(listed.assets) : undefined),
    ),
    loadRecording(),
    setStage(),
  ]);
  if (recording !== undefined && world.manifest.gameplay === undefined) {
    throw new Error("replay needs a world with a gameplay block (spawn and goal)");
  }
  document.body.dataset.triangles = String(
    await view(world, recording, measured ? await avatar : avatar, stage),
  );
  // The public page may have reported a lost graphics context while the campus loaded.
  if (document.body.dataset.state !== "error") {
    document.body.dataset.state = "playing";
    performance.mark("playable");
  }
} catch (error: unknown) {
  if (__PUBLIC__) shell.failed(error);
  else {
    status.textContent = error instanceof Error ? error.message : String(error);
    status.setAttribute("role", "alert");
  }
  document.body.dataset.state = "error";
}
