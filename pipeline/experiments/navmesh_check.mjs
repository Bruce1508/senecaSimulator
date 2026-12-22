// Build a solo Recast navmesh on the baked collision.glb with the scene's config (navcheck.py build), path start -> target, and time BVH ground queries.
// node navmesh_check.mjs <scene.json> <collision.glb> <out.json>; the result records the sha256 of the scene and the GLB it read (N-04).
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { init, NavMeshQuery } from '@recast-navigation/core';
import { generateSoloNavMesh } from '@recast-navigation/generators';

const [scenePath, glbPath, outPath] = process.argv.slice(2);
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');

// collision.glb (ASSET_CONTRACTS): one node, one indexed triangle mesh, positions only, float32 VEC3 and uint32 indices.
function readCollision(buf) {
  if (buf.toString('latin1', 0, 4) !== 'glTF' || buf.readUInt32LE(4) !== 2 || buf.readUInt32LE(8) !== buf.length) throw new Error(`${glbPath} is not a glTF 2.0 binary`);
  const jlen = buf.readUInt32LE(12);
  const doc = JSON.parse(buf.toString('utf8', 20, 20 + jlen));
  const bin = buf.subarray(28 + jlen);
  if (doc.nodes.length !== 1 || doc.meshes.length !== 1 || doc.meshes[0].primitives.length !== 1) throw new Error(`${glbPath} must hold one node with one primitive`);
  if (['matrix', 'translation', 'rotation', 'scale'].some(k => k in doc.nodes[0])) throw new Error(`${glbPath}: the collision node must have no transform (world frame)`);
  if (doc.nodes[0].mesh !== 0 || (doc.meshes[0].primitives[0].mode ?? 4) !== 4) throw new Error(`${glbPath}: the collision node must reference one triangle mesh`);
  const read = (i, Type, componentType, type) => {
    const a = doc.accessors[i], v = doc.bufferViews[a.bufferView];
    if (a.componentType !== componentType || a.type !== type || a.sparse || v.byteStride) throw new Error(`${glbPath}: accessor ${i} is not a tightly packed ${type}`);
    const n = a.count * (type === 'VEC3' ? 3 : 1), start = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    if (start + n * Type.BYTES_PER_ELEMENT > bin.byteOffset + bin.length) throw new Error(`${glbPath}: accessor ${i} runs past the binary chunk`);
    return new Type(bin.buffer.slice(start, start + n * Type.BYTES_PER_ELEMENT));
  };
  const prim = doc.meshes[0].primitives[0];
  const out = [read(prim.attributes.POSITION, Float32Array, 5126, 'VEC3'), read(prim.indices, Uint32Array, 5125, 'SCALAR')];
  if (out[1].length % 3) throw new Error(`${glbPath}: index count is not a multiple of 3`);
  return out;
}

const sceneBuf = fs.readFileSync(scenePath), glbBuf = fs.readFileSync(glbPath);
const s = JSON.parse(sceneBuf);
const [pos, idx] = readCollision(glbBuf);
await init();
let t = performance.now();
const res = generateSoloNavMesh(pos, idx, s.recast);
const r = { scene_sha256: sha(sceneBuf), collision_sha256: sha(glbBuf), navmesh_ms: performance.now() - t, triangles: idx.length / 3, success: false, path: [] };
if (res.success) {
  const q = new NavMeshQuery(res.navMesh);
  const v = ([x, y, z]) => ({ x, y, z });
  const he = { x: 2, y: 4, z: 2 };
  const a = q.findClosestPoint(v(s.start), { halfExtents: he }), b = q.findClosestPoint(v(s.target), { halfExtents: he });
  const p = q.computePath(a.point, b.point, { halfExtents: he, maxPathPolys: 2048, maxStraightPathPoints: 2048 });
  r.success = p.success;
  r.error = p.error ? p.error.name : undefined;
  r.path = p.path.map(q2 => [q2.x, q2.y, q2.z]);
  r.polygons = res.navMesh.getTile(0).header().polyCount();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  t = performance.now();
  const bvh = new MeshBVH(g);
  r.bvh_build_ms = performance.now() - t;
  g.computeBoundingBox();
  const bb = g.boundingBox, ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  let hits = 0;
  t = performance.now();
  for (let i = 0; i < 10000; i++) {
    ray.origin.set(bb.min.x + Math.random() * (bb.max.x - bb.min.x), bb.max.y + 1, bb.min.z + Math.random() * (bb.max.z - bb.min.z));
    if (bvh.raycastFirst(ray, THREE.DoubleSide)) hits++;
  }
  r.raycasts_10k_ms = performance.now() - t;
  r.raycast_hits = hits;
} else r.error = res.error;
console.log('recast', r.success, r.path.length, 'points', Math.round(r.navmesh_ms), 'ms', r.polygons ?? '', 'polygons', r.error ?? '');
fs.writeFileSync(outPath, JSON.stringify(r));
