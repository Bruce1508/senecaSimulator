# Open-source solutions per technical challenge

> **Phase 2.5 update (2026-12-21).** Release dates have now been checked against the npm registry, and a minimal experiment was run. Shortlist: three 0.188.0, three-mesh-bvh 0.10.1, recast-navigation-js 0.44.0, glTF-Transform 4.5.1 and meshoptimizer 1.3.0, all MIT. On the K slice: navmesh 1.16 s, 648 polygons; BVH 11 ms; 10k raycasts in 16 ms ([VALIDATION_REPORT §9](VALIDATION_REPORT.md)).

**Scope.** Existing tools that solve each challenge in [WORLD_GENERATION_PLAN.md](WORLD_GENERATION_PLAN.md), so the project reuses instead of reinventing.

**What was verified, and how.**
- Licence (SPDX), the archived flag, `pushed_at` and stars: read from `https://api.github.com/repos/<owner>/<repo>` on 2026-12-21 (V).
- "Last push" is the most recent push to any branch. It is not a release date; release dates were not checked (U).
- The runtime column comes from project documentation, not from running anything (I).
- Nothing was installed or run except three.js r167. That version is already in a local project, and the preview reused it (D10).
- `NOASSERTION` means GitHub could not classify the licence. The text shown was read from the LICENSE file where noted.

## 1. Comparison by challenge

### Geodata to 3D scene
| Project | Licence | Last push | Stars | Runtime | Fit |
|---|---|---|---|---|---|
| [OSM2World](https://github.com/tordanik/OSM2World) | MIT | 2026-12-14 | ~0.9k | Java CLI, offline; exports glTF | **Pick for the bootstrap.** OSM bbox to glTF with roofs and paths. Use its output as a draft, not the final art. |
| [Streets GL](https://github.com/StrandedKitty/streets-gl) | MIT | 2025-08-21 | ~1.1k | TS/WebGL, browser | Reference for rendering OSM in the browser. Built for planet-scale streaming, so not a dependency. |
| [BlenderGIS](https://github.com/domlysz/BlenderGIS) | GPL-3.0 | 2025-12-20 | ~9.9k | Blender add-on | Imports DEM, OSM and GeoTIFF for hand work. Manual, not reproducible. |
| [blosm](https://github.com/prochitecture/blosm) | GPL-3.0 | 2026-12-18 | ~15 | Blender add-on | Small community. Skip. |
| [OSMBuildings](https://github.com/OSMBuildings/OSMBuildings) | custom | 2021-04-29 | ~1.0k | JS | Inactive since 2021, 2.5-D only. Skip. |

### Raster and lidar processing
| Project | Licence | Last push | Runtime | Fit |
|---|---|---|---|---|
| [GDAL](https://github.com/OSGeo/gdal) (+ [rasterio](https://github.com/rasterio/rasterio)) | MIT-style (NOASSERTION); rasterio BSD-style | 2026-12-21 / 2026-12-14 | C++/Python, offline | **Pick.** COG window reads, reproject EPSG:3979 → EPSG:2952, CHM. This audit used rasterio through `uv` (D01). |
| [WhiteboxTools](https://github.com/jblindsay/whitebox-tools) | MIT | 2026-05-26 | Rust CLI | Optional: slope and hydrology |
| [PDAL](https://github.com/PDAL/PDAL) | BSD (from the LICENSE text) | 2026-12-21 | C++ CLI | Only if LAZ point clouds are obtained. HRDEM gives rasters only. |
| [geotiff.js](https://github.com/geotiffjs/geotiff.js) | MIT | 2026-12-15 | JS, browser | Not needed: bake at build time |

### Building and roof reconstruction
| Project | Licence | Last push | Fit |
|---|---|---|---|
| [roofer](https://github.com/3DBAG/roofer) (3DBAG) | GPL-3.0 | 2026-12-12 | LoD2.2 roofs from footprints and a **point cloud**. It does not take DSM rasters, so it is blocked until LAZ exists (U whether TRCA LAZ is public). |
| [3dfier](https://github.com/tudelft3d/3dfier) | GPL-3.0 | 2026-09-08 | LoD1 extrusion from footprints and rasters. Our own 40-line extrusion does the same. |
| [City4CFD](https://github.com/tudelft3d/City4CFD) | AGPL-3.0 | 2026-11-15 | Meshes for wind simulation, not games. Skip. |

At this scale, 12 buildings, the recommendation is to derive roof tiers from nDSM yourself (plan §3, step 4) and hand-model the hero buildings. No reconstruction tool is needed.

### Tree detection
| Project | Licence | Last push | Fit |
|---|---|---|---|
| [lidR](https://github.com/r-lidar/lidR) / [lasR](https://github.com/r-lidar/lasR) | GPL-3.0 | 2026-11-18 / 2026-12-20 | Reference algorithms (variable-window local maxima, Dalponte 2016, Silva 2016). Requires R. |
| [pycrown](https://github.com/manaakiwhenua/pycrown) | GPL-3.0, **archived** | 2020-07-21 | Do not depend on it |

The recommendation is local maxima with a window that grows with height, plus a marker watershed from scipy/scikit-image (BSD), in the bake script. That is about 40 lines. Calibrate the window against the 189 Toronto tree points and a site walk. The current fixed 5 m window gives 1,905 peaks, an over-count (D09).

### Procedural and manual building modelling
| Project | Licence | Last push | Fit |
|---|---|---|---|
| [Building Tools](https://github.com/ranjian0/building_tools) | MIT | 2026-09-24 | Blender add-on for floors, windows and doors on a footprint. Good for hero façades. |
| Blender (core) | GPL (the tool only; your models are yours) | – | Main tool for façades and interiors from your own photos |
| Buildify | U | U | Not verified. Treat it as unavailable. |

### glTF asset pipeline
| Project | Licence | Last push | Fit |
|---|---|---|---|
| [glTF-Transform](https://github.com/donmccurdy/glTF-Transform) | MIT | 2026-12-18 | **Pick.** One Node script to dedup, prune, quantise, apply meshopt and write KTX2. |
| [meshoptimizer / gltfpack](https://github.com/zeux/meshoptimizer) | MIT | 2026-12-13 | Simplification and compression. The decoder ships with three.js. |
| [KTX-Software](https://github.com/KhronosGroup/KTX-Software) | Apache-2.0, with per-file exceptions | 2026-12-18 | `toktx` for Basis/KTX2 textures |

### Engine
| Project | Licence | Last push | Fit |
|---|---|---|---|
| [three.js](https://github.com/mrdoob/three.js) | MIT | 2026-12-21 | Largest ecosystem: BVH, navmesh, splats, tiles. The reference uses it, and so does the preview. |
| [Babylon.js](https://github.com/BabylonJS/Babylon.js) | Apache-2.0 | 2026-12-21 | Batteries included (physics, navmesh, inspector). A strong alternative. |
| [PlayCanvas engine](https://github.com/playcanvas/engine) | MIT | 2026-12-21 | Lean; the editor is cloud-hosted |
| [Godot](https://github.com/godotengine/godot) | MIT | 2026-12-21 | A full game engine, but the web export is a large WASM download |

The engine choice stays open until the spike (SENECA_ADAPTATION §8). The criteria are measured frame time and download size on the real campus data, not features.

### Terrain and streaming
| Project | Licence | Last push | Fit |
|---|---|---|---|
| [3DTilesRendererJS](https://github.com/NASA-AMMOS/3DTilesRendererJS) | Apache-2.0 | 2026-12-15 | Not needed |
| [geo-three](https://github.com/tentone/geo-three) | MIT | 2026-04-05 | Not needed |
| [py3dtiles](https://github.com/Oslandia/py3dtiles) | archived | 2025-07-15 | Skip |

The campus plus an 80 m margin is about 0.92 × 0.90 km. At 1 m that is about 0.83 M height samples: one mesh with 2 to 3 LODs, and no tiling library.

### Physics and character controller
| Project | Licence | Last push | Fit |
|---|---|---|---|
| [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | MIT | 2026-12-16 | **Pick for exploration.** Capsule against the static campus mesh; it ships a character example. |
| [Rapier](https://github.com/dimforge/rapier) | Apache-2.0 | – | The old repo `dimforge/rapier.js` is **archived (2026-07-12)**. Its description says the bindings **moved to `dimforge/rapier/typescript`** (V). So it is not abandoned. Use it if survival needs dynamic bodies. |
| [JoltPhysics.js](https://github.com/jrouwe/JoltPhysics.js) | MIT | 2026-11-21 | WASM with a built-in character controller. A fallback. |
| [ecctrl](https://github.com/pmndrs/ecctrl) | MIT | 2026-09-06 | Only with React Three Fiber |
| [cannon-es](https://github.com/pmndrs/cannon-es) | MIT | 2024-01-06 | Stale, slow on triangle meshes. Skip. |

### Navmesh and NPC movement
| Project | Licence | Last push | Fit |
|---|---|---|---|
| [recast-navigation-js](https://github.com/isaac-mason/recast-navigation-js) | MIT | 2026-10-30 | **Pick.** Bake the navmesh offline in Node and run crowds in the browser. |
| [three-pathfinding](https://github.com/donmccurdy/three-pathfinding) | MIT | 2026-10-06 | Simpler; no crowd avoidance |

### Capture (photogrammetry and splats)
| Project | Licence | Last push | Fit |
|---|---|---|---|
| [COLMAP](https://github.com/colmap/colmap) | believed BSD-3 (U) | 2026-12-21 | Structure-from-motion for façade reference and camera poses. Dense reconstruction needs CUDA. |
| [Meshroom](https://github.com/alicevision/Meshroom) | believed MPL-2.0 (U) | 2026-12-21 | Needs CUDA, so it is a problem on a Mac |
| [OpenMVS](https://github.com/cdcseacave/openMVS) | AGPL-3.0 | 2026-12-12 | Offline use only |
| [Spark](https://github.com/sparkjsdev/spark) | MIT | 2026-12-18 | Gaussian splats inside three.js. Optional for one hero space. |

Photogrammetry produces heavy, noisy meshes that cannot be used for collision. Use photos as reference for modelled geometry instead (FEASIBILITY_MATRIX row F7).

### Multiplayer (deferred)
| Project | Licence | Last push | Fit |
|---|---|---|---|
| [Colyseus](https://github.com/colyseus/colyseus) | MIT | 2026-12-12 | Rooms and state sync. Revisit after the prototype. |
| [geckos.io](https://github.com/geckosio/geckos.io) | BSD-3-Clause | 2026-03-27 | UDP-like transport over WebRTC |

## 2. Licence policy for the build

| Rule | Reason |
|---|---|
| Ship only MIT, BSD or Apache-2.0 code in the game bundle. | Keeps the code licence free |
| GPL and AGPL tools (BlenderGIS, roofer, lidR, OpenMVS, Blender) may run **offline** in the bake. Their outputs are data. | Copyleft binds the tool, not your output (I: standard reading, not legal advice) |
| Never link AGPL code into a hosted service. | Network clause |
| OSM-derived packs stay **ODbL** in separate files, with "© OpenStreetMap contributors" shown. | ODbL share-alike (Phase 1 R-08) |
| Lidar-derived packs carry the OGL-Canada attribution, and Toronto outlines OGL-Toronto. | Licence terms |
| Toronto ArcGIS layers without an open-data package (Tree, Sidewalk, Parking Lot) are used for validation only and never shipped. | Licence U (SENECA_DATA_AUDIT §1) |

## 3. Gaps no project covers

- Tier extraction from nDSM inside a footprint: write it yourself (plan §3, step 4).
- Construction-site placeholder and seasonal dome handling: write it yourself (plan §3, step 6).
- Interiors: no open dataset or tool, so build them from your own survey in Blender.
- A campus-specific bake orchestrator: one small script (plan §4).
