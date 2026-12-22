// Build a solo Recast navmesh per scene from navscene.py, path start -> target, and time BVH ground queries on the D_slice scene.
// node navmesh_check.mjs <scene_dir> <out.json>; each path records the sha256 of the scene it was computed on (N-04).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { init, NavMeshQuery } from '@recast-navigation/core';
import { generateSoloNavMesh } from '@recast-navigation/generators';

const [dir, outPath] = process.argv.slice(2);
await init();
const out = {};
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
  const buf = fs.readFileSync(path.join(dir, f));
  const s = JSON.parse(buf);
  const pos = new Float32Array(s.positions), idx = new Uint32Array(s.indices);
  let t = performance.now();
  const res = generateSoloNavMesh(pos, idx, s.recast);
  const r = { scene_sha256: crypto.createHash('sha256').update(buf).digest('hex'), navmesh_ms: performance.now() - t, triangles: idx.length / 3, success: false, path: [] };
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
    if (s.variant === 'D_slice') {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      t = performance.now();
      const bvh = new MeshBVH(g);
      r.bvh_build_ms = performance.now() - t;
      const [bx0, by0, bx1, by1] = s.terrain_bounds;
      const bb = { min: { x: bx0, z: -by1 }, max: { x: bx1, y: 500, z: -by0 } }, ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
      let hits = 0;
      t = performance.now();
      for (let i = 0; i < 10000; i++) {
        ray.origin.set(bb.min.x + Math.random() * (bb.max.x - bb.min.x), bb.max.y + 1, bb.min.z + Math.random() * (bb.max.z - bb.min.z));
        if (bvh.raycastFirst(ray, THREE.DoubleSide)) hits++;
      }
      r.raycasts_10k_ms = performance.now() - t;
      r.raycast_hits = hits;
    }
  } else r.error = res.error;
  out[s.variant] = r;
  console.log(s.variant, r.success, r.path.length, Math.round(r.navmesh_ms), 'ms', r.error ?? '');
}
fs.writeFileSync(outPath, JSON.stringify(out));
