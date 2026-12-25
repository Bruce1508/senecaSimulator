import {
  BatchedMesh,
  BufferAttribute,
  type BufferGeometry,
  type Camera,
  Color,
  CustomBlending,
  DataTexture,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  type Object3D,
  OneFactor,
  OrthographicCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  type Texture,
  Vector3,
  Vector4,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
  WebGLRenderTarget,
  ZeroFactor,
} from "three";
import { compileFor } from "./compile";
import { fallenLeaves, Ground, type Litter, SHED_REACH, tilesAround, tufts } from "./groundcover";
import { timed } from "./marks";
import { ATLAS_PX, atlasUv, FALLEN_GRID } from "./plantatlas";
import {
  type Model,
  type Plant,
  random,
  readPlants,
  SHRUB_KINDS,
  SHRUB_VARIANTS,
  type ShrubKind,
  shrubByShape,
  shrubModel,
  TREE_KINDS,
  type TreeKind,
  treeByShape,
  treeModel,
  treeVariant,
} from "./plants";
import type { PlantRecords } from "./world";

/**
 * How far a class of plants is drawn at each level of detail, in metres for a plant `height` tall; a taller or lower
 * one scales the distances with its height, between `least` and `most`. Each pair is the band two levels dissolve in.
 */
export interface Reach {
  readonly near: readonly [number, number];
  readonly mid: readonly [number, number];
  readonly height: number;
  readonly least: number;
  readonly most: number;
}
export const TREE_REACH: Reach = {
  near: [17, 23],
  mid: [62, 74],
  height: 8,
  least: 0.75,
  most: 1.5,
};
export const SHRUB_REACH: Reach = {
  near: [12, 14],
  mid: [60, 78],
  height: 0.8,
  least: 0.65,
  most: 2.6,
};

export const reachScale = (reach: Reach, height: number) =>
  Math.min(Math.max(height / reach.height, reach.least), reach.most);
const smoothstep = ([a, b]: readonly [number, number], d: number) => {
  const t = Math.min(Math.max((d - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/**
 * The share of a plant's pixels each level of detail draws at a distance: the levels dissolve into one another as a
 * continuous function of distance, so none pops and no standing point flickers between two.
 */
export function shares(reach: Reach, height: number, distance: number) {
  const d = distance / reachScale(reach, height);
  const near = 1 - smoothstep(reach.near, d);
  const kept = 1 - smoothstep(reach.mid, d);
  return { near, mid: kept - near, far: 1 - kept };
}

interface Shared {
  readonly uTime: { value: number };
  readonly uWind: { value: number };
  /** The player drawn in third person, in the camera's frame; w is 0 when there is none to keep in sight. */
  readonly uShown: { value: Vector4 };
}

const PARS = /* glsl */ `
attribute vec4 plant;
uniform float uTime;
uniform float uWind;
uniform vec4 uReach;
uniform vec3 uSize;
varying vec4 vPlant;
varying vec3 vWash;
varying float vGreen;
varying vec2 vKeep;
varying float vGrain;
`;

/** World placement, dissolve band and wind. The meshes stand at the scene's origin, so the instance matrix is the world matrix. */
const PLACE = /* glsl */ `
#ifdef USE_BATCHING
  mat4 placed = batchingMatrix;
  vec4 tone = getBatchingColor(getIndirectIndex(gl_DrawID));
  vWash = tone.x * vec3(1.0 + 0.16 * tone.y, 1.0, 1.0 - 0.18 * tone.y);
  vGreen = tone.z;
#else
  mat4 placed = instanceMatrix;
  vWash = instanceColor;
  vGreen = 0.0;
#endif
  vPlant = plant;
  vGrain = mod(floor(plant.w * 255.0 + 0.5), 128.0) / 127.0;
  vec3 origin = placed[3].xyz;
  float tall = length(placed[1].xyz);
  float away = distance(cameraPosition, origin) / clamp(tall / uSize.x, uSize.y, uSize.z);
  float nearShare = 1.0 - smoothstep(uReach.x, uReach.y, away);
  float kept = 1.0 - smoothstep(uReach.z, uReach.w, away);
#ifdef FIELD
  transformed.y *= kept;
  vGrain = fract(sin(dot(origin.xz, vec2(12.9898, 78.233))) * 43758.5453);
  vKeep = vec2(0.0, kept);
#else
  vKeep = plant.w < 0.5 ? vec2(0.0, nearShare) : vec2(nearShare, kept);
#endif
  vec4 world = placed * vec4(transformed, 1.0);
  float up = max(world.y - origin.y, 0.0);
  float gust = 0.6 + 0.4 * sin(0.7 * uTime - 0.11 * origin.x - 0.07 * origin.z) + 0.25 * sin(1.9 * uTime + 0.4 * origin.x);
  float phase = dot(world.xyz, vec3(2.3, 1.7, 2.9));
  world.xz += uWind * gust * vec2(0.8, 0.6) * (0.0016 * up * sqrt(up) + 0.012 * plant.z * min(up, 1.0)) * (0.55 + 0.45 * sin(1.3 * uTime + origin.x + origin.z));
  world.xyz += uWind * gust * plant.z * min(up, 1.0) * 0.012 * vec3(sin(4.1 * uTime + phase), sin(3.3 * uTime + 1.7 * phase), cos(3.7 * uTime + phase));
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
`;

/** Half-transparent leaf edges as sample coverage, with the alpha mipmapping loses put back so far crowns stay full. */
const COVERAGE = /* glsl */ `
  vec2 texels = vMapUv * MAP_PX;
  float level = max(0.5 * log2(max(dot(dFdx(texels), dFdx(texels)), dot(dFdy(texels), dFdy(texels)))), 0.0);
  diffuseColor.a *= 1.0 + 0.1 * level;
`;

const FRAGMENT_PARS = /* glsl */ `
uniform vec4 uShown;
varying vec4 vPlant;
varying vec3 vWash;
varying float vGreen;
varying vec2 vKeep;
/** A leaf before it turned: green, about as bright. */
vec3 unturned(vec3 leaf) {
  float light = dot(leaf, vec3(0.45, 0.5, 0.05));
  return light * vec3(0.8, 1.02, 0.26);
}
/** How far a leaf has turned past a threshold: the redder of two neighbours turned first. */
float greenness(vec3 leaf, float threshold, float green) {
  float turned = threshold + 0.45 * (0.45 - min(leaf.g / max(leaf.r, 0.01), 1.0));
  return smoothstep(turned - 0.16, turned + 0.16, green);
}
`;

/** A card seen from its edge is a streak, not leaves: it thins out as it turns away. */
const EDGE_ON = /* glsl */ `
#ifndef FIELD
  vec3 face = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
  diffuseColor.a *= vPlant.z < 0.01 ? 1.0 : smoothstep(0.04, 0.3, abs(dot(face, normalize(vViewPosition))));
#endif
`;

/** Whole cards give way one by one: a dither over the pixels showed as a dotted grid on every crown between two levels. */
const DISSOLVE = /* glsl */ `
  if (vGrain < vKeep.x || vGrain >= vKeep.y) discard;
  // Leaves right before the eye would cover the view.
  if (vPlant.z > 0.01 && vGrain > smoothstep(0.5, 1.1, vViewPosition.z)) discard;
#ifndef FIELD
  // Nor may a crown hide the player from a camera behind it: it opens around the line of sight.
  if (uShown.w > 0.0) {
    float along = dot(-vViewPosition, uShown.xyz) / dot(uShown.xyz, uShown.xyz);
    vec3 aside = -vViewPosition - along * uShown.xyz;
    float opening = length(aside * vec3(1.2, 0.85, 1.0)) / mix(0.7, 1.3, min(along, 1.0));
    if (along < 1.0 + 0.4 / length(uShown.xyz) && (vPlant.z > 0.01 ? vGrain >= smoothstep(0.7, 1.25, opening) : opening < 0.8)) discard;
  }
#endif
`;
/** A far tree's picture takes over in patches the size of a spray of leaves. */
const FAR_DISSOLVE = /* glsl */ `
  if (clump(vAt * 17.0 + 31.0 * vWash.xy) < vKeep.x) discard;
`;
const CLUMP = /* glsl */ `
float speck(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
/** Smooth noise, 0 to 1, spread about evenly. */
float clump(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  f *= f * (3.0 - 2.0 * f);
  float n = mix(mix(speck(i), speck(i + vec2(1.0, 0.0)), f.x), mix(speck(i + vec2(0.0, 1.0)), speck(i + 1.0), f.x), f.y);
  return smoothstep(0.1, 0.9, n);
}
`;

/** Leaves let part of the light behind them through, coloured twice by the leaf, and scatter the rest a little past the edge. */
const LEAF_LIGHT = /* glsl */ `
void RE_Direct_Leaf(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight) {
  float leaf = step(0.01, vPlant.z);
  float facing = dot(geometryNormal, directLight.direction);
  float front = saturate((facing + 0.45 * leaf) / (1.0 + 0.45 * leaf));
  float glow = leaf * (0.16 * saturate(0.5 - facing) + 0.42 * pow4(saturate(dot(-geometryViewDir, directLight.direction))));
  vec3 through = material.diffuseColor * (0.35 + 1.5 * material.diffuseColor);
  float open = mix(0.45, 1.0, vPlant.x);
  reflectedLight.directDiffuse += open * directLight.color * RECIPROCAL_PI * (front * material.diffuseColor + glow * through);
}
void RE_IndirectDiffuse_Leaf(const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight) {
  reflectedLight.indirectDiffuse += vPlant.x * irradiance * BRDF_Lambert(material.diffuseColor);
}
#undef RE_Direct
#undef RE_IndirectDiffuse
#define RE_Direct RE_Direct_Leaf
#define RE_IndirectDiffuse RE_IndirectDiffuse_Leaf
`;

const reachUniforms = ({ near, mid, height, least, most }: Reach) => ({
  uReach: { value: new Vector4(...near, ...mid) },
  uSize: { value: new Vector3(height, least, most) },
});

/** The replaced chunk must exist: a renamed one would drop a plant's placement or lighting silently. */
function swap(source: string, chunk: string, code: string): string {
  const include = `#include <${chunk}>`;
  if (!source.includes(include)) throw new Error(`three's shader has no ${include}`);
  return source.replace(include, code);
}

/** Coverage leaves its alpha in the canvas, which would let the page shine through the leaves' edges: the canvas keeps its own. */
const OPAQUE = {
  blending: CustomBlending,
  blendSrc: OneFactor,
  blendDst: ZeroFactor,
  blendSrcAlpha: ZeroFactor,
  blendDstAlpha: OneFactor,
} as const;

/** The one material of every leaf, stem and blade: cards of `atlas`, lit by the normals the models carry. */
function plantMaterial(
  atlas: Texture,
  shared: Shared,
  reach: Reach,
  field: boolean,
): MeshLambertMaterial {
  const material = new MeshLambertMaterial({
    map: atlas,
    alphaTest: 0.4,
    alphaToCoverage: true,
    ...OPAQUE,
    side: DoubleSide,
  });
  if (field) material.defines = { FIELD: "" };
  const uniforms = { ...shared, ...reachUniforms(reach) };
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, uniforms);
    let vertex = swap(
      shader.vertexShader,
      "common",
      `#include <common>\n${PARS}${field ? "attribute vec2 shift;" : ""}`,
    );
    vertex = swap(vertex, "uv_vertex", `#include <uv_vertex>\n${field ? "vMapUv += shift;" : ""}`);
    vertex = swap(vertex, "color_vertex", "");
    vertex = swap(vertex, "project_vertex", PLACE);
    shader.vertexShader = swap(vertex, "worldpos_vertex", "vec4 worldPosition = world;");
    let fragment = swap(
      shader.fragmentShader,
      "common",
      `#include <common>\n#define MAP_PX ${ATLAS_PX.toFixed(1)}\nvarying float vGrain;\n${FRAGMENT_PARS}`,
    );
    fragment = swap(fragment, "clipping_planes_fragment", DISSOLVE);
    fragment = swap(fragment, "color_fragment", "");
    fragment = swap(
      fragment,
      "map_fragment",
      `// Sharper than the default level: the leaves' own light and dark is what keeps a card from reading as one leaf.
      diffuseColor *= texture2D(map, vMapUv, -0.7);
      diffuseColor.rgb = mix(diffuseColor.rgb, unturned(diffuseColor.rgb), vPlant.y > 0.99 ? 0.0 : greenness(diffuseColor.rgb, vPlant.y, vGreen)) * vWash;`,
    );
    fragment = swap(
      fragment,
      "alphatest_fragment",
      `${COVERAGE}
      ${EDGE_ON}
      diffuseColor.a = saturate((diffuseColor.a - alphaTest) / max(fwidth(diffuseColor.a), 1e-3) + 0.5);
      if (diffuseColor.a < 0.05) discard;`,
    );
    fragment = swap(fragment, "normal_fragment_maps", "normal = normalize(vNormal);");
    shader.fragmentShader = swap(
      fragment,
      "lights_lambert_pars_fragment",
      `#include <lights_lambert_pars_fragment>\n${LEAF_LIGHT}`,
    );
  };
  material.customProgramCacheKey = () => `plant${field ? "-field" : ""}`;
  return material;
}

/** The shadow pass's material: the cards' cut-outs, as full at the shadow map's coarse texels as near. */
function plantDepth(atlas: Texture): MeshDepthMaterial {
  const material = new MeshDepthMaterial({ map: atlas, alphaTest: 0.5, side: DoubleSide });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    const fragment = swap(
      shader.fragmentShader,
      "common",
      `#include <common>\n#define MAP_PX ${ATLAS_PX.toFixed(1)}`,
    );
    shader.fragmentShader = swap(
      fragment,
      "alphatest_fragment",
      `${COVERAGE}\n#include <alphatest_fragment>`,
    );
  };
  material.customProgramCacheKey = () => "plant-depth";
  return material;
}

/** How a plant differs from the others of its kind: brightness, warmth (-1 to 1) and the share of it still green. */
type Tone = readonly [light: number, warmth: number, green: number];

/** Early October: the share of a kind's leaves still green, from its most turned trees to its least. */
const GREEN: Partial<Record<TreeKind | ShrubKind, readonly [number, number]>> = {
  maple: [0, 0.5],
  sugar_maple: [0.05, 0.62],
  honey_locust: [0, 0.4],
  linden: [0.25, 0.75],
  oak: [0.2, 0.75],
  birch: [0.05, 0.5],
  serviceberry: [0, 0.4],
  dogwood: [0, 0.35],
  spirea: [0, 0.4],
  sumac: [0, 0.2],
};

function toneOf(plant: Plant<TreeKind | ShrubKind>, rnd: () => number): Tone {
  const [low, high] = GREEN[plant.kind] ?? [0, 0];
  return [0.86 + 0.28 * rnd(), 2 * rnd() - 1, low + (high - low) * rnd()];
}

/** A generator that depends on where the plant stands, so re-ordering the records changes no plant. */
const ownRandom = (plant: Plant<string>) =>
  random(Math.round(plant.x * 128) * 7919 + Math.round(plant.z * 128));

const Y = new Vector3(0, 1, 0);
const placement = ({ x, y, z, height, radius }: Plant<string>, turn: number) =>
  new Matrix4().compose(
    new Vector3(x, y, z),
    new Quaternion().setFromAxisAngle(Y, turn),
    new Vector3(radius, height, radius),
  );

/** A plant as it is drawn: its record, its model and what makes it differ from its neighbours. */
export interface Planted<K extends TreeKind | ShrubKind> {
  readonly plant: Plant<K>;
  readonly model: string;
  readonly turn: number;
  readonly tone: Tone;
}

/** Room beyond a dissolve band for how far the eye moves between two updates, in metres. */
const SLACK_M = 2;

/**
 * Every plant of a class in one draw call: two instances per plant, its near and its mid model, of which the shader
 * dissolves one into the other. `update` hides what is out of reach; the shadow pass draws the mid models only.
 */
export class PlantBatch extends BatchedMesh {
  readonly #planted: readonly Planted<TreeKind | ShrubKind>[];
  readonly #reach: Reach;
  readonly #at = new Vector3(Number.POSITIVE_INFINITY, 0, 0);

  constructor(
    planted: readonly Planted<TreeKind | ShrubKind>[],
    models: ReadonlyMap<string, Model>,
    reach: Reach,
    material: MeshLambertMaterial,
  ) {
    const geometries = [...models.values()].flatMap(({ near, mid }) => [near, mid]);
    const total = (count: (g: BufferGeometry) => number) =>
      geometries.reduce((n, g) => n + count(g), 0);
    super(
      2 * planted.length,
      total((g) => g.getAttribute("position").count),
      total((g) => g.index?.count ?? 0),
      material,
    );
    this.#planted = planted;
    this.#reach = reach;
    const ids = new Map(
      [...models].map(([name, { near, mid }]) => [
        name,
        [this.addGeometry(near), this.addGeometry(mid)] as const,
      ]),
    );
    for (const { plant, model, turn, tone } of planted) {
      const [near, mid] = ids.get(model) ?? [];
      if (near === undefined || mid === undefined) throw new Error(`no geometry for ${model}`);
      const matrix = placement(plant, turn);
      for (const geometry of [near, mid]) {
        const id = this.addInstance(geometry);
        this.setMatrixAt(id, matrix);
        this.setColorAt(id, new Vector4(...tone, 1));
      }
    }
    this.receiveShadow = true;
    this.castShadow = true;
    this.frustumCulled = false;
  }

  update(eye: Vector3): void {
    if (eye.distanceTo(this.#at) < SLACK_M / 2) return;
    this.#at.copy(eye);
    this.#show(eye);
  }

  #show(eye: Vector3) {
    const { near, mid } = this.#reach;
    this.#planted.forEach(({ plant }, i) => {
      const scale = reachScale(this.#reach, plant.height);
      const d = Math.hypot(plant.x - eye.x, plant.y - eye.y, plant.z - eye.z);
      this.setVisibleAt(2 * i, d < near[1] * scale + SLACK_M);
      this.setVisibleAt(2 * i + 1, d > near[0] * scale - SLACK_M && d < mid[1] * scale + SLACK_M);
    });
  }

  override onBeforeShadow(...args: Parameters<BatchedMesh["onBeforeShadow"]>): void {
    this.#planted.forEach((_, i) => {
      this.setVisibleAt(2 * i, false);
      this.setVisibleAt(2 * i + 1, true);
    });
    super.onBeforeShadow(...args);
    this.#show(this.#at);
  }
}

/** The pictures of a far tree: three around it at eye level, two from 38° up, one from above. A picture seen from behind is mirrored. */
const VIEWS = [
  [0, 0.1],
  [1, 0.1],
  [2, 0.1],
  [0, 0.66],
  [1.5, 0.66],
  [0, 1.45],
].map(([third = 0, elevation = 0]) => ({ azimuth: (third * Math.PI) / 3, elevation }));
const PICTURE_PX = [144, 176] as const;
const GUTTER_PX = 3;
const PICTURES_PER_ROW = 12;

/**
 * The near models drawn from every VIEW into one sheet: unlit colour × openness, premultiplied, square-root encoded.
 * It is drawn, and the models disposed of, once `drawn` resolves.
 */
function pictures(
  renderer: WebGLRenderer,
  atlas: Texture,
  models: readonly { model: Model; aspect: number }[],
) {
  const [w, h] = PICTURE_PX;
  const count = models.length * VIEWS.length;
  const width = PICTURES_PER_ROW * w;
  const height = Math.max(Math.ceil(count / PICTURES_PER_ROW), 1) * h;
  const material = new MeshBasicMaterial({ map: atlas, side: DoubleSide });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.vertexShader = swap(
      swap(
        shader.vertexShader,
        "common",
        "#include <common>\nattribute vec4 plant;\nvarying vec4 vPlant;",
      ),
      "begin_vertex",
      "#include <begin_vertex>\nvPlant = plant;",
    );
    let fragment = swap(
      shader.fragmentShader,
      "common",
      `#include <common>\nvarying vec4 vPlant;\n#define MAP_PX ${ATLAS_PX.toFixed(1)}`,
    );
    fragment = swap(
      fragment,
      "alphatest_fragment",
      `${COVERAGE}\nif (diffuseColor.a < 0.45) discard;`,
    );
    shader.fragmentShader = swap(
      fragment,
      "dithering_fragment",
      "gl_FragColor = vec4(sqrt(diffuseColor.rgb * mix(0.55, 1.0, vPlant.x) * mix(0.75, 1.0, vPlant.x)), 1.0);",
    );
  };
  const scene = new Scene();
  models.forEach(({ model, aspect }, m) => {
    VIEWS.forEach(({ azimuth, elevation }, v) => {
      const mesh = new Mesh(model.near, material);
      const i = m * VIEWS.length + v;
      const half = 0.5 * Math.cos(elevation) + aspect * Math.sin(elevation);
      const at = new Matrix4().makeTranslation(
        ((i % PICTURES_PER_ROW) + 0.5) * w,
        (Math.floor(i / PICTURES_PER_ROW) + 0.5) * h,
        0,
      );
      at.multiply(
        new Matrix4().makeScale((w / 2 - GUTTER_PX) / aspect, (h / 2 - GUTTER_PX) / half, 1),
      );
      at.multiply(new Matrix4().makeRotationX(elevation));
      at.multiply(new Matrix4().makeRotationY(-azimuth));
      at.multiply(new Matrix4().makeScale(aspect, 1, aspect));
      at.multiply(new Matrix4().makeTranslation(0, -0.5, 0));
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(at);
      mesh.frustumCulled = false;
      scene.add(mesh);
    });
  });
  const camera = new OrthographicCamera(0, width, height, 0, -10, 10);
  const drawn = new WebGLRenderTarget(width, height, { samples: 4 });
  const sheet = new WebGLRenderTarget(width, height, {
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: LinearMipmapLinearFilter,
    magFilter: LinearFilter,
  });
  sheet.texture.colorSpace = NoColorSpace;
  sheet.texture.anisotropy = 4;
  // The multisampled buffers are freed after resolving into the sheet that is kept.
  const copy = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      uniforms: { map: { value: drawn.texture } },
      vertexShader:
        "varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader:
        "uniform sampler2D map; varying vec2 at; void main() { gl_FragColor = texture2D(map, at); }",
      depthTest: false,
      depthWrite: false,
    }),
  );
  copy.frustumCulled = false;
  const copied = new Scene().add(copy);
  const draw = () => {
    const clear = renderer.getClearColor(new Color());
    const alpha = renderer.getClearAlpha();
    const shadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(drawn);
    renderer.render(scene, camera);
    renderer.setRenderTarget(sheet);
    renderer.render(copied, camera);
    renderer.setRenderTarget(null);
    renderer.setClearColor(clear, alpha);
    renderer.shadowMap.enabled = shadows;
    copy.geometry.dispose();
    copy.material.dispose();
    material.dispose();
    drawn.dispose();
    for (const { model } of models) model.near.dispose();
  };
  const ready = Promise.all([
    compileFor(renderer, drawn, scene, camera, scene),
    compileFor(renderer, sheet, copied, camera, copied),
  ]);
  return { sheet: sheet.texture, drawn: ready.then(() => timed("far-tree-pictures", draw)) };
}

const FAR_PARS = /* glsl */ `
attribute vec3 tone;
attribute float picture;
uniform vec4 uReach;
uniform vec3 uSize;
uniform vec2 uSheet;
uniform vec3 uSun;
varying vec4 vPlant;
varying vec3 vWash;
varying float vGreen;
varying vec2 vKeep;
varying vec2 vAt;
varying vec3 vRight;
varying vec3 vUp;
varying vec3 vOut;
`;

const FAR_PLACE = /* glsl */ `
  float wide = length(instanceMatrix[0].xyz);
  float tall = length(instanceMatrix[1].xyz);
  vec3 origin = instanceMatrix[3].xyz;
  float away = distance(cameraPosition, origin) / clamp(tall / uSize.x, uSize.y, uSize.z);
  float kept = 1.0 - smoothstep(uReach.z, uReach.w, away);
  vKeep = vec2(kept, 2.0);
  vPlant = vec4(1.0, 0.5, 1.0, 1.0);
  vWash = tone.x * vec3(1.0 + 0.16 * tone.y, 1.0, 1.0 - 0.18 * tone.y);
  vGreen = tone.z;
  vec3 middle = origin + vec3(0.0, 0.5 * tall, 0.0);
  vec3 toEye = normalize(cameraPosition - middle);
  float elevation = asin(clamp(toEye.y, 0.0, 1.0));
  float turn = atan(toEye.x, toEye.z) - atan(-instanceMatrix[0].z, instanceMatrix[0].x);
  float sixth = floor(mod(turn / PI2 * 6.0 + 0.5, 6.0));
  float quarter = floor(mod(turn / PI2 * 4.0 + 0.5, 4.0));
  float view = elevation < 0.38 ? mod(sixth, 3.0) : elevation < 1.05 ? 3.0 + mod(quarter, 2.0) : 5.0;
  float mirrored = elevation < 0.38 ? step(2.5, sixth) : elevation < 1.05 ? step(1.5, quarter) : 0.0;
  vec3 right = normalize(vec3(toEye.z, 0.0, -toEye.x) + vec3(1e-5, 0.0, 0.0));
  vec3 above = cross(toEye, right);
  vAt = position.xy * 2.0;
  float half_ = 0.5 * tall * cos(elevation) + wide * sin(elevation);
  vec4 world = vec4(middle + right * vAt.x * wide + above * vAt.y * half_, 1.0);
  float cell = picture * ${VIEWS.length.toFixed(1)} + view;
  vec2 corner = vec2(mod(cell, ${PICTURES_PER_ROW.toFixed(1)}), floor(cell / ${PICTURES_PER_ROW.toFixed(1)}));
  vec2 inside = (0.5 + 0.5 * vec2(mirrored > 0.5 ? -vAt.x : vAt.x, vAt.y) * (1.0 - 2.0 * ${GUTTER_PX.toFixed(1)} / vec2(${PICTURE_PX[0].toFixed(1)}, ${PICTURE_PX[1].toFixed(1)})));
  vMapUv = (corner + inside) * vec2(${PICTURE_PX[0].toFixed(1)}, ${PICTURE_PX[1].toFixed(1)}) / uSheet;
  vRight = (viewMatrix * vec4(right, 0.0)).xyz;
  vUp = (viewMatrix * vec4(above, 0.0)).xyz;
  vOut = (viewMatrix * vec4(toEye, 0.0)).xyz;
  vec4 mvPosition = viewMatrix * world;
  gl_Position = kept > 0.999 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mvPosition;
`;

/** Every tree again as one quad with a picture of its model, shown where the mid model has dissolved. */
function farTrees(
  planted: readonly Planted<TreeKind>[],
  picture: ReadonlyMap<string, number>,
  sheet: Texture,
  reach: Reach,
  sun: Vector3,
): InstancedMesh {
  const { width, height } = sheet.image as { width: number; height: number };
  const material = new MeshLambertMaterial({
    map: sheet,
    alphaTest: 0.4,
    alphaToCoverage: true,
    ...OPAQUE,
  });
  const uniforms = {
    ...reachUniforms(reach),
    uSheet: { value: [width, height] },
    uSun: { value: sun },
  };
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, uniforms);
    let vertex = swap(shader.vertexShader, "common", `#include <common>\n${FAR_PARS}`);
    vertex = swap(vertex, "project_vertex", FAR_PLACE);
    // Looked up past the tree towards the sun, so a building shades the picture and the tree's own shadow does not.
    shader.vertexShader = swap(
      vertex,
      "worldpos_vertex",
      "vec4 worldPosition = vec4(world.xyz + uSun * 1.7 * wide, 1.0);",
    );
    let fragment = swap(
      shader.fragmentShader,
      "common",
      `#include <common>\n#define MAP_PX vec2(${width.toFixed(1)}, ${height.toFixed(1)})\n${FRAGMENT_PARS}${CLUMP}varying vec2 vAt;\nvarying vec3 vRight;\nvarying vec3 vUp;\nvarying vec3 vOut;`,
    );
    fragment = swap(fragment, "clipping_planes_fragment", FAR_DISSOLVE);
    fragment = swap(
      fragment,
      "map_fragment",
      `vec4 sampled = texture2D(map, vMapUv);
      vec3 leaf = pow2(sampled.rgb / max(sampled.a, 0.02));
      float turned = 0.62 - 0.5 * length(vAt) * (0.7 + 0.3 * vAt.y) + 0.34 * (clump(vAt * 5.0 + 47.0 * vWash.xy) - 0.5);
      float isLeaf = smoothstep(-0.75, -0.5, vAt.y);
      diffuseColor = vec4(mix(leaf, unturned(leaf), isLeaf * greenness(leaf, turned, vGreen)) * vWash, sampled.a);`,
    );
    fragment = swap(
      fragment,
      "alphatest_fragment",
      `${COVERAGE}
      diffuseColor.a = saturate((diffuseColor.a - alphaTest) / max(fwidth(diffuseColor.a), 1e-3) + 0.5);
      if (diffuseColor.a < 0.05) discard;`,
    );
    fragment = swap(
      fragment,
      "normal_fragment_maps",
      "normal = normalize(vRight * vAt.x + vUp * (0.8 * vAt.y + 0.25) + vOut * (0.25 + 0.75 * sqrt(max(1.0 - dot(vAt, vAt), 0.0))));",
    );
    shader.fragmentShader = swap(
      fragment,
      "lights_lambert_pars_fragment",
      `#include <lights_lambert_pars_fragment>\n${LEAF_LIGHT}`,
    );
  };
  material.customProgramCacheKey = () => "plant-far";
  const mesh = new InstancedMesh(new PlaneGeometry(1, 1), material, planted.length);
  const tones = new Float32Array(3 * planted.length);
  const which = new Float32Array(planted.length);
  planted.forEach(({ plant, model, turn, tone }, i) => {
    mesh.setMatrixAt(i, placement(plant, turn));
    tones.set(tone, 3 * i);
    which[i] = picture.get(model) ?? 0;
  });
  mesh.geometry.setAttribute("tone", new InstancedBufferAttribute(tones, 3));
  mesh.geometry.setAttribute("picture", new InstancedBufferAttribute(which, 1));
  mesh.name = "trees-far";
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

/** Small things on the ground around the eye, gathered again from cached patches whenever it has moved REGATHER_M. */
export const REGATHER_M = 2;
const TUFT_REACH: Reach = { near: [0, 1], mid: [8, 14], height: 1, least: 1, most: 1 };
const LEAF_REACH: Reach = { near: [0, 1], mid: [34, 44], height: 1, least: 1, most: 1 };
/** Over the 69,426 tufts within reach of the lushest point of the real bake. */
const MOST_TUFTS = 72_000;
const MOST_LEAVES = 20_000;

export interface Patch {
  readonly count: number;
  readonly matrix: Float32Array;
  readonly colour: Float32Array;
  readonly shift: Float32Array;
}

/**
 * An instanced mesh holding what `patches` gives within `reach` of the eye. Making a patch takes far longer than copying
 * it, so between two gatherings it has those the next one may add made, one a frame.
 */
export function field(
  name: string,
  geometry: BufferGeometry,
  material: MeshLambertMaterial,
  most: number,
  reach: number,
  patches: (eye: Vector3, reach: number) => Iterable<Patch>,
  work: { patches: number; bytes: number },
) {
  const mesh = new InstancedMesh(geometry, material, most);
  mesh.setColorAt(0, new Color());
  const colour = mesh.instanceColor as InstancedBufferAttribute;
  const shift = new InstancedBufferAttribute(new Float32Array(2 * most), 2);
  geometry.setAttribute("shift", shift);
  mesh.name = name;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.count = 0;
  const gathered = new Vector3(Number.POSITIVE_INFINITY, 0, 0);
  let ahead = false;
  const makeOne = () => {
    const { patches: made } = work;
    for (const _ of patches(gathered, reach + 2 * REGATHER_M)) if (work.patches > made) return;
    ahead = false;
  };
  const update = (eye: Vector3) => {
    if (eye.distanceTo(gathered) < REGATHER_M) {
      if (ahead) makeOne();
      return;
    }
    ahead = true;
    gathered.copy(eye);
    let n = 0;
    for (const patch of patches(eye, reach + REGATHER_M)) {
      const count = Math.min(patch.count, most - n);
      mesh.instanceMatrix.array.set(patch.matrix.subarray(0, 16 * count), 16 * n);
      colour.array.set(patch.colour.subarray(0, 3 * count), 3 * n);
      shift.array.set(patch.shift.subarray(0, 2 * count), 2 * n);
      n += count;
    }
    mesh.count = n;
    for (const [attribute, size] of [
      [mesh.instanceMatrix, 16],
      [colour, 3],
      [shift, 2],
    ] as const) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, size * n);
      work.bytes += size * n * Float32Array.BYTES_PER_ELEMENT;
      attribute.needsUpdate = true;
    }
  };
  return { mesh, update };
}

function patchOf(
  litter: readonly Litter[],
  place: (l: Litter) => Matrix4,
  look: (l: Litter) => { colour: Color; shift: readonly [number, number] },
): Patch {
  const patch = {
    count: litter.length,
    matrix: new Float32Array(16 * litter.length),
    colour: new Float32Array(3 * litter.length),
    shift: new Float32Array(2 * litter.length),
  };
  litter.forEach((l, i) => {
    place(l).toArray(patch.matrix, 16 * i);
    const { colour, shift } = look(l);
    colour.toArray(patch.colour, 3 * i);
    patch.shift.set(shift, 2 * i);
  });
  return patch;
}

/** The mean colour a mesh shows, so tufts grow in the colour of the lawn under them. */
function meanColour(mesh: Mesh | undefined, fallback: number): Color {
  const material = mesh?.material;
  const colour = new Color(fallback);
  if (!(material instanceof MeshStandardMaterial)) return colour;
  const image = material.map?.image as CanvasImageSource | undefined;
  const c = Object.assign(document.createElement("canvas"), { width: 8, height: 8 }).getContext(
    "2d",
  );
  if (image === undefined || c === null) return material.color.clone();
  c.drawImage(image, 0, 0, 8, 8);
  const { data } = c.getImageData(0, 0, 8, 8);
  const sum = [0, 0, 0];
  data.forEach((v, i) => {
    if (i % 4 < 3) sum[i % 4] = (sum[i % 4] ?? 0) + v / (64 * 255);
  });
  return colour
    .setRGB(sum[0] ?? 0, sum[1] ?? 0, sum[2] ?? 0, SRGBColorSpace)
    .multiply(material.color);
}

const nameOf = (object: Object3D) =>
  typeof object.userData.name === "string" ? object.userData.name : object.name;

/** A card of one atlas cell for a field, `width` × 1, standing on the ground or lying on it. */
function fieldCard(
  corners: readonly (readonly [number, number, number])[],
  uv: readonly (readonly [number, number])[],
  open: readonly number[],
): BufferGeometry {
  const g = new PlaneGeometry(1, 1);
  const position = g.getAttribute("position");
  const normal = g.getAttribute("normal");
  const at = g.getAttribute("uv");
  const plant = new Float32Array(16);
  corners.forEach((p, i) => {
    position.setXYZ(i, ...p);
    normal.setXYZ(i, 0, 1, 0);
    at.setXY(i, ...(uv[i] ?? [0, 0]));
    plant.set([open[i] ?? 1, 1, p[1] > 0.5 ? 0.5 : 0.02, 0], 4 * i);
  });
  g.setAttribute("plant", new BufferAttribute(plant, 4));
  return g;
}

export interface Vegetation {
  readonly group: Group;
  /** Resolves once the far trees' pictures are drawn, before which no frame may show them. */
  readonly drawn: Promise<void>;
  /** Since the start: patches of grass and leaves made, and bytes of them marked for upload. */
  readonly work: Readonly<{ patches: number; bytes: number }>;
  /** Whether the plants move, so a still view must be drawn again. */
  readonly moves: boolean;
  /** Chooses what is drawn around the eye; `time` in seconds moves the wind; no crown hides `shown` from the camera. */
  update(camera: Camera, time: number, shown?: Vector3): void;
}

/** Every model the records use, once. */
export function plantTrees(trees: readonly Plant<TreeKind>[]) {
  const models = new Map<string, Model>();
  const planted = trees.map((plant): Planted<TreeKind> => {
    const rnd = ownRandom(plant);
    const variant = treeVariant(plant.height, rnd());
    const model = `${plant.kind}:${variant}`;
    if (!models.has(model)) models.set(model, treeModel(plant.kind, variant));
    return { plant, model, turn: 2 * Math.PI * rnd(), tone: toneOf(plant, rnd) };
  });
  return { planted, models };
}

export function plantShrubs(shrubs: readonly Plant<ShrubKind>[]) {
  const models = new Map<string, Model>();
  const planted = shrubs.map((plant): Planted<ShrubKind> => {
    const rnd = ownRandom(plant);
    const variant = Math.floor(SHRUB_VARIANTS * rnd());
    const model = `${plant.kind}:${variant}`;
    if (!models.has(model)) models.set(model, shrubModel(plant.kind, variant));
    return { plant, model, turn: 2 * Math.PI * rnd(), tone: toneOf(plant, rnd) };
  });
  return { planted, models };
}

/**
 * Trees and bed plants of the bake, the lawn's blades around the eye and the leaves under the trees, built at load (the
 * `vegetation` performance measure) with the pictures `painted` holds (`drawAtlas`). Rendering only: the simulation knows none of it.
 */
export function vegetation(
  renderer: WebGLRenderer,
  render: Object3D,
  sun: Vector3,
  records: PlantRecords,
  wind: boolean,
  painted: Uint8ClampedArray<ArrayBuffer>,
): Vegetation {
  performance.mark("vegetation-start");
  const trees = [records.trees, records.context_trees].flatMap((r) =>
    r === undefined ? [] : readPlants(r, TREE_KINDS, treeByShape),
  );
  const shrubs =
    records.shrubs === undefined ? [] : readPlants(records.shrubs, SHRUB_KINDS, shrubByShape);
  const atlas = new DataTexture(painted, ATLAS_PX, ATLAS_PX);
  atlas.colorSpace = SRGBColorSpace;
  atlas.generateMipmaps = true;
  atlas.minFilter = LinearMipmapLinearFilter;
  atlas.magFilter = LinearFilter;
  atlas.anisotropy = 4;
  atlas.needsUpdate = true;
  const shared: Shared = {
    uTime: { value: 0 },
    uWind: { value: wind ? 1 : 0 },
    uShown: { value: new Vector4() },
  };
  const group = new Group();
  group.name = "vegetation";
  const updates: ((eye: Vector3) => void)[] = [];
  const work = { patches: 0, bytes: 0 };
  let drawn = Promise.resolve();
  const add = (mesh: Mesh, update?: (eye: Vector3) => void) => {
    group.add(mesh);
    if (update !== undefined) updates.push(update);
  };

  const batch = (
    name: string,
    planted: readonly Planted<TreeKind | ShrubKind>[],
    models: ReadonlyMap<string, Model>,
    reach: Reach,
  ) => {
    const mesh = new PlantBatch(planted, models, reach, plantMaterial(atlas, shared, reach, false));
    mesh.name = name;
    mesh.customDepthMaterial = plantDepth(atlas);
    add(mesh, (eye) => mesh.update(eye));
  };
  if (trees.length > 0) {
    const { planted, models } = timed("tree-models", () => plantTrees(trees));
    batch("trees", planted, models, TREE_REACH);
    const shown: { model: Model; aspect: number }[] = [];
    const picture = new Map<string, number>();
    for (const kind of TREE_KINDS)
      for (const forms of [[0, 1], [2]]) {
        const names = forms.map((v) => `${kind}:${v}`);
        const own = planted.find(({ model }) => names.includes(model));
        const model = own === undefined ? undefined : models.get(own.model);
        if (own === undefined || model === undefined) continue;
        for (const name of names) picture.set(name, shown.length);
        shown.push({ model, aspect: own.plant.radius / own.plant.height });
      }
    const far = pictures(renderer, atlas, shown);
    drawn = far.drawn;
    add(farTrees(planted, picture, far.sheet, TREE_REACH, sun));
  }
  if (shrubs.length > 0) {
    const { planted, models } = plantShrubs(shrubs);
    batch("shrubs", planted, models, SHRUB_REACH);
  }

  const ground = timed("ground-index", () => new Ground(render));
  let lawn: Mesh | undefined;
  render.traverse((o) => {
    if (o instanceof Mesh && nameOf(o) === "ground/grass") lawn = o;
  });
  if (lawn !== undefined) {
    const green = meanColour(lawn, 0x6b7a3c);
    const [l, b] = atlasUv("grass", 0.02, 0);
    const [r, t] = atlasUv("grass", 0.98, 1);
    const meadow = atlasUv("meadow", 0.02, 0);
    const card = fieldCard(
      [
        [-1.7, 1, 0],
        [1.7, 1, 0],
        [-1.7, 0, 0],
        [1.7, 0, 0],
      ],
      [
        [l, t],
        [r, t],
        [l, b],
        [r, b],
      ],
      [1, 1, 0.7, 0.7],
    );
    const cache = new Map<string, Patch>();
    const white = new Color(1, 1, 1);
    const tile = (i: number, k: number) => {
      const key = `${i},${k}`;
      let patch = cache.get(key);
      if (patch === undefined) {
        patch = patchOf(
          tufts(ground, i, k),
          (u) => {
            const wide = u.cell === "lawn" ? u.size * 0.72 : u.size * 0.42;
            return new Matrix4().compose(
              new Vector3(u.x, u.y, u.z),
              new Quaternion().setFromAxisAngle(Y, u.turn),
              new Vector3(wide, u.size, wide),
            );
          },
          (u) => ({
            colour: (u.cell === "lawn" ? green : white)
              .clone()
              .multiplyScalar(u.light * (u.cell === "lawn" ? 1.75 : 0.95)),
            shift: u.cell === "lawn" ? [0, 0] : [meadow[0] - l, meadow[1] - b],
          }),
        );
        cache.set(key, patch);
        work.patches++;
      }
      return patch;
    };
    const { mesh, update } = field(
      "tufts",
      card,
      plantMaterial(atlas, shared, TUFT_REACH, true),
      MOST_TUFTS,
      TUFT_REACH.mid[1],
      function* (eye, reach) {
        for (const [i, k] of tilesAround(eye.x, eye.z, reach)) yield tile(i, k);
      },
      work,
    );
    add(mesh, update);
  }
  if (trees.length > 0) {
    const [l, b] = atlasUv("fallen", 0, 0);
    const [r, t] = atlasUv("fallen", 1, 1);
    const [du, dv] = [(r - l) / FALLEN_GRID, (t - b) / FALLEN_GRID];
    // Two opposite corners curl up; the leaf's own size scales the curl.
    const card = fieldCard(
      [
        [-0.5, 0.16, 0.5],
        [0.5, 0.02, 0.5],
        [-0.5, 0.0, -0.5],
        [0.5, 0.2, -0.5],
      ],
      [
        [l, t],
        [l + du, t],
        [l, t - dv],
        [l + du, t - dv],
      ],
      [1, 0.9, 0.85, 1],
    );
    const cache = new Map<Plant<TreeKind>, Patch>();
    const [tilt, spin] = [new Quaternion(), new Quaternion()];
    const { mesh, update } = field(
      "fallen-leaves",
      card,
      plantMaterial(atlas, shared, LEAF_REACH, true),
      MOST_LEAVES,
      LEAF_REACH.mid[1],
      function* (eye, reach) {
        const close = trees
          .map((tree) => ({
            tree,
            d:
              Math.hypot(tree.x - eye.x, tree.y - eye.y, tree.z - eye.z) - SHED_REACH * tree.radius,
          }))
          .filter(({ d }) => d < reach)
          .sort((p, q) => p.d - q.d);
        for (const { tree } of close) {
          let patch = cache.get(tree);
          if (patch === undefined) {
            patch = patchOf(
              fallenLeaves(ground, tree),
              (u) => {
                tilt.setFromUnitVectors(Y, u.normal);
                return new Matrix4().compose(
                  new Vector3(u.x, u.y, u.z),
                  tilt.multiply(spin.setFromAxisAngle(Y, u.turn)),
                  new Vector3(u.size, u.size, u.size),
                );
              },
              (u) => {
                const cell = typeof u.cell === "number" ? u.cell : 0;
                return {
                  colour: new Color(u.light, u.light, u.light),
                  shift: [(cell % FALLEN_GRID) * du, -dv * Math.floor(cell / FALLEN_GRID)],
                };
              },
            );
            cache.set(tree, patch);
            work.patches++;
          }
          yield patch;
        }
      },
      work,
    );
    add(mesh, update);
  }
  performance.measure("vegetation", "vegetation-start");
  const eye = new Vector3();
  return {
    group,
    drawn,
    work,
    moves: wind && group.children.length > 0,
    update(camera, time, shown) {
      camera.updateMatrixWorld();
      eye.setFromMatrixPosition(camera.matrixWorld);
      shared.uTime.value = time;
      if (shown === undefined) shared.uShown.value.w = 0;
      else shared.uShown.value.set(...shown.toArray(), 1).applyMatrix4(camera.matrixWorldInverse);
      for (const update of updates) update(eye);
    },
  };
}
