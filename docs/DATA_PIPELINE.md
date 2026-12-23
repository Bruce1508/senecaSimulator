# Data pipeline

Python 3.13 + uv (Shapely 2.2, Rasterio, NumPy, PyProj), run offline. It lives in `pipeline/` (moved there from `research/validation/` in M1; research keeps its results JSON as evidence). `pipeline/Makefile` drives it. Network access happens only in `fetch`, which also places the NRCan geoid grids PROJ needs for CGVD28 heights; `process` runs with PROJ networking off.

## Stages

Each stage is a pure function from files to files. It fails the build on its check.

| # | Stage | In → out | Check (fails the bake) |
|---|---|---|---|
| 0 | fetch | `sources.json` → `data/raw/<id>/` + `data/raw/provenance.json` | sha256 matches the pin; live drift is reported, and `--strict` fails |
| 1 | frame | raw → frame fixtures | Round-trip EPSG:4326 ↔ 2952 ↔ world ≤ 1 mm; origin constants match `ARCHITECTURE §2` |
| 2 | terrain | HRDEM DTM (1 m) → `terrain.glb` (render: a vertex at every DTM pixel centre in the slice, placed through EPSG:2952; D-15) | G4: RMSE vs DTM ≤ 0.3 m, max ≤ 1.0 m outside footprints, read back from the GLB; Khronos glTF validator 0 errors |
| 3 | footprints | OSM → polygons with holes and relations (`osmgeom`), clipped to the slice | G8: inner rings in = out; no self-intersections (on the outline read back from `buildings.glb`) |
| 4 | heights | lidar DSM per roof tier → prisms → `buildings.glb` (`buildings.py`: DSM pixels join a tier across steps ≤ 0.5 m, tiers < 25 px join the nearest one; roof = tier DSM median, base = DTM p10, walls reach 0.5 m below the lowest ground around the footprint) | G1: footprint shift vs flat lidar roofs ≤ 1.5 m, at a best IoU ≥ 0.5; G2: roof vs DSM p50 ≤ 1.0 m per flat tier (DSM p90 − p10 ≤ 1.5 m); G3: base vs DTM p10 ≤ 0.5 m (by construction, so it only catches drift) and walls reach the base; all read back from the GLB; glTF validator 0 errors |
| 5 | conflicts | paths × buildings × entrances × sites (`conflicts.py`) | 0 unclassified; every untagged pass-through has a decision in `passages.json` |
| 6 | passages and fence | tagged public passages (`navscene.carves`, so `osmgeom.is_public_pedestrian` decides access) → corridors (`navscene.corridors`) cut from every tier in `buildings.py`, with a roof slab from `passage.clearance_m` above the highest ground under the corridor; construction boundary inside the slice → a 0.2 m fence wall, `fence_height_m` above the terrain and 0.5 m below it (`collision.py`), also written as the render asset `hoarding.glb` (estimated: the OSM site boundary, not a surveyed hoarding line) | Read back from `collision.glb` by casting segments: across each carved passage, 2 × erosion + 0.2 m (1.0 m) is clear at 0.40, 1.0 and 1.75 m, and nothing lies within player height + 0.5 m (2.25 m) of the floor; segments across the fence at 0.05 m, h/2 and h − 0.1 m are all blocked; `hoarding.glb` read back has exactly the fence triangles of `collision.glb`; glTF validator 0 errors |
| 7 | collision | terrain + prisms + slabs + fence → `collision.glb` (`collision.py`: one node, positions and indices, no material; terrain, buildings and collision extras record the sha256 of the OSM, `crossval.json`, HRDEM window and `agent.json` they were baked from (`terrain.bake_inputs`), and collision refuses a terrain or buildings GLB from other inputs; the fence wall is densified to 0.5 m so its top follows the terrain) | No gap > 0.05 m at the wall/terrain seam: a segment 0.05 m above the terrain across every building wall is blocked; fence segments are cast at the fence alone and seam segments at buildings and fence, so a slope cannot hide a gap; glTF validator 0 errors |
| 7c | ground | `ground.json` (plan layout around CITE and north to the spawn, D-22, D-23) + `terrain.glb` → `ground.glb` (`ground.py`: paving, roads, lawn, beds, markings and joints, curbs, seat walls, steps; quantized) and `shrubs.bin`. Stage 7 reads the same layout for the solid curbs, walls, seating and stair ramps, and checks that every wall blocks, every curb and seating tier is solid at its height, no tread lies above the walked ramp and every flight can be walked without a ledge | Read back: every surface vertex within 5 mm of the terrain + 0.03 m; the surfaces tile the area once (± 0.2 %, no face turned down); outlines copied from OSM still match it (IoU ≥ 0.95); the built stair risers 0.05–0.20 m and seating tiers 0.25–0.50 m, equal within a flight from a stair's foot up, no tread or landing under the ground; no shrub over paving or within the player's radius of a mapped walkway; ≤ 16 nodes, 200,000 triangles, 5 MB; glTF validator 0 errors |
| 8 | navcheck | `collision.glb` → Recast (`navscene.recast_config` from `agent.json`) → spawn → goal along `ground.json`'s walk (the paving that carries OSM's route), and the shortest path (`navcheck.py`), both scored by `navscene.check_path` against the baked walls (`collision.walls`) and the construction sites | Both paths complete; endpoint ≤ 1 m; 0 m in construction; 0 m in solids; the walk 0 m off the paving; every leg ends at its via point; `navcheck.json` records the sha256 of the OSM, `crossval.json`, HRDEM window, `agent.json` and `collision.glb`; `check` rehashes them all and refuses a changed input or a GLB baked from other inputs |
| 9 | vegetation | lidar canopy peaks → `trees.bin` (x, y, z, height, crown radius), estimated (`trees.py`: the audit detector of `analyze.py` without its validation-only Toronto outlines; instead a peak within 3 m and 1.5 m in height of a flat lidar roof of ≥ 40 px is a roof edge, a peak that is not the highest lidar pixel around it, roofs included, is a ramp, and one less than 2 m above the highest ground within 4 m is a retaining wall; a trunk over paving moves to planted ground within 2.5 m or is dropped) | Read back from `trees.bin`: ≥ 1 tree, none outside the slice, inside an OSM footprint, inside the construction site, on paving or within 2 m of a mapped entrance; every base within 0.01 m of `terrain.glb`, which must record this run's inputs. The audit's ±1 % count is not checked: it masks Toronto outlines, which a bake may not read. Measured 2026-12-22 on the slice: 99 trees, heights 4.0–14.2 m, p50 5.1 m, against the audit detector's 179, which has the roof-ramp fault; one crown can hold several peaks, so the count is an upper bound |
| 10 | gameplay | spawn and goal from `navcheck.json`, the carved passages and the route acceptance → the manifest's optional `gameplay` block (`manifest.py`, schema 1.1, M9), and the objective's 2 m `arrival_m` (schema 1.2, M10) | Written only after navcheck passed on this `collision.glb`, so spawn and goal are the points of a passing route; goal within 1 m of the K entrance node (one radius off the wall); schema validates |
| 11 | pack | GLBs → `gltf-transform meshopt` → content hash → `manifest.json`. Until then `manifest.py` (end of `make navcheck`, M5) lists the plain GLBs | Schema validates; every asset has sources; every GLB records this run's inputs; no failed bake check; navcheck passed on this `collision.glb`; total ≤ budget |

## Commands (from `pipeline/`)

```bash
make fetch process bake navcheck
```

```bash
make lint test
```

`make bake` (after `process`) writes `terrain.glb`, `buildings.glb`, `hoarding.glb`, `facades.glb`, `ground.glb`, `collision.glb`, `trees.bin`, `shrubs.bin` and `bake_report.json` to `data/processed/k_cite/`.

## Rules
- Raw data stays in `data/raw/`, outside Git. Processed data goes to `data/processed/`, also outside Git. Shipped output goes to `web/public/world/<content-hash>/`.
- Every number a stage prints is also written to `bake_report.json`. CI diffs it against the last accepted report, and changes beyond tolerance need a commit that updates the baseline.
- Live sources (OSM, City ArcGIS) are pinned by hash for a release. Refreshing is a deliberate `--refresh`, followed by a re-run of every check.
- **Access policy.** A way is open to the public on foot unless `foot` (or, without `foot`, `access`) is `private` or `no` (`osmgeom.is_public_pedestrian`). Routing and passage carving both use it.
- **Frame.** Lon/lat enters the bake only through `frame.lonlat_to_bake` (EPSG:4326 → EPSG:2952, including the WGS84 → NAD83(CSRS) shift); world coordinates only through `frame.to_world`.
- Measured values and estimates carry a flag (`estimated: true`) all the way into the manifest.

## Current state
Stages 0 to 10 exist in `pipeline/` and are tested (127 tests); stage 11 (pack) is deferred (D-17); `make navcheck` ends with `manifest.json` (M5, [ASSET_CONTRACTS](ASSET_CONTRACTS.md)). Untagged pass-throughs approved in `passages.json` are not carved yet: stage 6 carves tagged passages only. Stage 2 is not simplified yet: the slice mesh has 161,330 triangles (2.9 MB before meshopt). Stage 8 runs Recast on the baked `collision.glb` (M4); CI bakes it from the committed fixture `pipeline/tests/fixtures/navslice/`, which gives the same GLB geometry as the full data (only the recorded input hashes differ, because the fixture OSM and `crossval.json` are clipped). The rest are milestones M3 and later in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).
