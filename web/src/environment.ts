import {
  ACESFilmicToneMapping,
  BackSide,
  BasicShadowMap,
  BufferGeometry,
  Color,
  CubeCamera,
  type CubeTexture,
  CylinderGeometry,
  DirectionalLight,
  Float32BufferAttribute,
  Fog,
  Group,
  HalfFloatType,
  HemisphereLight,
  InstancedMesh,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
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
    }
  });
}

/** A point of a plant's outline: how far out from its axis (0-1) at the share `t` of the way up. */
type Outline = (t: number) => number;
const DOME: Outline = (t) => Math.sqrt(1 - t * t);
const BALL: Outline = (t) => Math.sqrt(1 - (2 * t - 1) ** 2);
const CONE: Outline = (t) => 1 - t;

/** A coloured triangle soup: `add` takes three corners, their shared normal and a brightness for each corner. */
function soup() {
  const position: number[] = [];
  const normal: number[] = [];
  const color: number[] = [];
  return {
    add(corners: readonly Vector3[], n: Vector3, shade: readonly number[]) {
      corners.forEach((p, k) => {
        position.push(p.x, p.y, p.z);
        normal.push(n.x, n.y, n.z);
        const s = shade[k] ?? 1;
        color.push(s, s, s);
      });
    },
    geometry() {
      const g = new BufferGeometry();
      g.setAttribute("position", new Float32BufferAttribute(position, 3));
      g.setAttribute("normal", new Float32BufferAttribute(normal, 3));
      g.setAttribute("color", new Float32BufferAttribute(color, 3));
      return g;
    },
  };
}

/**
 * Foliage of unit radius from height `base` to 1: leaf clusters (one triangle each) over the outline and a dark core
 * that closes the gaps between them, ringed at the heights `rings`. Clusters are lit as the outline's surface, brighter toward the top and the outside.
 */
function foliage(
  outline: Outline,
  base: number,
  clusters: number,
  leaf: number,
  seed: number,
  rings: readonly number[] = [0, 0.5, 0.92],
) {
  const { add, geometry } = soup();
  const random = MathUtils.seededRandom;
  random(seed);
  const up = 1 - base;
  const at = (t: number, angle: number, out: number) =>
    new Vector3(
      Math.cos(angle) * outline(t) * out,
      base + t * up,
      Math.sin(angle) * outline(t) * out,
    );
  const normalAt = (t: number, angle: number) => {
    const e = 0.02;
    const slope = (outline(Math.min(t + e, 1)) - outline(Math.max(t - e, 0))) / (2 * e * up);
    return new Vector3(Math.cos(angle), -slope, Math.sin(angle)).normalize();
  };
  const sides = 6;
  for (let k = 0; k < sides; k++) {
    const [a, b] = [(k / sides) * 2 * Math.PI, ((k + 1) / sides) * 2 * Math.PI];
    for (let i = 0; i + 1 < rings.length; i++) {
      const [low = 0, high = 0] = [rings[i], rings[i + 1]];
      const [p, q, r, s] = [at(low, a, 0.8), at(low, b, 0.8), at(high, b, 0.8), at(high, a, 0.8)];
      const n = normalAt((low + high) / 2, (a + b) / 2);
      if (outline(low) > 0.05) add([p, r, q], n, [0.45, 0.65, 0.45]);
      if (outline(high) > 0.05) add([p, s, r], n, [0.45, 0.65, 0.65]);
    }
  }
  const spin = new Quaternion();
  for (let i = 0; i < clusters; i++) {
    const t = outline === CONE ? 1 - Math.sqrt(1 - random()) : random();
    const angle = random() * 2 * Math.PI;
    const centre = at(t, angle, 0.8 + 0.25 * random());
    const n = normalAt(t, angle);
    const tilt = new Vector3(random() - 0.5, random() - 0.2, random() - 0.5);
    const facing = n.clone().addScaledVector(tilt, 0.9).normalize();
    const size = leaf * (0.7 + 0.6 * random());
    spin.setFromUnitVectors(new Vector3(0, 0, 1), facing);
    const turn = random() * 2 * Math.PI;
    const corners = [0, 1, 2].map((k) => {
      const w = turn + (k * 2 * Math.PI) / 3;
      const c = new Vector3(Math.cos(w), Math.sin(w), 0).multiplyScalar(size).applyQuaternion(spin);
      return centre.clone().add(c.multiply(new Vector3(1, up, 1)));
    });
    const light = 0.75 + 0.4 * t + 0.25 * (random() - 0.5);
    add(corners, n, [light, light * 1.1, light * 0.9]);
  }
  return geometry();
}

/** An ornamental grass of unit radius and height: narrow blades from one root, each seen from both sides. */
function tuft(blades: number, seed: number) {
  const { add, geometry } = soup();
  const random = MathUtils.seededRandom;
  random(seed);
  const normal = new Vector3(0, 1, 0);
  for (let i = 0; i < blades; i++) {
    const angle = ((i + random()) / blades) * 2 * Math.PI;
    const out = new Vector3(Math.cos(angle), 0, Math.sin(angle));
    const side = new Vector3(-out.z, 0, out.x).multiplyScalar(0.09);
    const root = out.clone().multiplyScalar(0.15);
    const tip = out.multiplyScalar(0.35 + 0.65 * random()).setY(0.65 + 0.35 * random());
    const [a, b] = [root.clone().add(side), root.clone().sub(side)];
    add([a, b, tip], normal, [0.45, 0.45, 1.15]);
    add([b, a, tip], normal, [0.45, 0.45, 1.15]);
  }
  return geometry();
}

/**
 * One instanced mesh over the plants of `records` (x, y, z, height, radius each) that `pick` keeps. `scale` turns a
 * plant's height and radius into the model's; `colours` alternate, and vary how the plants look, not what they are.
 */
function planted(
  geometry: BufferGeometry,
  records: Float32Array,
  colours: readonly number[],
  pick: (height: number, radius: number) => boolean,
  scale: (height: number, radius: number) => readonly [number, number, number] = (h, r) => [
    r,
    h,
    r,
  ],
): InstancedMesh {
  const plants: (readonly [number, number, number, number, number])[] = [];
  for (let i = 0; i + 5 <= records.length; i += 5) {
    const [x = 0, y = 0, z = 0, h = 0, r = 0] = records.subarray(i, i + 5);
    if (pick(h, r)) plants.push([x, y, z, h, r]);
  }
  const vertexColors = geometry.attributes.color !== undefined;
  const material = new MeshLambertMaterial({ vertexColors, flatShading: !vertexColors });
  const mesh = new InstancedMesh(geometry, material, plants.length);
  const matrix = new Matrix4();
  const yAxis = new Vector3(0, 1, 0);
  const colour = new Color();
  plants.forEach(([x, y, z, h, r], i) => {
    const turn = new Quaternion().setFromAxisAngle(yAxis, i * 2.4);
    mesh.setMatrixAt(i, matrix.compose(new Vector3(x, y, z), turn, new Vector3(...scale(h, r))));
    // The golden ratio spreads the colours over neighbours without a visible repeat.
    const pick = Math.floor(((i * 0.618034) % 1) * colours.length);
    mesh.setColorAt(i, colour.setHex(colours[pick] ?? 0xffffff));
  });
  mesh.receiveShadow = true;
  return mesh;
}

/** A crown narrower than this share of the tree's height is drawn as a cone, the shape of the campus's spruces. */
const CONIFER = 0.25;

/**
 * Lidar trees (`trees.bin`) as three instanced models: a trunk for every tree and, by the crown's measured shape, a
 * round or a conical crown as wide as the lidar shows it.
 */
export function forest(records: Float32Array): Group {
  const conifer = (h: number, r: number) => r < CONIFER * h;
  const group = new Group();
  group.name = "trees";
  group.add(
    planted(
      new CylinderGeometry(0.012, 0.02, 0.6, 6).translate(0, 0.3, 0),
      records,
      [0x6e5640],
      () => true,
      (h) => [h, h, h],
    ),
    planted(
      foliage(BALL, 0.26, 300, 0.22, 11),
      records,
      [0x8fb866, 0xa0c46c, 0x7daa5c, 0xb2c26a],
      (h, r) => !conifer(h, r),
    ),
    planted(foliage(CONE, 0.1, 200, 0.22, 12), records, [0x5f8f5a, 0x6b9862], conifer),
  );
  for (const mesh of group.children) mesh.castShadow = true;
  return group;
}

/** The geometry narrowed so that no vertex is more than 1 from its axis: a plant stays inside its recorded radius. */
function withinRadius(geometry: BufferGeometry): BufferGeometry {
  const at = geometry.getAttribute("position");
  let reach = 1;
  for (let i = 0; i < at.count; i++) reach = Math.max(reach, Math.hypot(at.getX(i), at.getZ(i)));
  return geometry.scale(1 / reach, 1, 1 / reach);
}

/** A plant no wider than this share of its height is a grass; the bake makes the rows' plants 0.45 of it. */
const GRASS = 0.46;

/** Bed plants (`shrubs.bin`) as two instanced models: ornamental grasses and leafy shrubs. They cast no shadow. */
export function shrubbery(records: Float32Array): Group {
  const grass = (h: number, r: number) => r <= GRASS * h;
  const group = new Group();
  group.name = "shrubs";
  return group.add(
    planted(withinRadius(tuft(16, 21)), records, [0xb8c078, 0xd0c88c, 0xa4b468], grass),
    planted(
      withinRadius(foliage(DOME, 0, 22, 0.36, 22, [0, 0.6, 1])),
      records,
      [0x86b25c, 0x9cc464, 0x74a256, 0xb4c868, 0x80a868, 0x9cb85c, 0x8cae60, 0xa8806a],
      (h, r) => !grass(h, r),
    ),
  );
}

export interface Environment {
  /** Centres the shadow box on what the camera looks at. */
  follow(at: Vector3): void;
}

/**
 * Lights the scene with a hemisphere light and one sun casting one shadow map, draws the sky and the fog, and adds
 * the plants. Rendering only: nothing here reads or writes the simulation.
 */
export function environment(
  scene: Scene,
  renderer: WebGLRenderer,
  render: Object3D,
  trees: Float32Array | undefined,
  shrubs: Float32Array | undefined,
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
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;

  prepareMeshes(render, reflections(renderer, sky));
  scene.add(new HemisphereLight(0xe4eaf0, 0x9a8f7c, 2.5), sun, sun.target);
  if (trees !== undefined) scene.add(forest(trees));
  if (shrubs !== undefined) scene.add(shrubbery(shrubs));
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
