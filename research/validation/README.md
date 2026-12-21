# Campus geodata validation pipeline

Reproduces every number in `../VALIDATION_REPORT.md` and `../SENECA_DATA_AUDIT.md` from a clean checkout. Research only: no game code.

## Requirements

- `uv`, which pins Python 3.13 from `.python-version` and the dependencies in `uv.lock`.
- `make`.
- Node 20+ and npm. `experiments/package-lock.json` pins three 0.188.0, three-mesh-bvh 0.10.1 and Recast 0.44.0. `make` runs `npm ci` there for `navcheck` and `preview`.

## Commands

Run from this folder:

```bash
make fetch
```

```bash
make process
```

```bash
make test
```

```bash
make navcheck
```

```bash
make preview
```

What each one does:
- `make fetch` downloads every input in `sources.json` to `../../data/raw/<source>/`. It reuses cached files, verifies sha256 and writes `provenance.json`. Add `--refresh` (live sources) or `--strict` (fail on drift) by running `uv run python -I fetch.py ../../data/raw --refresh`.
- `make process` runs audit, massing clip, conflicts and cross-validation into `../../data/processed/`, then copies the JSON results to `results/`.
- `make test` runs pytest: multipolygon holes, split rings, and conflict classes.
- `make navcheck` builds the navmesh test scenes (variants A–E), paths spawn → K with Recast, and fails unless variant D is complete, ends within 1 m of the goal, and avoids construction and solid buildings.
- `make preview` rebuilds `../CAMPUS_PREVIEW.html` with three inlined from the lockfile install.

`make clean-processed` deletes derived data only. Raw downloads stay in `data/raw/`, which Git ignores along with `*.zip`, `.venv/` and `node_modules/`.

## Files

| File | Role |
|---|---|
| `sources.json` | URL, licence, live/pinned flag and sha256 of every input |
| `fetch.py` | Acquisition, cache and checksum; ArcGIS paging with a count check |
| `hrdem_window.py` | Reads the lidar DTM/DSM window over HTTP range requests |
| `osmgeom.py` | OSM parser that keeps multipolygon holes and joins split rings |
| `analyze.py` | Phase 2 audit → `audit.json`, `preview.json` |
| `massing_clip.py` | Clips 3D Massing (EPSG:3857) from the zip without unpacking it |
| `conflicts.py` | Conflicts between paths, buildings, entrances and construction areas (EPSG:2952) |
| `crossval.py` | Phase 2.5 cross-validation → `crossval.json`, `preview_extra.json` |
| `build_preview.py`, `preview_template.html` | Self-contained offline preview |
| `agent.json` | Player capsule, navmesh units and path acceptance thresholds, shared by every check |
| `navscene.py` | Builds navmesh test scenes (passages, fence, agent variants) and scores paths |
| `experiments/navmesh_check.mjs` | Recast navmesh, paths and BVH timing per scene (deps pinned by `package-lock.json`) |
