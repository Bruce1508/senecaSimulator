# World generation plan: Newnham campus

> **Phase 2.5 update (2026-12-21).** The pipeline is reproducible: `validation/Makefile`, pinned sources and hashes, `uv.lock` and tests ([validation/README.md](validation/README.md)). Stage 3 uses `osmgeom.py`, which keeps holes and multipolygon relations. A conflict stage (`conflicts.py`) runs before the walk-network bake: tagged passages must be carved into the navmesh, and untagged pass-throughs need a recorded decision ([VALIDATION_REPORT §5](VALIDATION_REPORT.md)). Heights stay lidar-sourced, because 3D Massing gives one height per building on campus.

**Status.** This is the bake design that follows from the measured data in [SENECA_DATA_AUDIT.md](SENECA_DATA_AUDIT.md). It **supersedes SENECA_ADAPTATION.md §4** for the data stages; that section's packaging and runtime ideas still stand. Tool choices come from [OPEN_SOURCE_SOLUTIONS.md](OPEN_SOURCE_SOLUTIONS.md). No engine is assumed: every output is glTF or a flat binary or JSON.

## 1. Frame and units

| Item | Decision | Reason |
|---|---|---|
| Projected CRS | **EPSG:2952**, NAD83(CSRS) / MTM zone 10 | Toronto's own grid. Scale 0.9999 and convergence 0.1° at the campus (D03). EPSG:3979, the lidar's native grid, has k = 1.0234 and 14.1° convergence there, so it must not be the world frame. |
| Origin | Campus centroid (OSM way 703666033), rounded to 1 m | Keeps float32 vertex error under 1 mm across ±600 m |
| Axes | +x east, +y north, +z up in the bake | The engine maps them at load time |
| Vertical | HRDEM heights minus z0, where z0 = 168 m (just under the campus DTM minimum of 168.14 m) | The datum is U (D01). All campus layers come from one lidar, so they agree with each other. |
| Lidar resampling | Once, at bake: DTM bilinear and DSM max-of-4, both to a 1 m grid in EPSG:2952 | Avoids repeated resampling. Max keeps roof edges sharp. |

## 2. Inputs (pin and hash each one)

| Input | Exact source | Use | Licence |
|---|---|---|---|
| HRDEM DTM and DSM | `hrdem-lidar/TRCA-GTA_2023-1m-{dtm,dsm}.tif`, window of the campus + 300 m | Terrain, heights, trees | OGL-Canada |
| OSM extract | OSM API bbox −79.3600, 43.7905, −79.3395, 43.8030 (or Geofabrik) | Footprints, paths, parking, lamps, entrances, crossings, pitch | ODbL |
| Toronto Building Outlines | ArcGIS layer 2 bbox query (D02) | Roof-tier footprints for A, B, D and the residence only | OGL-Toronto |
| Toronto orthoimagery 2025, 8 cm (when obtained) | City of Toronto (terms U, D14) | Path widths, parking edges, construction state, ground textures as reference | OGL-Toronto if open |
| Your own survey | Photos plus a tape measure | Façades, materials, entrances, interiors | Yours |

Each fetch writes `provenance.json` with the URL, query, UTC time, byte size, sha256 and licence. A bake run fails if a hash changes without a recorded update.

## 3. Bake stages

| # | Stage | In → out | Method | Check (fails the bake) |
|---|---|---|---|---|
| 1 | Fetch | URLs → `raw/` + provenance | HTTP range reads for COGs; bbox queries | sha256 recorded; COG window has no nodata cells |
| 2 | Terrain | DTM → `terrain.bin` (int16, 2 cm steps) + glTF LODs | Reproject to 2952. 1 m inside the campus + 30 m, then 2 m and 4 m rings to campus + 300 m. Stitch the seams with skirts. | Mesh height vs DTM at 10k random points: abs error p99 < 0.10 m (LOD0) |
| 3 | Footprints | OSM 12 buildings → `footprints.json` | OSM is the authority (it is current to 2025-09; Toronto lacks K and the north building, D04). Keep holes, and simplify at 0.3 m. | Area vs the audit table within 1 %; no self-intersections |
| 4 | Roof tiers (LoD1.5) | nDSM + footprints (+ Toronto pieces) → `tiers.json` | Per footprint: (a) where Toronto pieces exist (A, B, D, residence), use them clipped to the footprint as tier polygons, with their height from the nDSM median; (b) elsewhere, cluster nDSM values into height bands (1.5 m tolerance), threshold, polygonise, simplify at 0.5 m, keep ≥ 25 m². Rooftop plant is a box where nDSM exceeds the tier by more than 2 m over ≥ 9 m². Base = footprint DTM p10. | For each tier, abs(median DSM − tier top) < 0.5 m. Building p90 within 1 m of the audit §3 values. |
| 5 | Building shells | tiers → `buildings.glb` | Extrude the tiers. Floor height = tier height / levels where OSM levels exist (K: 5, the north building: 4), else 4.0 m (I: college default, check on site). Procedural window bands per floor for unsurveyed façades; hand-built façades replace them per building as surveyed. | Watertight, outward normals; ≤ 30k triangles for all generic shells |
| 6 | Time-varying sites | audit §4 → `sites.json` | **Construction zone** (OSM way 1426764663, 22,974 m²): the default world state is a hoarded construction site. Flatten the DTM pad at the DTM p10 inside the polygon. Do not use the 2023 DSM there, because it still has F/G/H. The HWC (3 storeys, 15 m, circular, three wings) is a later, separate asset made from published facts only. **StingDome:** a seasonal arch over Seneca Fields (way 31804369): a 22.5 m crest, with the span from the lidar profile (D07). Toggled by date (season U). | F/G/H geometry absent; the dome toggles cleanly |
| 7 | Ground | OSM ways → `ground.glb` decals and ribbons | Default widths (U until measured): footway 2.5 m, path 2.0 m, service 6.0 m, steps from the way's length and the DTM drop (riser 0.17 m). Parking polygons become asphalt decals plus generated stall lines. Pitch markings from `leisure=pitch`. Drape on the terrain at +2 cm. | Every OSM footway inside the campus is present (5,833 m ± 1 %) |
| 8 | Vegetation | nDSM masked by (buildings + 2 m, dome, construction) → `trees.bin` (x, y, h, crown r) | Local maxima with a window that grows with height (lidR-style), then a marker watershed for crown radius. Instance 3–4 generic CC0 tree models by height class. | Count within ±25 % of a site-walk sample. Canopy area within 10 % of the lidar canopy (56,367 m², D09). |
| 9 | Point features | OSM lamps (34), entrances (15), crossings (31) → `props.json` | Entrances snap to the nearest façade edge (≤ 3 m) and become door openings in stage 5 | Every entrance lands on a wall |
| 10 | Collision | terrain + tiers + props → `collision.glb` | Simplified shells (no window detail) plus the terrain LOD0. Steps become ramps for the capsule, kept visually as steps. | Capsule (r 0.35 m, h 1.8 m) walks every OSM footway without getting stuck (automated walk test) |
| 11 | Navigation | collision → `navmesh.bin` | recast-navigation-js offline: agent radius 0.35 m, height 1.8 m, climb 0.5 m, slope 40° | Every entrance is reachable from every parking lot |
| 12 | Interiors (per building, later) | survey → `interiors/<bldg>.glb` + collision + navmesh | Greybox in Blender from measured photos, then materials. Doors align with the stage-9 entrances. | Floor heights match the shell; doors aligned within 0.1 m |
| 13 | Pack | all → `dist/` | glTF-Transform: dedup, prune, quantise, meshopt, KTX2. Content-hashed names. A manifest with sizes and hashes. `LICENCES.json` per pack (ODbL, OGL-Canada, OGL-Toronto, CC0). | Size budget (below); every pack has a licence entry |

## 4. Orchestration

- One `bake/` entry point runs stages 1–13 in order and caches by input hash. It is re-runnable and deterministic: the same inputs give byte-identical outputs.
- Python (rasterio, pyproj, shapely, scipy, run under `uv`) for stages 1–9. Node (glTF-Transform, recast-navigation-js) for 10–13.
- The validation scripts in [validation/](validation/) are the starting point for stages 2–4 and 8. They already read the COG, project the data, rasterise footprints and compute the per-tier statistics.
- Tests: one assertion per stage, with the checks above. Tier extraction and tree detection (non-trivial logic) also get small fixture tests with synthetic nDSM grids.

## 5. Budgets for the prototype

| Item | Budget | Basis |
|---|---|---|
| Terrain | ≤ 2 MB compressed | about 0.8 M samples at 1 m in the core, plus rings |
| Building shells | ≤ 1 MB | 12 buildings, LoD1.5 |
| Trees | ≤ 0.3 MB + models | about 1–2k instances |
| Total first load | ≤ 10 MB | The spike exit criterion (SENECA_ADAPTATION §8) |

## 6. When to re-bake

| Trigger | Stages affected |
|---|---|
| 2025 orthoimagery obtained | 6 and 7 (construction state, path widths, parking edges) |
| Site survey done | 5, 7, 9 and 12 |
| A new lidar epoch is published for the GTA | 2, 4 and 8. The HWC appears; F/G/H are gone. |
| OSM edits inside the campus (diff the extract monthly) | 3, 7 and 9 |
