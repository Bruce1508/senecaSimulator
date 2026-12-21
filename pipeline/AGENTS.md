# pipeline/: offline world bake

Read the root [AGENTS.md](../AGENTS.md) first. This file adds only the rules specific to `pipeline/`.

**State (M0):** only the environment exists. M1 moves `research/validation/*.py` here as the stages in [DATA_PIPELINE](../docs/DATA_PIPELINE.md). Until then, `pyproject.toml` points pytest at the research suite.

## Commands (from `pipeline/`)

| Command | Does |
|---|---|
| `uv sync --locked` | Install exactly what `uv.lock` pins (Python from `.python-version`) |
| `uv run --locked pytest -q` | All tests, which is what CI runs |
| `uv add <pkg>` | Add a dependency and update `uv.lock`; never edit the lock by hand |
| `uv run --locked python -I <script> <paths…>` | Run a stage: isolated, with paths as arguments |

## Rules

- **Inputs and outputs.** Every stage takes its inputs as arguments and writes to `data/processed/` or `world/`, never into the source tree.
- **Every stage has a check that can fail** (DATA_PIPELINE). A check that only prints is not a check.
- **Frame.** Transform to EPSG:2952 once at ingest, with pyproj and `always_xy=True`. Never measure in degrees or in EPSG:3857. Heights are CGVD2013 from HRDEM; record the datum in each output.
- **OSM.** Parse it with `defusedxml` and keep OSM ids in outputs for provenance. Never delete a conflicting feature: classify it in `conflicts.json`.
- **Access policy.** One definition of public pedestrian access is shared by routing and passage carving (N-05).
- **Navigation acceptance** comes from `agent.json`. Never weaken it. A path passes only if it:
  - starts at spawn;
  - ends at the goal;
  - is non-degenerate;
  - keeps the player radius clear of every solid (N-01–N-03).
- **Unit tests** use synthetic Shapely geometry. No network, and no reads from `data/raw/`.
