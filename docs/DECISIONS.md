# Decisions

Each row has its evidence and the trigger that would reopen it.

| ID | Decision | Evidence | Revisit when |
|---|---|---|---|
| D-01 | TypeScript strict, Vite, three.js WebGL2 | three 0.188.0 (2026-12-21, MIT) is current; WebGL2 is universal on target browsers; the reference used the same stack successfully | WebGPU is needed for a feature WebGL2 can't do |
| D-02 | Runtime dependencies: `three`, `three-mesh-bvh` only | BVH: 45k triangles in 12 ms, 10k raycasts in 18 ms (navcheck run) | A need appears that neither covers |
| D-03 | World frame EPSG:2952, fixed origin (317000, 4850700, 160 m CGVD2013), X=E, Y=up, Z=−N | k = 0.9999 on campus; EPSG:3979 has k = 1.0234 and 14.1° convergence (VALIDATION §2) | Never for this campus |
| D-04 | Custom capsule controller, no physics engine | No dynamic bodies needed; BVH shapecast is sufficient | Rigid-body props or vehicles are required |
| D-05 | No runtime navmesh in milestone 1; Recast offline as a CI check | Nothing queries paths at runtime yet; saves a WASM download | Monster AI starts |
| D-06 | Navmesh dimensions derived from the player (`agent.json`): cs 0.2, ch 0.05, erosion 0.4 m ≥ radius 0.30, climb 0.35, height 1.75 | Reviewer config (r 0.6, cs 0.3) blocked the 3 m tagged passage. Variant B was identical to A: 810 polygons, 0 m in the corridor. Player-derived D uses the passage. | Player dimensions change |
| D-07 | A path is valid only if complete (endpoint ≤ 1 m), with 0 m in construction and 0 m in solids | Recast reported `success=true` for a path ending 125.43 m from the goal (variant C) | — |
| D-08 | The HWC site is a 2.5 m collision fence from OSM `landuse=construction` | Without it the path crosses 80.59 m of the site (variant A) | Hoarding surveyed or HWC opens |
| D-09 | Tagged passages carved by default; inferred ones only with a recorded decision | VALIDATION §5; the inferred passages don't affect the slice route (variant E = D) | Survey results |
| D-10 | Routing excludes `access`/`foot` = private or no, and segments crossing construction; reports a step-free length | Reference route unchanged: 223.07 m, 0 m in construction, step-free 223.07 m | New areas with private roads |
| D-11 | Python writes GLB; Node runs only `gltf-transform meshopt` and the Khronos glTF validator (`gltf-validator`, a check, pinned in `experiments/`) | Avoids a second bake runtime; meshopt decoding ships with three | Texture work needs KTX2 |
| D-12 | Heights from lidar per roof tier: roof = DSM median of the tier, base = DTM p10 under the footprint; footprints from OSM; 3D Massing never shipped | Massing roof bias +6.38 m, one height per building, lacks K (VALIDATION §3). The median is what G2 measures (WORLD_GENERATION_PLAN stage 4); p90 described one height per building. Slice, 2026-12-21: 30 of 35 tiers flat (93 % of 19,966 m² of roof), max roof − DSM p50 0.21 m; a 1.0 m tier step chained tiers across rooftop structures (66 % flat) | A new Massing edition with tiers |
| D-13 | No ECS, state library, streaming or codegen in milestone 1 | One player in a static world, a single 7.5 ha load | Full campus exceeds the load budget |
| D-14 | Experiment and preview Node deps pinned by `package-lock.json`; the preview inlines three from `experiments/node_modules` | Removed the machine-specific path; preview verified with three 0.188 (0 console errors) | — |
| D-15 | Terrain vertices sit on the DTM's own pixel centres (EPSG:3979 lattice), each converted to EPSG:2952 and then `frame.to_world`; heights are never resampled | A 1 m grid aligned to EPSG:2952 is 14.1° off the lidar lattice; resampling smeared sharp steps (the slice has 3–6 m walls): G4 max 1.48 m (RMSE 0.03 m). On the lattice: max 1.2e-5 m (2026-12-21) | Simplification or tiling needs EPSG:2952-aligned edges |
| D-16 | Manifest schema 1 is written at the end of `make navcheck`, only for a passing route: `world_version` is a content hash (not a date + git sha), `uri` names the plain GLBs, the schema lives in `contracts/` (neither `web/` nor `pipeline/`), and gameplay, trees and tiles wait for their milestones | A re-run on the same bake gives the same manifest (`test_manifest.py`); a date or git sha would change it with no change to the world, and the bake does not need Git. Both sides read the schema's fixture as a file, never each other's code | Stage 11 (pack) renames assets by content hash |
