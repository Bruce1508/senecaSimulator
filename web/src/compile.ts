import {
  BackSide,
  BoxGeometry,
  type Camera,
  CubeTexture,
  DoubleSide,
  FrontSide,
  Group,
  type Material,
  Mesh,
  MeshDepthMaterial,
  type MeshStandardMaterial,
  type Object3D,
  type Scene,
  ShaderLib,
  ShaderMaterial,
  UniformsUtils,
  type WebGLRenderer,
  WebGLRenderTarget,
} from "three";

/**
 * Starts compiling what `object` takes to draw into `target` (three's programs differ by it); resolves once it is ready.
 * A browser that cannot say when that is makes its programs wait at their first draw.
 */
export async function compileFor(
  renderer: WebGLRenderer,
  target: WebGLRenderTarget | null,
  object: Object3D,
  camera: Camera,
  scene: Scene,
): Promise<void> {
  renderer.setRenderTarget(target);
  const ready = renderer.extensions.has("KHR_parallel_shader_compile")
    ? renderer.compileAsync(object, camera, scene)
    : renderer.compile(object, camera, scene);
  renderer.setRenderTarget(null);
  await ready;
}

const SHADOW_SIDE = { [FrontSide]: BackSide, [BackSide]: FrontSide, [DoubleSide]: DoubleSide };

/** The material three's shadow pass draws `mesh` with, set as it sets it. */
function depthOf(mesh: Mesh, material: Material): Material {
  const { map = null, alphaMap = null } = material as MeshStandardMaterial;
  return Object.assign(mesh.customDepthMaterial ?? new MeshDepthMaterial(), {
    side: material.shadowSide ?? SHADOW_SIDE[material.side],
    alphaTest: material.alphaToCoverage ? 0.5 : material.alphaTest,
    map,
    alphaMap,
  });
}

/**
 * Compiles every program that drawing `object` in `scene` takes, its shadows' included, side by side and without
 * holding up the page. Left alone, three compiles each at its first draw, one after another, and its own `compile`
 * leaves the shadow passes out.
 */
export async function compiled(
  renderer: WebGLRenderer,
  object: Object3D,
  camera: Camera,
  scene: Scene,
): Promise<void> {
  const seen = [compileFor(renderer, null, object, camera, scene)];
  if (object === scene && scene.background instanceof CubeTexture)
    seen.push(compileFor(renderer, null, backgroundBox(scene.background), camera, scene));
  const casters: Mesh[] = [];
  object.traverse((mesh) => {
    if (mesh instanceof Mesh && mesh.castShadow) casters.push(mesh);
  });
  const own = casters.map(({ material }) => material as Material | Material[]);
  for (const mesh of casters)
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map((m) => depthOf(mesh, m))
      : depthOf(mesh, mesh.material);
  // Listed, not added: adding would take them out of the scene.
  const listed = new Group();
  listed.children = casters;
  // The shadow pass draws without the scene, and three tells programs apart by its fog.
  const { fog } = scene;
  scene.fog = null;
  const map = new WebGLRenderTarget(1, 1);
  const shaded = compileFor(renderer, map, listed, camera, scene);
  scene.fog = fog;
  casters.forEach((mesh, i) => {
    mesh.material = own[i] ?? mesh.material;
  });
  await Promise.all([...seen, shaded]);
  map.dispose();
}

/**
 * A stand-in for the box three draws a scene's cube background with, which it makes at the first draw: compiled in its
 * place, it has the same program.
 */
function backgroundBox(sky: CubeTexture): Mesh {
  const shader = ShaderLib.backgroundCube;
  if (shader === undefined) throw new Error("three no longer has its cube background's shader");
  const { uniforms, vertexShader, fragmentShader } = shader;
  const material = new ShaderMaterial({
    name: "BackgroundCubeMaterial",
    uniforms: UniformsUtils.clone(uniforms),
    vertexShader,
    fragmentShader,
    side: BackSide,
    depthTest: false,
    depthWrite: false,
    fog: false,
  });
  const box = new BoxGeometry().deleteAttribute("normal").deleteAttribute("uv");
  return new Mesh(box, Object.assign(material, { envMap: sky }));
}
