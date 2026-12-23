import {
  ACESFilmicToneMapping,
  BackSide,
  type Box3,
  Color,
  CubeCamera,
  type CubeTexture,
  CylinderGeometry,
  DepthFormat,
  DepthTexture,
  DirectionalLight,
  Fog,
  HalfFloatType,
  HemisphereLight,
  LessEqualCompare,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  PCFShadowMap,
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
import { joinSunShadows } from "./chunks";
import {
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

const SUN_COLOUR = 0xffe2b8;
const SUN_INTENSITY = 3.2;
/** Room towards the sun, so trees and buildings just outside a box still shade it. */
const CLEARANCE_M = 100;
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

/** The sky drawn once into a cube map: its scattering and cloud shader is too costly to run for every pixel each frame. */
function skyCube(renderer: WebGLRenderer) {
  const sky = new Sky();
  sky.scale.setScalar(10_000);
  sky.material.uniforms.sunPosition = { value: SUN.direction };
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

/**
 * Lights the scene with a hemisphere light and one sun, shaded by a near shadow map that follows the view and a far
 * one of the whole of `bounds` drawn once; draws the sky and the fog, and adds the plants, which `wind` moves.
 * Rendering only: nothing here reads or writes the simulation.
 */
export function environment(
  scene: Scene,
  renderer: WebGLRenderer,
  render: Object3D,
  records: PlantRecords,
  wind: boolean,
  bounds: Box3,
): Environment {
  joinSunShadows();
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.6;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const sky = skyCube(renderer);
  scene.background = sky;
  scene.fog = new Fog(HORIZON, 120, 900);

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

  prepareMeshes(render, reflections(renderer, sky));
  // three numbers the lights in this order, and the joined shader shades the first with both maps.
  scene.add(new HemisphereLight(0xe4eaf0, 0x9a8f7c, 2.5), near, near.target, far, far.target);
  const plants = vegetation(renderer, render, SUN.direction, records, wind);
  scene.add(plants.group);
  return { follow: shadowFollower(near, renderer.shadowMap), plants };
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
