import { BufferAttribute, BufferGeometry } from "three";
import { MeshBVH } from "three-mesh-bvh";
import fixture from "../../contracts/fixtures/synthetic/manifest.json";
import type { SimWorld } from "./capsule";
import type { Agent, Vec3 } from "./contracts";
import { atRest, type State } from "./sim";

/** The player of the committed synthetic world, which pipeline/webfixture.py seals from agent.json. */
export const AGENT: Agent = fixture.agent;

/** A quad as two triangles, a b c and a c d (winding does not matter to the capsule). */
export const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3): Vec3[] => [a, b, c, a, c, d];

/** A level quad at height y over [x0, x1] × [z0, z1]. */
export const level = (y: number, x0: number, x1: number, z0: number, z1: number): Vec3[] =>
  quad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]);

/** A vertical quad from (x0, z0) to (x1, z1), between heights y0 and y1: a wall of no thickness. */
export const wall = (
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  y0: number,
  y1: number,
): Vec3[] => quad([x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0]);

/** A closed box between corners `min` and `max`. */
export function box(min: Vec3, max: Vec3): Vec3[] {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  return [
    ...level(y0, x0, x1, z0, z1),
    ...level(y1, x0, x1, z0, z1),
    ...wall(x0, z0, x1, z0, y0, y1),
    ...wall(x0, z1, x1, z1, y0, y1),
    ...wall(x0, z0, x0, z1, y0, y1),
    ...wall(x1, z0, x1, z1, y0, y1),
  ];
}

/** A collision world made of these triangle corners (three per triangle), with the synthetic world's player. */
export function syntheticWorld(...shapes: Vec3[][]): SimWorld {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(shapes.flat(2)), 3));
  return { agent: AGENT, collider: new MeshBVH(geometry) };
}

/** A player standing with its feet at `feet`, looking north, level. */
export const standing = (feet: Vec3, grounded = true): State =>
  atRest([feet[0], feet[1] + AGENT.eye_height_m, feet[2]], 0, 0, grounded);

/** The feet of a player state. */
export const feetOf = (state: State): Vec3 => [
  state.position[0],
  state.position[1] - AGENT.eye_height_m,
  state.position[2],
];
