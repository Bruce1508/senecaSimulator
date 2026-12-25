import {
  ACESFilmicToneMapping,
  BackSide,
  type Box3,
  Color,
  CubeCamera,
  type CubeTexture,
  CylinderGeometry,
  DataUtils,
  DepthFormat,
  DepthTexture,
  DirectionalLight,
  Fog,
  HalfFloatType,
  LessEqualCompare,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  RedFormat,
  type Scene,
  Scene as SkyScene,
  type Texture,
  UnsignedShortType,
  type Vector3,
  WebGLCubeRenderTarget,
  type WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import { Sky } from "three/addons/objects/Sky.js";
import { hazeTowardsHorizon, joinSunShadows } from "./chunks";
import { compiled, compileFor } from "./compile";
import { timed } from "./marks";
import { drawAtlas } from "./plantart";
import {
  AVATAR_BOX_M,
  AVATAR_CAST_M,
  AVATAR_LAYER,
  AVATAR_MAP_PX,
  FAR_MAP_PX,
  farBox,
  NEAR_BOX_M,
  NEAR_MAP_PX,
  type ShadowBox,
  SUN,
  shadowCentre,
} from "./sun";
import { type Vegetation, vegetation } from "./vegetation";
import { weather } from "./wear";
import type { PlantRecords } from "./world";

const SUN_COLOUR = 0xffdc70;
const SUN_INTENSITY = 4.2;
/** Room towards the sun, so trees and buildings just outside a box still shade it. */
const CLEARANCE_M = 100;
/** Texture samples along the view, so paving joints stay sharp at the flat angle a walker sees them from. */
const ANISOTROPY = 8;
const SKY_FACE_PX = 512;
/** The drawn sky's radiance: brings it within the display's range without changing the light it gives. */
const SKY_DRAWN = 0.45;
/** The capture that lights the scene is blurred anyway, so it stays this small. */
const CAPTURE_PX = 256;
/** A haze mixed in linear light covers far more than one mixed after tone mapping, so it starts this far out. */
const FOG_START_M = 300;
const FOG_END_M = 1000;
/**
 * Seen in glass and lighting from below: sunlit paving and grass, and trees and neighbouring buildings up to about 8°
 * above the horizon. Bright enough that walls, leaves and glass turned from the sun do not fall to black; the trees lean
 * blue-green so that the tinted glass still reads teal. Past 1 they are radiance, not reflectance.
 */
const GROUND_MIRRORED = new Color(1.2, 1.05, 0.72);
const TREES_MIRRORED = new Color(0.6, 1.0, 0.85);
const TREELINE_M = 110;
/** The sky model's radiance against the sun lamp's: scales the light the sky, treeline and ground give and mirror. */
const SKY_LIGHT = 0.55;

/**
 * The sky drawn once into two cube maps, as its scattering and cloud shader is too costly to run for every pixel each
 * frame: the one that is seen, and a small one without the sun's disc that lights the scene. The directional light
 * already carries the sun, which would otherwise light everything twice.
 */
async function skyCubes(renderer: WebGLRenderer): Promise<[seen: CubeTexture, light: CubeTexture]> {
  const sky = new Sky();
  sky.scale.setScalar(10_000);
  sky.material.uniforms.sunPosition = { value: SUN.direction };
  sky.material.uniforms.cloudCoverage = { value: 0.45 };
  sky.material.uniforms.cloudDensity = { value: 0.6 };
  const scene = new SkyScene().add(sky);
  const cube = (face_px: number) =>
    new WebGLCubeRenderTarget(face_px, { type: HalfFloatType, depthBuffer: false });
  const drawn = (target: WebGLCubeRenderTarget, disc: boolean) => {
    sky.material.uniforms.showSunDisc = { value: disc ? 1 : 0 };
    new CubeCamera(1, 20_000, target).update(renderer, scene);
    // three leaves a cube target's texture unlinked, and the memory count reads the target's depth buffer from it.
    target.texture.renderTarget = target;
    return target.texture;
  };
  const [seen, light] = [cube(SKY_FACE_PX), cube(CAPTURE_PX)];
  await compileFor(renderer, seen, scene, new PerspectiveCamera(), scene);
  const cubes: [CubeTexture, CubeTexture] = [drawn(seen, true), drawn(light, false)];
  sky.dispose();
  return cubes;
}

/**
 * What lights the scene and what glass and metal mirror, prefiltered by roughness: the sky above a treeline and the
 * ground. The sky model is bright below its horizon too, and a wall seen from the ground mirrors mostly what stands near
 * the horizon.
 */
function reflections(renderer: WebGLRenderer, sky: CubeTexture): Texture {
  const scene = new SkyScene();
  scene.background = sky;
  const ground = new Mesh(
    new CylinderGeometry(900, 0, 200, 32, 1, true),
    new MeshBasicMaterial({ color: GROUND_MIRRORED, side: BackSide }),
  );
  ground.position.y = -100;
  const trees = new Mesh(
    new CylinderGeometry(800, 800, 2 * TREELINE_M, 48, 1, true),
    new MeshBasicMaterial({ color: TREES_MIRRORED, side: BackSide }),
  );
  scene.add(ground, trees);
  const pmrem = new PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0, 1, 20_000);
  pmrem.dispose();
  for (const mesh of [ground, trees]) {
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
  target.texture.renderTarget = target;
  return target.texture;
}

/** The drawn sky's mean colour 2–4° above the horizon in a compass direction, in linear light: what fog fades into. */
function horizon(renderer: WebGLRenderer, sky: CubeTexture, towards: Vector3): Color {
  const PX = 8;
  const only = new SkyScene();
  only.background = sky;
  only.backgroundIntensity = SKY_DRAWN;
  const camera = new PerspectiveCamera(2, 1, 0.1, 10);
  camera.lookAt(
    towards
      .clone()
      .setY(0)
      .normalize()
      .setY(Math.tan(3 * (Math.PI / 180))),
  );
  // Half floats, as the sky itself: a GPU that draws those may not draw full ones, which would read as black.
  const target = new WebGLRenderTarget(PX, PX, { type: HalfFloatType });
  renderer.setRenderTarget(target);
  renderer.render(only, camera);
  renderer.setRenderTarget(null);
  const texels = new Uint16Array(4 * PX * PX);
  renderer.readRenderTargetPixels(target, 0, 0, PX, PX, texels);
  target.dispose();
  const mean = (c: number) =>
    texels.reduce((sum, half, i) => (i % 4 === c ? sum + DataUtils.fromHalfFloat(half) : sum), 0) /
    (PX * PX);
  return new Color(mean(0), mean(1), mean(2));
}

/**
 * Shadows for the render meshes: everything receives them; terrain casts none, and nor does a node whose glTF extras say
 * `shadow: false` (thin louvres, glass: the façade's decoration). Textures are filtered along the view.
 */
export function prepareMeshes(render: Object3D): void {
  render.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const terrain = object.name === "terrain";
    if (terrain && object.geometry.attributes.normal === undefined)
      object.geometry.computeVertexNormals();
    object.castShadow = !terrain && object.userData.shadow !== false;
    object.receiveShadow = true;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!(material instanceof MeshStandardMaterial)) continue;
      if (material.map !== null) material.map.anisotropy = ANISOTROPY;
      if (material.metalness === 0) weather(material);
    }
  });
}

/** A layer nothing is on: three uses a shadow camera's own layers only if it has one besides the default. */
const CAMPUS_LAYER = 2;

export interface Environment {
  /** Centres the shadow box on what the camera looks at. */
  follow(at: Vector3): void;
  /** Draws the avatar's shadow this frame, for a figure whose middle is at `at`. */
  shadeAvatar(at: Vector3): void;
  readonly plants: Vegetation;
}

/** The sun with a shadow map of `px` over a box; three redraws the map only when `shadow.needsUpdate` is set. */
function sunLight(
  { width, height, depth }: Omit<ShadowBox, "centre">,
  [across, along]: readonly [number, number],
): DirectionalLight {
  const light = new DirectionalLight(SUN_COLOUR, SUN_INTENSITY);
  light.castShadow = true;
  light.shadow.autoUpdate = false;
  light.shadow.mapSize.set(across, along);
  Object.assign(light.shadow.camera, {
    left: -width / 2,
    right: width / 2,
    top: height / 2,
    bottom: -height / 2,
    near: 1,
    far: depth + 2 * CLEARANCE_M,
  });
  light.shadow.camera.updateProjectionMatrix();
  // three's own map keeps an RGBA colour nobody reads beside 32-bit depth: 8 bytes a texel against these 3.
  const map = new WebGLRenderTarget(across, along, { format: RedFormat, generateMipmaps: false });
  map.depthTexture = new DepthTexture(across, along, UnsignedShortType);
  map.depthTexture.format = DepthFormat;
  map.depthTexture.compareFunction = LessEqualCompare;
  map.depthTexture.minFilter = map.depthTexture.magFilter = LinearFilter;
  light.shadow.map = map;
  return light;
}

function aim(light: DirectionalLight, centre: Vector3): void {
  light.target.position.copy(centre);
  light.position.copy(centre).addScaledVector(SUN.direction, light.shadow.camera.far / 2);
  light.shadow.needsUpdate = true;
}

/** What is drawn once and needs nothing of the world, so it is made while that downloads. */
export interface Backdrop {
  readonly sky: CubeTexture;
  /** What lights the scene, prefiltered by roughness. */
  readonly light: Texture;
  /** The plants' pictures. */
  readonly atlas: Uint8ClampedArray<ArrayBuffer>;
}

/** Sets `renderer` up and draws the sky. After it, and before anything fogged compiles, three's shaders fade into that sky. */
export async function backdrop(renderer: WebGLRenderer): Promise<Backdrop> {
  joinSunShadows();
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.6;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const cubes = timed("sky", () => skyCubes(renderer));
  const atlas = timed("atlas", drawAtlas);
  const [sky, undimmed] = await cubes;
  const light = timed("reflections", () => reflections(renderer, undimmed));
  // The target, not its texture: three frees a drawn texture only with its target.
  undimmed.renderTarget?.dispose();
  timed("horizon", () =>
    hazeTowardsHorizon(
      horizon(renderer, sky, SUN.direction),
      horizon(renderer, sky, SUN.direction.clone().negate()),
    ),
  );
  return { sky, light, atlas };
}

/**
 * Lights the scene with the sky and one sun, shaded by a near shadow map that follows the view and a far one of the
 * whole of `bounds` drawn once; draws the sky and the fog, and adds the plants, which `wind` moves. Resolves once the
 * shaders are compiled, so that the first frame waits for none.
 * Rendering only: nothing here reads or writes the simulation.
 */
export async function environment(
  scene: Scene,
  renderer: WebGLRenderer,
  render: Object3D,
  records: PlantRecords,
  wind: boolean,
  bounds: Box3,
  { sky, light, atlas }: Backdrop,
): Promise<Environment> {
  scene.background = sky;
  scene.backgroundIntensity = SKY_DRAWN;
  scene.environment = light;
  scene.environmentIntensity = SKY_LIGHT;
  // The colour is unused: the fog's presence turns USE_FOG on.
  scene.fog = new Fog(0xffffff, FOG_START_M, FOG_END_M);

  // Its depth spans the slice, so whatever stands towards the sun shades the near box too.
  const whole = farBox(bounds);
  const near = sunLight({ width: NEAR_BOX_M, height: NEAR_BOX_M, depth: 2 * whole.depth }, [
    NEAR_MAP_PX,
    NEAR_MAP_PX,
  ]);
  Object.assign(near.shadow, { bias: -0.00003, normalBias: 0.01, radius: 2.5 });
  const far = sunLight(whole, FAR_MAP_PX);
  Object.assign(far.shadow, { bias: -0.0001, normalBias: 0.08, radius: 1 });
  aim(far, whole.centre);

  for (const { shadow } of [near, far]) shadow.camera.layers.enable(CAMPUS_LAYER);
  const figure = sunLight({ width: AVATAR_BOX_M, height: AVATAR_BOX_M, depth: 0 }, [
    AVATAR_MAP_PX,
    AVATAR_MAP_PX,
  ]);
  figure.shadow.camera.layers.set(AVATAR_LAYER);
  figure.shadow.camera.far = 1 + AVATAR_BOX_M + AVATAR_CAST_M;
  figure.shadow.camera.updateProjectionMatrix();
  Object.assign(figure.shadow, { bias: -0.0015, normalBias: 0.012, radius: 1.5 });
  // Drawn once empty, as an undrawn depth map reads as shadow everywhere.
  figure.shadow.needsUpdate = true;

  prepareMeshes(render);
  Object.assign(near, { name: "near" });
  Object.assign(far, { name: "far" });
  Object.assign(figure, { name: "avatar" });
  // three numbers the lights in this order, and the joined shader shades the first with every map.
  scene.add(near, near.target, far, far.target, figure, figure.target);
  const plants = vegetation(renderer, render, SUN.direction, records, wind, atlas);
  scene.add(plants.group);
  await timed("shaders", () =>
    Promise.all([compiled(renderer, scene, new PerspectiveCamera(), scene), plants.drawn]),
  );
  const shadeAvatar = (at: Vector3) => {
    figure.target.position.copy(at);
    figure.position.copy(at).addScaledVector(SUN.direction, 1 + AVATAR_BOX_M / 2);
    figure.shadow.needsUpdate = true;
    renderer.shadowMap.needsUpdate = true;
  };
  return { follow: shadowFollower(near, renderer.shadowMap), shadeAvatar, plants };
}

/**
 * Moves the near sun and its shadow box to the view, and marks its (static) shadow map for one re-render only when the
 * box moved to another grid cell.
 */
export function shadowFollower(
  near: DirectionalLight,
  shadowMap: { needsUpdate: boolean },
): (at: Vector3) => void {
  let shadowAt: Vector3 | undefined;
  return (at) => {
    const centre = shadowCentre(at);
    if (shadowAt?.equals(centre)) return;
    shadowAt = centre;
    aim(near, centre);
    shadowMap.needsUpdate = true;
  };
}
