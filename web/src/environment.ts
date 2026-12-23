import {
  ACESFilmicToneMapping,
  BackSide,
  Color,
  CubeCamera,
  type CubeTexture,
  CylinderGeometry,
  DirectionalLight,
  Fog,
  HalfFloatType,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  PCFShadowMap,
  PMREMGenerator,
  type Scene,
  Scene as SkyScene,
  type Texture,
  Vector3,
  WebGLCubeRenderTarget,
  type WebGLRenderer,
} from "three";
import { Sky } from "three/addons/objects/Sky.js";
import { type Vegetation, vegetation } from "./vegetation";
import { weather } from "./wear";
import type { PlantRecords } from "./world";

const DEG = Math.PI / 180;
const AZIMUTH = 197 * DEG;
const ELEVATION = 40 * DEG;
/**
 * Towards the sun: azimuth 197°, elevation 40° (early on an October afternoon, as the leaves are), in the runtime frame
 * (X east, Y up, Z south).
 */
export const SUN = new Vector3(
  Math.sin(AZIMUTH) * Math.cos(ELEVATION),
  Math.sin(ELEVATION),
  -Math.cos(AZIMUTH) * Math.cos(ELEVATION),
);
/** The one shadow map covers this square around the view (docs/ARCHITECTURE.md §8). */
export const SHADOW_BOX_M = 120;
export const SHADOW_MAP_PX = 2048;
const SUN_DISTANCE_M = 300;
/** The shadow box moves in steps of this many texels, and the shadow map is re-rendered only after a step. */
export const SHADOW_STEP_TEXELS = 160;
/** Texture samples along the view, so paving joints stay sharp at the flat angle a walker sees them from. */
const ANISOTROPY = 8;
const SKY_FACE_PX = 256;
const HORIZON = new Color(0xc4d3e2);
/** Seen in glass: sunlit paving and grass, and trees and neighbouring buildings up to about 8° above the horizon. */
const GROUND_MIRRORED = new Color(0.2, 0.2, 0.17);
const TREES_MIRRORED = new Color(0.07, 0.085, 0.06);
const TREELINE_M = 110;
/** The sky model's radiance against the light the scene's lamps give, so mirrored sky is as bright as the scene. */
const MIRROR_INTENSITY = 0.4;

const across = new Vector3(0, 1, 0).cross(SUN).normalize();
const along = SUN.clone().cross(across);

/**
 * The shadow box centre for a view centred on `at`, on a grid of SHADOW_STEP_TEXELS shadow-map texels along the
 * light's axes: shadow edges stay put while the view moves instead of shimmering, and a static scene's shadow map
 * stays valid until the view leaves its grid cell.
 */
export function shadowCentre(at: Vector3): Vector3 {
  const step = (SHADOW_STEP_TEXELS * SHADOW_BOX_M) / SHADOW_MAP_PX;
  const snap = (axis: Vector3) => Math.round(at.dot(axis) / step) * step;
  return across
    .clone()
    .multiplyScalar(snap(across))
    .addScaledVector(along, snap(along))
    .addScaledVector(SUN, snap(SUN));
}

/** The sky drawn once into a cube map: its scattering and cloud shader is too costly to run for every pixel each frame. */
function skyCube(renderer: WebGLRenderer) {
  const sky = new Sky();
  sky.scale.setScalar(10_000);
  sky.material.uniforms.sunPosition = { value: SUN };
  const target = new WebGLCubeRenderTarget(SKY_FACE_PX, { type: HalfFloatType });
  new CubeCamera(1, 20_000, target).update(renderer, new SkyScene().add(sky));
  sky.dispose();
  // three leaves a cube target's texture unlinked, and the memory count reads the target's depth buffer from it.
  target.texture.renderTarget = target;
  return target.texture;
}

/**
 * What glass and metal mirror, prefiltered by roughness: the drawn sky above a treeline and the ground. The sky model is
 * bright below its horizon too, and a wall seen from the ground mirrors mostly what stands near the horizon.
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

/**
 * Shadows and reflections for the render meshes: everything receives shadows; terrain casts none, and nor does a node
 * whose glTF extras say `shadow: false` (thin louvres, glass: the façade's decoration). Metallic materials reflect `sky`:
 * the scene has no `environment`, so the rest keeps the light it had. Textures are filtered along the view.
 */
export function prepareMeshes(render: Object3D, sky?: Texture): void {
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
      if (material.metalness > 0 && sky !== undefined) {
        material.envMap = sky;
        material.envMapIntensity = MIRROR_INTENSITY;
      }
      if (material.map !== null) material.map.anisotropy = ANISOTROPY;
      if (material.metalness === 0) weather(material);
    }
  });
}

export interface Environment {
  /** Centres the shadow box on what the camera looks at. */
  follow(at: Vector3): void;
  readonly plants: Vegetation;
}

/**
 * Lights the scene with a hemisphere light and one sun casting one shadow map, draws the sky and the fog, and adds
 * the plants, which `wind` moves. Rendering only: nothing here reads or writes the simulation.
 */
export function environment(
  scene: Scene,
  renderer: WebGLRenderer,
  render: Object3D,
  records: PlantRecords,
  wind: boolean,
): Environment {
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.6;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const sky = skyCube(renderer);
  scene.background = sky;
  scene.fog = new Fog(HORIZON, 120, 900);

  const sun = new DirectionalLight(0xfff1dc, 2.9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(SHADOW_MAP_PX, SHADOW_MAP_PX);
  const half = SHADOW_BOX_M / 2;
  Object.assign(sun.shadow.camera, {
    left: -half,
    right: half,
    top: half,
    bottom: -half,
    near: 1,
    far: 2 * SUN_DISTANCE_M,
  });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.00002;
  sun.shadow.normalBias = 0.01;
  sun.shadow.radius = 1.8;

  prepareMeshes(render, reflections(renderer, sky));
  scene.add(new HemisphereLight(0xe4eaf0, 0x9a8f7c, 2.5), sun, sun.target);
  const plants = vegetation(renderer, render, SUN, records, wind);
  scene.add(plants.group);
  return { follow: shadowFollower(sun, renderer.shadowMap), plants };
}

/**
 * Moves the sun and its shadow box to the view, and marks the (static) scene's shadow map for one re-render only
 * when the box moved to another grid cell.
 */
export function shadowFollower(
  sun: DirectionalLight,
  shadowMap: { needsUpdate: boolean },
): (at: Vector3) => void {
  let shadowAt: Vector3 | undefined;
  return (at) => {
    const centre = shadowCentre(at);
    if (shadowAt?.equals(centre)) return;
    shadowAt = centre;
    sun.target.position.copy(centre);
    sun.position.copy(centre).addScaledVector(SUN, SUN_DISTANCE_M);
    shadowMap.needsUpdate = true;
  };
}
