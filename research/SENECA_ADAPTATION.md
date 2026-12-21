# Seneca Newnham adaptation

> **Phase 2.5 update (2026-12-21).** Massing is a cross-check only. Heights are lidar-sourced, because Massing assigns one height per building on campus and lacks K ([VALIDATION_REPORT §3, §7](VALIDATION_REPORT.md)).

This document covers what carries over from the reference (REFERENCE_ANALYSIS.md §17), what has to be replaced and from which open data, how to build it independently, and where the result can beat the reference. It picks no stack: §8 gives decision criteria and a spike plan. Evidence IDs: `E##` and `S##` in [EVIDENCE.md](EVIDENCE.md). Risks: `B-##` and `R-##` in [BLOCKERS.md](BLOCKERS.md).

## 1. Scale contrast

| | Reference | Seneca Newnham |
|---|---|---|
| Core area | 4.0 × 3.52 km = 14.1 km², terrain at 2 m [E14] | Campus polygon (OSM way 703666033) is 0.29 km² [S01, S02] |
| Buildings | 2,915 OSM footprints and 120 hand-built landmarks [E13, E20] | 12 building ways (40,628 m²) and 8 `building:part` ways; no heights [S02] |
| Paths | 4,782 ways, 350.7 km [E13] | 133 footways, 96 service (73 parking aisles), 20 steps, 9 unclassified, 4 pedestrian [S02] |
| Trees | 49,275, from LiDAR [E17] | 0 OSM tree nodes and 4 `natural=wood` areas, so trees must come from LiDAR [S02] |
| Interiors | 57 rooms [E20] | None mapped: 0 `indoor` or `level` tags [S02] |

What follows from this (I):
1. **Streaming pressure is about 50× lower.**
   - The whole campus exterior fits in one resident set.
   - Keep the reference's coarse-to-fine boot, preload and GPU byte budgets (REFERENCE §4, §10).
   - Skip per-landmark distance streaming in v1. Spend the budget on detail density instead: interiors and props.
2. **Every campus building can be hand-authored content-as-code.** A generic procedural building system is needed only for off-campus context: the residential blocks, the Finch Ave E frontage and the DVP/404 corridor.
3. **The horizon depends on what is beyond the campus.** Plan a near ring of about ±1 km and an outer ring of about ±5 km (the reference uses ±2 km and ±6 km).
4. **Interiors are the dominant content cost**, and survival gameplay makes them required.

## 2. Data sources (licences checked at the source unless marked)

| Layer | Source | Licence | Notes | Ev. |
|---|---|---|---|---|
| Boundary, footprints, paths, parking, lamps (34), entrances (15), crossings (31) | OpenStreetMap | ODbL 1.0 | Building edits from 2019-01-11 to 2025-09-16. One `construction` area exists inside the polygon. | S01, S02 |
| Footprints at roof level | Toronto Topographic Mapping, Building Outlines | OGL-Toronto | Updated quarterly. Complex buildings are drawn as overlapping polygons, one per roof elevation. | S03 |
| Building massing and heights | Toronto 3D Massing 2026 | OGL-Toronto | Updated annually. The shapefile is 166 MB and **not downloaded yet**. Disclaimer: for information and illustration only. | S03 |
| Bare-earth terrain, 1 m | NRCan HRDEM lidar `TRCA-GTA_2023` DTM | OGL-Canada | COG: BigTIFF, 512² tiles, float32, LZW. Range requests return 206, so the campus window can be read without the 26 GB file. | S04 |
| Surface model, 1 m (roofs, canopy) | `TRCA-GTA_2023` DSM | OGL-Canada | Same layout, 28 GB. | S04 |
| Older epochs | `NRCAN-York_2019`, `NRCAN-GTA2015` | OGL-Canada | For change checks. 2015 predates CITE, which opened in 2019. | S04, S06 |
| Horizon terrain | `hrdem-mosaic-2m`, `mrdem-30` | OGL-Canada | Prefixes seen in the bucket; tiles not inspected. | S04 |
| Streets | Toronto Centreline (TCL) | OGL-Toronto | Updated daily. | S03 |
| Transit | TTC GTFS | OGL-Toronto | Inside the polygon OSM has 1 `bus_stop` and 11 `stop` nodes. | S02, S03 |
| Lidar DTM, 0.5 m (cross-check) | Ontario GeoHub | OGL-Ontario (I, from a search summary) | Not opened. | S05 |
| **Do not use** | Toronto Street Tree Data | Not specified | — | S03 |
| **Not public** | Interior plans; Seneca logos | Permission needed | — | S06 |
| Character animation | Quaternius "Universal Animation Library 1 and 2" | CC0 1.0 (as credited inside the reference) | Get it from Quaternius' own distribution and re-check the licence there. Never take it from the reference. | E32 |

## 3. Reference component → Seneca replacement

| Reference (campus-specific) | Seneca replacement |
|---|---|
| `world.json` (OSM, Oxford OH) | OSM bbox −79.3600, 43.7905, −79.3395, 43.8030, plus a context ring. Toronto outlines fused with it. |
| `dtm.bin` / `dtm_outer.bin` (USGS 3DEP) | HRDEM TRCA-GTA_2023 DTM window for the near ring; mosaic-2m or MRDEM-30 for the outer ring. |
| `buildings_lidar.json` / `roofs.bin` | nDSM (DSM − DTM) sampled per footprint, with roof planes fitted to it. Cross-checked against 3D Massing and OSM `building:levels` (CITE: 5). |
| `trees.bin` | Canopy height model, with dilated building footprints masked out, then local-maxima tree detection. |
| 120 landmark modules | About 12–15 Seneca building modules, written from your own photos and site measurements. |
| `anchors.json` / `placed.json` | Your own surveyed points. Seed them from OSM's 15 `entrance` nodes. |
| `bus/o1.json` | Shapes and stops from TTC GTFS. |
| Posters and branding | Your own renders. No Seneca marks without permission (R-07). |

## 4. Independent bake pipeline (design)

Each stage is deterministic, keyed by an input hash, and has a test. That is the reference's pattern (REFERENCE §3), rebuilt from public specifications only.

1. **Frame.**
   - Use a conformal projection (UTM 17N or MTM zone 10, the Toronto standard) with a local origin at 43.7966934, −79.3498449.
   - Do not use fixed degree scale factors: the reference's frame is shrunk 0.14–0.41 % (REFERENCE §3, I).
   - Keep the reference's useful conventions: integer decimetres in vector packs, and one stated axis convention.
2. **Fetch with provenance.**
   - OSM: API bbox, or a Geofabrik extract. Overpass returned 502s; see R-10.
   - Toronto: CKAN downloads.
   - HRDEM: windowed COG reads.
   - Record URL, time, licence and sha256 for every input in a provenance manifest. That manifest also produces the attribution screen.
3. **Terrain.**
   - Near window: about 2.5 × 2.5 km at 1 m, which is 6.25 M samples.
   - Outer ring: 20–30 m.
   - Quantise heights relative to a base. The reference uses int16 at 2 cm with a plane predictor, zigzag and gzip (E14). This is simple and decodes in a worker; compare its size against Brotli and a 16-bit lossless image in the spike.
4. **Buildings.**
   - Fuse OSM and Toronto footprints by IoU.
   - Heights from nDSM percentiles: eave about p50 near the edges, top about p95.
   - Roof class from RANSAC plane fits.
   - Output a record like the reference's field set (`pad`, `h_eave`, `h_top`, `roof`, `pitch`, `ridge_dir`, `conf`; E15) and a fallback flag.
5. **Vegetation.**
   - CHM from the masked nDSM, then local maxima with a window that grows with height.
   - Output x, z, height, crown radius and a species hint.
   - Sort in Morton order for chunked instancing (E17).
6. **Ground and paths.**
   - OSM areas (13 parking, 19 flowerbeds, 1 pitch, 4 wood) become ground-paint layers.
   - Footways, steps and service roads become ribbons, with width by class.
   - Public streets outside the campus come from TCL.
7. **Buildings as code.**
   - Each building module has a spec (footprint id, frame, height source, materials, openings, floors) and a build function.
   - Bake to glTF 2.0 with KHR_mesh_quantization and EXT_meshopt_compression, in 3 LODs.
   - Textures as KTX2.
   - Standard formats replace the reference's private LMP1, MROF and MSP1 (E16, E20, E32) and open up the Blender and gltf-transform tooling. That compactness will be similar is I and should be measured in the spike.
8. **Navigation data.**
   - From the final geometry, bake 2.5-D wall segments and cylinders for the player, as the reference does (E25).
   - Also bake a Recast navmesh per floor for AI.
9. **Pack.**
   - Content-hashed file names and immutable caching.
   - Preload hints for the boot set (E35).
   - Inline the boot manifest; a full index for everything else.

Checks the pipeline should enforce:
- terrain round-trips exactly through the encoder;
- terrain extrema are reported, as in the reference's `dtm.json`;
- footprints do not overlap after fusion;
- building heights are within tolerance of 3D Massing;
- triangle and byte budgets per pack;
- provenance is complete for every output.

## 5. Where it can be better than the reference

Each row starts from a gap observed in the reference.

| Observed in the reference | Opportunity | Size |
|---|---|---|
| No service worker, CacheStorage or IndexedDB (E09, E11) | Cache packs in a service worker and keep saves in OPFS: instant warm start, offline single-player | S |
| No WebGPU path: `navigator.gpu` is absent (E11) | three.js `WebGPURenderer` with automatic WebGL2 fallback (S07), or another WebGPU-capable engine: compute culling and GPU snow and rain particles | M, needs the spike |
| Private binary formats (E16, E20, E32) | glTF, meshopt and KTX2 (§4.7) | S–M |
| No gamepad API (E11) | Gamepad support, rebinding, accessibility settings | S |
| No rigid-body engine; 2.5-D collision (E11, E25) | Keep 2.5-D for the character. Add WASM physics only if survival needs projectiles or physics props. | M |
| NPC navigation method not determined (U) | Navmesh agents with ticks staged by distance. This mirrors the reference's network bands (E28). | M |
| Client reports its own position (E28); server authority unknown (B-01) | Server-authoritative inventory and combat; client-predicted movement with reconciliation | L |
| Real-time sun, but a fixed poster date (E01) | Toronto seasons: snow cover, rain, real day length at 43.8°N | M |
| Approximate degree frame (REFERENCE §3, I) | Projected frame (§4.1) that aligns exactly with the Toronto and NRCan grids | S |

## 6. Survival hooks (design space, not commitments)

- **Time:** real solar position for 43.80°N, so December days are short. Synced to the clock, as in the reference (REFERENCE §9).
- **Environment:** snow cover, cold while outdoors, shelter inside buildings. This makes interiors and doors core systems; the reference already has door and window parts (`liveDoor`, `openSash`; E19).
- **Resources:** nodes placed at plausible spots. Use generic names, not real business names (R-07).
- **AI:** navmesh agents, spawns by time of day, AI level of detail by distance.
- **Persistence:** OPFS for single-player saves; a server only once multiplayer exists.
- **Movement baseline:** the reference's controller values (120 Hz substeps, step-up 0.5 m, coyote 0.12 s, jump buffer 0.12 s; REFERENCE §11) are documented tuning to start from. Swing and zip lines are a style choice, not a requirement.
- **Framing:** must be decided first; see R-13.

## 7. Feasibility (solo, part-time, with coding agents)

Sizes are I: S ≤ 1 week, M 1–3 weeks, L more than 3 weeks.

| Item | Size | Main risk | Needs |
|---|---|---|---|
| HRDEM window to terrain mesh | S | CRS and vertical datum handling (R-04) | Geo toolchain (HANDOFF step 2) |
| Footprint fusion and nDSM heights for 12 buildings | M | Outline mismatch; changes after 2023 (R-03) | Terrain, DSM |
| Ground paint, paths, streets | M | — | OSM, TCL |
| CHM trees and instancing | M | Leaf season (R-05) | DSM |
| One hero building, exterior, 3 LODs | M each, L for all 12 | Photo access | Site visit |
| Character controller, 2.5-D collision, camera | M | Feel tuning | — |
| Interiors | L per building | Permission and scope (R-06, R-13) | Survey |
| Sun, sky, weather | M | — | Renderer choice |
| Navmesh AI | M | — | Geometry |
| Survival loop (needs, inventory, saves) | L | Design | AI, interiors |
| Authoritative multiplayer | L | Hosting and moderation | Everything above |

Smallest useful vertical slice:
1. terrain;
2. 12 extruded buildings with measured heights;
3. paths and trees;
4. the controller and a real-time sun;
5. then one hero building with one interior floor.

## 8. Stack decision: criteria and spike (no commitment)

**Criteria, in priority order:**
1. **Delivery:** a zero-install link or a desktop build.
2. **Weakest target device:** the GPU, RAM and browser of typical student laptops and phones.
3. **WebGL2 fallback:** WebGPU support varies, so a fallback is required on the web.
4. **Authoring path:** Blender to glTF, plus content-as-code.
5. **AI and physics libraries** available in the runtime.
6. **Multiplayer path** and its hosting cost.
7. **Solo maintainability and agent-friendliness:** one typed codebase versus an editor-centric workflow.
8. **Licence and cost.**

**Spike.** Build the same scene in each candidate. Candidates come from the criteria; three.js `WebGLRenderer` and `WebGPURenderer` are the minimum pair.

The scene:
- 2.5 × 2.5 km of 1 m terrain from the real HRDEM window;
- 12 extruded buildings;
- 5,000 instanced trees;
- 2 km of path ribbons;
- one shadow-casting sun.

Measure on the 2 weakest target devices:

| Measurement | Exit criterion |
|---|---|
| Frame time, p50 and p95 at 1080p | p95 ≤ 16.7 ms on an integrated-GPU laptop |
| Time to first frame | Report it |
| Cold transfer | ≤ 10 MB |
| JS heap | ≤ 300 MB; the reference sat at 295 MB on its title screen (E09) |
| Build size | Report it |

Pick the stack only after this spike.
