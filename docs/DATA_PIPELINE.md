# Data pipeline

Python 3.13 + uv (Shapely 2.2, Rasterio, NumPy, PyProj), run offline. It lives in `pipeline/` once M1 promotes it from `research/validation/` (moved, not copied; research keeps its results JSON as evidence). Make drives it. Network access happens only in `fetch`.

## Stages

Each stage is a pure function from files to files. It fails the build on its check.

| # | Stage | In → out | Check (fails the bake) |
|---|---|---|---|
| 0 | fetch | `sources.json` → `data/raw/<id>/` + `provenance.json` | sha256 matches the pin; live drift is reported, and `--strict` fails |
| 1 | frame | raw → frame fixtures | Round-trip EPSG:4326 ↔ 2952 ↔ world ≤ 1 mm; origin constants match `ARCHITECTURE §2` |
| 2 | terrain | HRDEM DTM (1 m) → `terrain.glb` (render: 1 m grid in the slice, simplified ≤ 0.1 m) | G4: RMSE vs DTM ≤ 0.3 m, max ≤ 1.0 m outside footprints |
| 3 | footprints | OSM → polygons with holes and relations (`osmgeom`) | G8: inner rings in = out; no self-intersections |
| 4 | heights | lidar nDSM per roof tier → prisms | G2: roof vs DSM p50 ≤ 1.0 m per flat tier; G3: base vs DTM p10 ≤ 0.5 m |
| 5 | conflicts | paths × buildings × entrances × sites (`conflicts.py`) | 0 unclassified; every untagged pass-through has a decision in `passages.json` |
| 6 | passages and fence | tagged + approved passages → corridors and roof slabs; construction → fence | Corridor width ≥ 2 × erosion + 0.2 m; clearance ≥ player height + 0.5 m |
| 7 | collision | terrain + prisms + slabs + fence → `collision.glb` (merged, positions only) | Watertight-ish: no gaps > 0.05 m at the wall/terrain seam |
| 8 | navcheck | collision → Recast (`agent.json`) → spawn → goal path | Complete; endpoint ≤ 1 m; 0 m in construction; 0 m in solids |
| 9 | vegetation | lidar tree peaks → `trees.bin` (x, y, z, h) | Count within ±1 % of the audit; none inside footprints or the fence |
| 10 | gameplay | spawn, goal, trigger and fence lines → `gameplay.json` | Spawn on navmesh; goal within 1 m of the K entrance node |
| 11 | pack | GLBs → `gltf-transform meshopt` → content hash → `manifest.json` | Schema validates; every asset has sources; total ≤ budget |

## Commands (planned)

```bash
make fetch
```

```bash
make bake SLICE=k_cite
```

```bash
make test
```

## Rules
- Raw data stays in `data/raw/`, outside Git. Processed data goes to `data/processed/`, also outside Git. Shipped output goes to `web/public/world/<content-hash>/`.
- Every number a stage prints is also written to `bake_report.json`. CI diffs it against the last accepted report, and changes beyond tolerance need a commit that updates the baseline.
- Live sources (OSM, City ArcGIS) are pinned by hash for a release. Refreshing is a deliberate `--refresh`, followed by a re-run of every check.
- Measured values and estimates carry a flag (`estimated: true`) all the way into the manifest.

## Current state
Stages 0, 3, 5 and 8 exist in research form and are tested (`research/validation`, 16 tests). The rest are milestones M1–M3 in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).
