import {
  Box3,
  Color,
  DirectionalLight,
  HemisphereLight,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { loadWorld, type World } from "./world";

const status = document.querySelector<HTMLElement>("#status");
if (status === null) throw new Error("index.html has no #status element");
document.body.dataset.state = "loading";

/** Renders the world (already in the runtime frame: X east, Y up, Z south) on demand behind an orbit debug camera. */
function view({ manifest, render }: World): number {
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  document.body.append(renderer.domElement);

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
  draw();
  return renderer.info.render.triangles;
}

loadWorld(new URL(".", window.location.href)).then(
  (world) => {
    document.body.dataset.triangles = String(view(world));
    status.textContent = `world ${world.manifest.world_version}`;
    document.body.dataset.state = "playing";
    performance.mark("playable");
  },
  (error: unknown) => {
    status.textContent = error instanceof Error ? error.message : String(error);
    status.setAttribute("role", "alert");
    document.body.dataset.state = "error";
  },
);
