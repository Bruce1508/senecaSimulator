import {
  ACESFilmicToneMapping,
  type BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  type Object3D,
  Quaternion,
  type Scene,
  Vector3,
  type WebGLRenderer,
} from "three";
import { Sky } from "three/addons/objects/Sky.js";

const DEG = Math.PI / 180;
/** Towards the sun: azimuth 200° (south-southwest), elevation 40°, in the runtime frame (X east, Y up, Z south). */
export const SUN = new Vector3(
  Math.sin(200 * DEG) * Math.cos(40 * DEG),
  Math.sin(40 * DEG),
  -Math.cos(200 * DEG) * Math.cos(40 * DEG),
);
/** The one shadow map covers this square around the view (docs/ARCHITECTURE.md §8). */
export const SHADOW_BOX_M = 120;
export const SHADOW_MAP_PX = 2048;
const SUN_DISTANCE_M = 300;
const HORIZON = new Color(0xc4d3e2);

const across = new Vector3(0, 1, 0).cross(SUN).normalize();
const along = SUN.clone().cross(across);

/**
 * The shadow box centre for a view centred on `at`: moved across the light in whole shadow-map texels, so shadow
 * edges stay put while the view moves instead of shimmering.
 */
export function snapToTexel(at: Vector3): Vector3 {
  const texel = SHADOW_BOX_M / SHADOW_MAP_PX;
  const snap = (axis: Vector3) => Math.round(at.dot(axis) / texel) * texel;
  return across
    .clone()
    .multiplyScalar(snap(across))
    .addScaledVector(along, snap(along))
    .addScaledVector(SUN, at.dot(SUN));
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

  const sky = new Sky();
  sky.scale.setScalar(10_000);
  sky.material.uniforms.sunPosition = { value: SUN };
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

  render.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const terrain = object.name === "terrain";
    if (terrain && object.geometry.attributes.normal === undefined)
      object.geometry.computeVertexNormals();
    object.castShadow = !terrain;
    object.receiveShadow = true;
  });
  scene.add(sky, new HemisphereLight(0xdbe7f5, 0x7a6e58, 2.2), sun, sun.target);
  if (trees !== undefined) scene.add(forest(trees));

  return {
    follow(at) {
      const centre = snapToTexel(at);
      sun.target.position.copy(centre);
      sun.position.copy(centre).addScaledVector(SUN, SUN_DISTANCE_M);
    },
  };
}
