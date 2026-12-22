import {
  ACESFilmicToneMapping,
  BasicShadowMap,
  type BufferGeometry,
  Color,
  ConeGeometry,
  CubeCamera,
  type CubeTexture,
  CylinderGeometry,
  DirectionalLight,
  Fog,
  Group,
  HalfFloatType,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  MeshStandardMaterial,
  type Object3D,
  PMREMGenerator,
  Quaternion,
  type Scene,
  Scene as SkyScene,
  type Texture,
  Vector3,
  WebGLCubeRenderTarget,
  type WebGLRenderer,
} from "three";
import { Sky } from "three/addons/objects/Sky.js";

const DEG = Math.PI / 180;
const AZIMUTH = 160 * DEG;
const ELEVATION = 60 * DEG;
/**
 * Towards the sun: azimuth 160°, elevation 60° (a late morning in summer), in the runtime frame (X east, Y up, Z south).
 * The slice's trees grow beside buildings: a lower sun leaves them, and the spawn, in a building's shadow.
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
  return target.texture;
}

/** The sky cube prefiltered for reflections (roughness-blurred), so glass and metal mirror the sky the scene draws. */
function skyReflections(renderer: WebGLRenderer, sky: CubeTexture): Texture {
  const pmrem = new PMREMGenerator(renderer);
  const reflections = pmrem.fromCubemap(sky).texture;
  pmrem.dispose();
  return reflections;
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
      if (material.metalness > 0 && sky !== undefined) material.envMap = sky;
      if (material.map !== null) material.map.anisotropy = ANISOTROPY;
    }
  });
}

const instanced = (geometry: BufferGeometry, colour: number, count: number) => {
  const mesh = new InstancedMesh(
    geometry,
    new MeshLambertMaterial({ color: colour, flatShading: true }),
    count,
  );
  mesh.castShadow = true;
  return mesh;
};

/**
 * Lidar trees (`trees.bin`: x, y, z, height per tree) as three instanced models of unit height, each tree scaled by
 * its measured height: one trunk for all, a round crown for three trees in four and a conical crown for the rest.
 */
export function forest(records: Float32Array): Group {
  const count = Math.floor(records.length / 4);
  const conifers = Math.ceil(count / 4);
  const trunk = instanced(
    new CylinderGeometry(0.025, 0.035, 0.45, 6).translate(0, 0.225, 0),
    0x6e5640,
    count,
  );
  const round = instanced(
    new IcosahedronGeometry(0.36, 1).translate(0, 0.62, 0),
    0x6a9a4a,
    count - conifers,
  );
  const cone = instanced(new ConeGeometry(0.22, 0.8, 7).translate(0, 0.6, 0), 0x3f6e3c, conifers);
  const matrix = new Matrix4();
  const at = new Vector3();
  const size = new Vector3();
  const turn = new Quaternion();
  const yAxis = new Vector3(0, 1, 0);
  for (let i = 0, r = 0, c = 0; i < count; i++) {
    const [x = 0, y = 0, z = 0, h = 0] = records.subarray(4 * i, 4 * i + 4);
    matrix.compose(at.set(x, y, z), turn.setFromAxisAngle(yAxis, i * 2.4), size.setScalar(h));
    trunk.setMatrixAt(i, matrix);
    if (i % 4 === 0) cone.setMatrixAt(c++, matrix);
    else round.setMatrixAt(r++, matrix);
  }
  const group = new Group();
  group.name = "trees";
  return group.add(trunk, round, cone);
}

export interface Environment {
  /** Centres the shadow box on what the camera looks at. */
  follow(at: Vector3): void;
}

/**
 * Lights the scene with a hemisphere light and one sun casting one shadow map, draws the sky and the fog, and adds
 * the trees. Rendering only: nothing here reads or writes the simulation.
 */
export function environment(
  scene: Scene,
  renderer: WebGLRenderer,
  render: Object3D,
  trees: Float32Array | undefined,
): Environment {
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.6;
  renderer.shadowMap.enabled = true;
  // One shadow-map tap per fragment instead of PCF's filtered taps: on a software renderer (CI) that sampling dominates.
  renderer.shadowMap.type = BasicShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const sky = skyCube(renderer);
  scene.background = sky;
  scene.fog = new Fog(HORIZON, 120, 900);

  const sun = new DirectionalLight(0xfff1dc, 3.2);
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
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;

  prepareMeshes(render, skyReflections(renderer, sky));
  scene.add(new HemisphereLight(0xdbe7f5, 0x7a6e58, 1.6), sun, sun.target);
  if (trees !== undefined) scene.add(forest(trees));
  return { follow: shadowFollower(sun, renderer.shadowMap) };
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
