import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  CircleGeometry,
  Color,
  Group,
  Matrix4,
  MeshStandardMaterial,
  RepeatWrapping,
  Shape,
  ShapeGeometry,
  Skeleton,
  SkinnedMesh,
  SphereGeometry,
  SRGBColorSpace,
  TubeGeometry,
  Vector3,
} from "three";
import { AVATAR_LAYER } from "../sun";
import type { Appearance } from "./appearance";
import {
  type Body,
  type BoneName,
  body,
  EYE_RADIUS,
  eyeCentre,
  proportions,
  REFERENCE_HEIGHT_M,
  SIDES,
  sign,
} from "./body";
import { drawFace, drawIris, drawPrint, drawStrands, hex, overlay } from "./paint";
import { boneIndex, type Piece, pieces, shapeOf } from "./pieces";
import { ZONES, type Zone } from "./wardrobe";
import type { BuildReply, BuildRequest } from "./worker";

/** Makes the avatar's meshes for a look: in a worker in the page, inline in tests and tools. */
export type Builder = (look: Appearance) => Promise<readonly Piece[]>;

export function inlineBuilder(): Builder {
  const cache = new Map<string, unknown>();
  return (look) => pieces(look, cache);
}

/**
 * A builder that meshes in a worker, one look at a time. Looks asked for meanwhile are not queued: only the latest is
 * made next, and those it overtook settle with it.
 */
export function workerBuilder(): Builder & { dispose(): void } {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  type Job = PromiseWithResolvers<readonly Piece[]> & { look: Appearance };
  let making: Job | undefined;
  let next: Job | undefined;
  let broken: Error | undefined;
  const start = () => {
    making = next;
    next = undefined;
    if (making !== undefined) worker.postMessage({ look: making.look } satisfies BuildRequest);
  };
  worker.onmessage = ({ data }: MessageEvent<BuildReply>) => {
    if ("error" in data) making?.reject(new Error(data.error));
    else making?.resolve(data.pieces);
    start();
  };
  worker.onerror = (event) => {
    broken = new Error(event.message || "its worker did not load");
    making?.reject(broken);
    next?.reject(broken);
    making = next = undefined;
  };
  const build = (look: Appearance): Promise<readonly Piece[]> => {
    if (broken !== undefined) return Promise.reject(broken);
    if (next === undefined) next = { ...Promise.withResolvers<readonly Piece[]>(), look };
    else next.look = look;
    const { promise } = next;
    if (making === undefined) start();
    return promise;
  };
  return Object.assign(build, { dispose: () => worker.terminate() });
}

export interface Rig {
  readonly root: Bone;
  readonly bones: ReadonlyMap<BoneName, Bone>;
  readonly skeleton: Skeleton;
  /** Each bone's rest position under its parent: the animator poses from these. */
  readonly rest: ReadonlyMap<BoneName, Vector3>;
}

/** The skeleton for `b`, every bone at rest. */
export function rig(b: Body): Rig {
  const bones = new Map<BoneName, Bone>();
  const rest = new Map<BoneName, Vector3>();
  for (const j of b.joints) {
    const bone = new Bone();
    bone.name = j.name;
    const parentAt = j.parent === undefined ? [0, 0, 0] : b.at(j.parent);
    bone.position.set(
      j.at[0] - (parentAt[0] ?? 0),
      j.at[1] - (parentAt[1] ?? 0),
      j.at[2] - (parentAt[2] ?? 0),
    );
    rest.set(j.name, bone.position.clone());
    if (j.parent !== undefined) bones.get(j.parent)?.add(bone);
    bones.set(j.name, bone);
  }
  const root = bones.get("root");
  if (root === undefined) throw new Error("the rig has no root");
  // The order matches `boneIndex`, which the worker's skin weights use.
  return { root, bones, skeleton: new Skeleton([...bones.values()]), rest };
}

/** The colour of each zone for `look`. */
function palette(look: Appearance): Record<Zone, Color> {
  const c = (hex: string) => new Color(hex);
  const top = c(hex("topColour", look.topColour));
  const pale = look.topColour === "cream" || look.topColour === "heather";
  const cream = c("#ebe3d0");
  const bottom = c(hex("bottomColour", look.bottomColour));
  const shoe = c(hex("shoeColour", look.shoeColour));
  const white = look.shoeColour === "white";
  const bag = c(hex("bagColour", look.bagColour));
  const hat = c(hex("hatColour", look.hatColour));
  return {
    skin: c(hex("skin", look.skin)),
    hair: c(hex("hairColour", look.hairColour)),
    top,
    topTrim:
      look.top === "varsity" ? (pale ? c("#2b2d31") : cream) : top.clone().multiplyScalar(0.84),
    topAccent: look.top === "varsity" ? (pale ? c("#3a3c40") : cream) : c("#efeae0"),
    print: top,
    bottom,
    bottomStitch: look.bottom === "jeans" ? c("#b98a45") : c("#ebe7dc"),
    bottomTrim: bottom.clone().multiplyScalar(look.bottom === "joggers" ? 0.78 : 0.86),
    bottomTurnup: bottom.clone().lerp(c("#dfe6ee"), 0.38),
    shoe,
    sole: look.shoes === "boots" ? c("#3a2a1f") : c(white ? "#f5f4f0" : "#ecebe6"),
    shoeAccent: c(white ? "#77818f" : "#f0efea"),
    sock: c("#f1f0eb"),
    bag,
    // Trim is darker than its canvas, or lighter where the canvas is already near black.
    bagTrim: look.bagColour === "black" ? c("#3d4046") : bag.clone().multiplyScalar(0.55),
    metal: c("#9b9ea4"),
    hat,
    hatTrim: hat.clone().multiplyScalar(look.hat === "cap" ? 1 : 0.88),
  };
}

const colour = new Color();

/** Vertex colours from zones and shades. */
function paint(piece: Piece, colours: Record<Zone, Color>): Uint16Array {
  const n = piece.zone.length;
  const out = new Uint16Array(n * 4);
  for (let v = 0; v < n; v++) {
    colour.copy(colours[ZONES[piece.zone[v] ?? 0] ?? "skin"]).multiplyScalar(piece.shade[v] ?? 1);
    out[4 * v] = Math.min(1, colour.r) * 65535;
    out[4 * v + 1] = Math.min(1, colour.g) * 65535;
    out[4 * v + 2] = Math.min(1, colour.b) * 65535;
    out[4 * v + 3] = 65535;
  }
  return out;
}

/** Normals as four signed bytes each (the fourth pads to a word): under half a degree off. */
function packNormals(normals: Float32Array): Int8Array {
  const n = normals.length / 3;
  const out = new Int8Array(n * 4);
  for (let v = 0; v < n; v++)
    for (let a = 0; a < 3; a++) out[4 * v + a] = Math.round((normals[3 * v + a] ?? 0) * 127);
  return out;
}

/** Weights as bytes that still sum to exactly 1: a sum that falls short would pull the vertex to the origin. */
export function packWeights(weights: Float32Array): Uint8Array {
  const out = new Uint8Array(weights.length);
  for (let v = 0; v < weights.length; v += 4) {
    let rest = 255;
    for (let i = 1; i < 4; i++) {
      const w = Math.round((weights[v + i] ?? 0) * 255);
      out[v + i] = w;
      rest -= w;
    }
    // Weights come heaviest first, so the first one hides the rounding.
    out[v] = rest;
  }
  return out;
}

function geometryOf(piece: Piece): BufferGeometry {
  const n = piece.zone.length;
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(piece.positions, 3));
  g.setAttribute("normal", new BufferAttribute(packNormals(piece.normals), 4, true));
  g.setAttribute("skinIndex", new BufferAttribute(Uint8Array.from(piece.skinIndex), 4));
  g.setAttribute("skinWeight", new BufferAttribute(packWeights(piece.skinWeight), 4, true));
  g.setAttribute("color", new BufferAttribute(new Uint16Array(n * 4), 4, true));
  g.setAttribute("uv", new BufferAttribute(piece.uv ?? new Float32Array(n * 2).fill(-1), 2));
  g.setIndex(new BufferAttribute(piece.index, 1));
  return g;
}

/** Two eyeballs, each looking along +Z, with the iris picture seen from the front. */
function eyeballs(b: Body): BufferGeometry {
  const index = boneIndex(b);
  return mergeGeometries(
    SIDES.map((s) => {
      const g = new SphereGeometry(EYE_RADIUS, 32, 24);
      const position = g.getAttribute("position");
      const uv = g.getAttribute("uv");
      for (let v = 0; v < uv.count; v++)
        uv.setXY(
          v,
          0.5 + (position.getX(v) / EYE_RADIUS) * 0.5,
          0.5 + (position.getY(v) / EYE_RADIUS) * 0.5,
        );
      g.translate(...eyeCentre(s));
      return rigidTo(g, index.get(`eye${s}`) ?? 0);
    }),
  );
}

/** One bone takes the whole of a rigid geometry. */
function rigidTo(geometry: BufferGeometry, bone: number): BufferGeometry {
  const n = geometry.getAttribute("position").count;
  const index = new Uint16Array(n * 4);
  const weight = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    index[4 * v] = bone;
    weight[4 * v] = 1;
  }
  geometry.setAttribute("skinIndex", new BufferAttribute(index, 4));
  geometry.setAttribute("skinWeight", new BufferAttribute(weight, 4));
  return geometry;
}

/** Joins geometries with the same attributes into one. */
function mergeGeometries(list: readonly BufferGeometry[]): BufferGeometry {
  const out = new BufferGeometry();
  const first = list[0];
  if (first === undefined) return out;
  for (const name of Object.keys(first.attributes)) {
    const a0 = first.getAttribute(name);
    const arrays = list.map((g) => g.getAttribute(name).array);
    const length = arrays.reduce((s, a) => s + a.length, 0);
    const Ctor = a0.array.constructor as new (n: number) => Float32Array | Uint16Array | Uint8Array;
    const joined = new Ctor(length);
    let o = 0;
    for (const a of arrays) {
      joined.set(a as ArrayLike<number>, o);
      o += a.length;
    }
    out.setAttribute(name, new BufferAttribute(joined, a0.itemSize, a0.normalized));
  }
  const indices: number[] = [];
  let base = 0;
  for (const g of list) {
    const idx = g.getIndex();
    const count = g.getAttribute("position").count;
    if (idx !== null) for (let i = 0; i < idx.count; i++) indices.push(idx.getX(i) + base);
    else for (let i = 0; i < count; i++) indices.push(i + base);
    base += count;
  }
  out.setIndex(indices);
  return out;
}

const LENS_Z = 0.0915;
const LENS_Y = 1.622;

/** Frames as tubes along their rims, bridge and arms, and lenses as flat panes; all in the head's frame. */
function glasses(style: "round" | "square"): { frame: BufferGeometry; lenses: BufferGeometry } {
  const tube = style === "round" ? 0.0016 : 0.0023;
  const half = style === "round" ? 0.0205 : 0.0245;
  const rim = (s: number): Vector3[] => {
    const cx = s * 0.0315;
    const points: Vector3[] = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const [x, y] =
        style === "round"
          ? [Math.cos(a) * half, Math.sin(a) * half]
          : superellipse(a, half, 0.0165, 5);
      // The rims wrap back a little towards the temples.
      points.push(new Vector3(cx + x, LENS_Y + y, LENS_Z - Math.max(0, x * s) * 0.12));
    }
    return points;
  };
  const parts: BufferGeometry[] = [];
  const lenses: BufferGeometry[] = [];
  for (const side of SIDES) {
    const s = sign(side);
    parts.push(new TubeGeometry(new CatmullRomCurve3(rim(s), true), 64, tube, 6, true));
    const outer = 0.0315 + half;
    const arm = new CatmullRomCurve3([
      new Vector3(s * outer, LENS_Y + 0.004, LENS_Z - half * 0.12),
      new Vector3(s * 0.074, LENS_Y + 0.013, 0.045),
      new Vector3(s * 0.081, LENS_Y + 0.022, -0.004),
      new Vector3(s * 0.078, LENS_Y + 0.002, -0.03),
    ]);
    parts.push(new TubeGeometry(arm, 24, tube * 0.85, 6, false));
    const pane =
      style === "round"
        ? new CircleGeometry(half - 0.0007, 32)
        : new ShapeGeometry(roundedRect(half - 0.0007, 0.0158, 0.006), 6);
    pane.translate(s * 0.0315, LENS_Y, LENS_Z - 0.0005);
    lenses.push(pane);
  }
  const bridge = new CatmullRomCurve3([
    new Vector3(0.0315 - half, LENS_Y + 0.004, LENS_Z),
    new Vector3(0, LENS_Y + 0.008, LENS_Z + 0.003),
    new Vector3(-0.0315 + half, LENS_Y + 0.004, LENS_Z),
  ]);
  parts.push(new TubeGeometry(bridge, 12, tube, 6, false));
  return { frame: mergeGeometries(parts.map(strip)), lenses: mergeGeometries(lenses.map(strip)) };
}

/** Keeps the attributes every merged part shares. */
function strip(g: BufferGeometry): BufferGeometry {
  for (const name of Object.keys(g.attributes))
    if (name !== "position" && name !== "normal") g.deleteAttribute(name);
  return g;
}

function superellipse(a: number, rx: number, ry: number, n: number): [number, number] {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [Math.sign(c) * Math.abs(c) ** (2 / n) * rx, Math.sign(s) * Math.abs(s) ** (2 / n) * ry];
}

function roundedRect(hx: number, hy: number, r: number): Shape {
  const s = new Shape();
  s.moveTo(-hx + r, -hy);
  s.lineTo(hx - r, -hy);
  s.quadraticCurveTo(hx, -hy, hx, -hy + r);
  s.lineTo(hx, hy - r);
  s.quadraticCurveTo(hx, hy, hx - r, hy);
  s.lineTo(-hx + r, hy);
  s.quadraticCurveTo(-hx, hy, -hx, hy - r);
  s.lineTo(-hx, -hy + r);
  s.quadraticCurveTo(-hx, -hy, -hx + r, -hy);
  return s;
}

export interface Avatar {
  /** Scaled to the agent's height; stands on y = 0 facing +Z. */
  readonly group: Group;
  readonly rig: Rig;
  readonly look: Appearance;
  /** What glasses are drawn with, on no head: for compiling before a visitor puts the first pair on. */
  spareGlasses(): Group;
  /** Shows `look`: colours at once, shapes once the builder has meshed them; a later call supersedes. */
  apply(look: Appearance): Promise<void>;
  dispose(): void;
}

type Slot = "skin" | "hair" | "cloth" | "shoes";
const SLOTS: readonly Slot[] = ["skin", "hair", "cloth", "shoes"];

const slotOf = (piece: Piece): Slot =>
  piece.layer === "skin" || piece.layer === "hair" || piece.layer === "shoes"
    ? piece.layer
    : "cloth";

const bodyKey = (look: Appearance) => `${look.frame}.${look.build}.${look.face}`;

/** The avatar for `first`, `height` metres tall (agent.json's height); resolves once its meshes are built. */
export async function createAvatar(
  first: Appearance,
  height: number,
  build: Builder,
): Promise<Avatar> {
  const group = new Group();
  group.name = "avatar";
  group.scale.setScalar(height / REFERENCE_HEIGHT_M);
  const standard = (name: string, roughness: number) =>
    new MeshStandardMaterial({ vertexColors: true, roughness, metalness: 0, name });
  const materials = {
    skin: standard("avatar-skin", 0.56),
    hair: standard("avatar-hair", 0.62),
    cloth: standard("avatar-cloth", 0.86),
    shoes: standard("avatar-shoes", 0.62),
    eyes: new MeshStandardMaterial({ roughness: 0.12, name: "avatar-eyes" }),
    frame: new MeshStandardMaterial({ color: 0x1b1b1d, roughness: 0.35, name: "avatar-frame" }),
    lens: new MeshStandardMaterial({
      color: 0xd6e6f2,
      roughness: 0.05,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      name: "avatar-lens",
    }),
  };
  const picture = (width: number, height: number) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 4;
    return { canvas, texture };
  };
  const print = picture(256, 256);
  const face = picture(512, 704);
  const iris = picture(128, 128);
  const strands = picture(256, 256);
  drawStrands(strands.canvas);
  strands.texture.wrapS = strands.texture.wrapT = RepeatWrapping;
  materials.cloth.map = print.texture;
  materials.skin.map = face.texture;
  materials.eyes.map = iris.texture;
  materials.hair.map = strands.texture;
  overlay(materials.cloth, true);
  overlay(materials.skin);

  let look = first;
  let current: Rig | undefined;
  let builtShape = "";
  let builtBody = "";
  let builtGlasses = "";
  let latest = 0;
  const bindMatrix = new Matrix4();
  const meshes = new Map<string, SkinnedMesh>();
  let shown: readonly Piece[] = [];

  const detach = (name: string) => {
    const old = meshes.get(name);
    if (old === undefined) return;
    group.remove(old);
    old.geometry.dispose();
    meshes.delete(name);
  };
  const attach = (
    name: string,
    geometry: BufferGeometry,
    material: MeshStandardMaterial,
    shadow = true,
  ) => {
    detach(name);
    const m = new SkinnedMesh(geometry, material);
    m.name = `avatar-${name}`;
    m.castShadow = shadow;
    m.receiveShadow = true;
    m.layers.set(AVATAR_LAYER);
    // The rest pose's bounds do not hold the animated pose; the avatar is small, so it is never culled.
    m.frustumCulled = false;
    group.add(m);
    if (current !== undefined) m.bind(current.skeleton, bindMatrix);
    meshes.set(name, m);
  };

  const recolour = () => {
    const colours = palette(look);
    for (const slot of SLOTS) {
      const m = meshes.get(slot);
      if (m === undefined) continue;
      const attr = m.geometry.getAttribute("color") as BufferAttribute;
      const array = attr.array as Uint16Array;
      let o = 0;
      for (const p of shown) {
        if (slotOf(p) !== slot) continue;
        const c = paint(p, colours);
        array.set(c, o);
        o += c.length;
      }
      attr.needsUpdate = true;
    }
    drawPrint(print.canvas, look);
    drawFace(face.canvas, look);
    drawIris(iris.canvas, look);
    for (const p of [print, face, iris]) p.texture.needsUpdate = true;
  };

  const accessories = (b: Body) => {
    if (!meshes.has("eyes")) attach("eyes", eyeballs(b), materials.eyes, false);
    if (builtGlasses === look.glasses) return;
    detach("frame");
    detach("lens");
    builtGlasses = look.glasses;
    if (look.glasses === "none") return;
    const head = boneIndex(b).get("head") ?? 0;
    const g = glasses(look.glasses);
    attach("frame", rigidTo(g.frame, head), materials.frame);
    attach("lens", rigidTo(g.lenses, head), materials.lens, false);
  };

  const apply = async (next: Appearance) => {
    const ticket = ++latest;
    if (shapeOf(next) === builtShape) {
      look = next;
      accessories(body(proportions(look)));
      recolour();
      return;
    }
    const list = await build(next);
    if (ticket !== latest) return;
    look = next;
    const b = body(proportions(look));
    if (bodyKey(look) !== builtBody) {
      if (current !== undefined) {
        group.remove(current.root);
        current.skeleton.dispose();
      }
      current = rig(b);
      group.add(current.root);
      group.updateMatrixWorld(true);
      current.skeleton.calculateInverses();
      bindMatrix.copy(group.matrixWorld);
      for (const m of meshes.values()) m.bind(current.skeleton, bindMatrix);
      builtBody = bodyKey(look);
    }
    for (const slot of SLOTS) {
      const parts = list.filter((p) => slotOf(p) === slot);
      if (parts.length === 0) detach(slot);
      else attach(slot, mergeGeometries(parts.map(geometryOf)), materials[slot]);
    }
    shown = list;
    builtShape = shapeOf(look);
    accessories(b);
    recolour();
  };

  await apply(first);
  return {
    group,
    get rig() {
      if (current === undefined) throw new Error("the avatar has no rig yet");
      return current;
    },
    get look() {
      return look;
    },
    spareGlasses() {
      const { frame, lenses } = glasses("round");
      const spare = new Group();
      spare.add(
        new SkinnedMesh(rigidTo(frame, 0), materials.frame),
        new SkinnedMesh(rigidTo(lenses, 0), materials.lens),
      );
      for (const m of spare.children) m.receiveShadow = true;
      return spare;
    },
    apply,
    dispose() {
      for (const m of meshes.values()) m.geometry.dispose();
      current?.skeleton.dispose();
      for (const m of Object.values(materials)) m.dispose();
      for (const p of [print, face, iris, strands]) p.texture.dispose();
    },
  };
}
