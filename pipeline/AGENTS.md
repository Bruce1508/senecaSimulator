# pipeline/: offline world bake

Read the root [AGENTS.md](../AGENTS.md) first. This file adds only the rules specific to `pipeline/`.

**State (M11):** fetch (stage 0), frame (1), terrain (2), OSM geometry (3), buildings (4), conflicts (5), passages, fence and hoarding (6), collision (7), exteriors of every building (7b, `facades.py` + `exterior.py`, one spec per building in `exteriors/`, materials and massing in `facades.json`), the ground from the spawn to CITE (7c, `ground.py`, layout in `ground.json`, its solid parts also in stage 7), navcheck on `collision.glb` (8), trees (9), `manifest.json` with gameplay (10; schema in `../contracts/`) and lossless meshopt copies of the render GLBs, which the manifest lists (11, `experiments/pack.mjs`, D-32; content-hashed names are deferred). `glb.py` writes and reads every GLB. The modules are flat scripts with path arguments; `analyze.py`, `crossval.py` and `massing_clip.py` are validation reports, not bake stages.

## Commands (from `pipeline/`)

| Command | Does |
|---|---|
| `uv sync --locked` | Install exactly what `uv.lock` pins (Python from `.python-version`) |
| `make lint test` | Ruff check + format check, then pytest, which is what CI runs |
| `uv run --locked ruff format .` | Apply formatting |
| `make fetch` | Download missing inputs into `../data/raw/`, verify every sha256 pin, write `provenance.json` there |
| `make process` | Validation outputs into `../data/processed/`. Set `DATA=<dir>` for another location. |
| `make navcheck` | After `bake`: Recast on `k_cite/collision.glb` with the player from `agent.json`, along `ground.json`'s walk and along the shortest path, both scored by `navscene.check_path`; exits 1 if either fails. `navcheck.json` records the sha256 of its inputs (OSM, `crossval.json`, HRDEM window, `agent.json`, `collision.glb`); `check` rehashes them and refuses a changed input, or a `collision.glb` whose extras record other bake inputs. It deletes the old `k_cite/manifest.json` first and, only on a pass, packs the render GLBs (`pack.mjs`) and writes a new one ([ASSET_CONTRACTS](../docs/ASSET_CONTRACTS.md)) |
| `make navfixture` | After `process`: regenerate `tests/fixtures/navslice/` (the slice inputs of bake and navcheck, < 1 MB, licences and pins in `fixture.json`). With `webfixture` and `avatarhead`, the only targets that write into the source tree. |
| `make webfixture` | Regenerate `../contracts/fixtures/synthetic/`: the synthetic world (terrain grid, two prisms, their collision GLB, manifest; CC0, 122 KB) that the web build and E2E load. `test_webfixture.py` fails when the committed files differ from a fresh run |
| `make avatarhead` | Regenerate `../contracts/avatar/head.json`: the avatar's six heads (D-35), cut from MakeHuman's CC0 base mesh and targets. `avatar_sources.json` pins each file to a commit and a sha256; missing ones are fetched into `../data/raw/makehuman/` |
| `make fixture-inputs DATA=<dir>` | Unpack the fixture into `<dir>` as raw inputs, so `make bake navcheck DATA=<dir>` runs without downloads; refuses to run without `DATA=` on the command line, so it never overwrites `../data` |
| `make bake` | After `process`: `terrain.glb`, `buildings.glb`, `hoarding.glb`, `collision.glb`, `trees.bin` and `bake_report.json` (G1–G4, G8, passages, fence, hoarding, seam, tree placement and ground, glTF validator) into `../data/processed/k_cite/`, after deleting the old `manifest.json`; fails on a failed check |
| `uv add <pkg>` | Add a dependency and update `uv.lock`; never edit the lock by hand |

## Rules

- **Inputs and outputs.** Every stage takes its inputs as arguments and writes to `data/processed/` or `world/`, never into the source tree.
- **Every stage has a check that can fail** (DATA_PIPELINE). A check that only prints is not a check.
- **Frame.** Convert lon/lat only with `frame.lonlat_to_bake`, and world coordinates only with `frame.to_world` and `frame.from_world`. Never measure in degrees or in EPSG:3857. Heights are CGVD2013 from HRDEM; record the datum in each output. Convert CGVD28 heights only with `frame.cgvd28_to_cgvd2013`.
- **OSM.** Parse it with `defusedxml` and keep OSM ids in outputs for provenance. Never delete a conflicting feature: classify it in `conflicts.json`.
- **Access policy.** `osmgeom.is_public_pedestrian` is the only definition of public foot access. Routing and passage carving both call it.
- **Navigation acceptance** comes from `agent.json`. Never weaken it. A path passes only if it:
  - starts within `start_error_m` of spawn (N-01);
  - ends within `endpoint_error_m` of the goal, which `build` places at least one player radius off any wall;
  - has at least 2 distinct points;
  - keeps the player capsule (`path.buffer(radius)`, 1 cm tolerance at most) out of solids and construction (N-02, N-03).
- **The slice regression runs, it never reads.** `test_navcheck.py` runs `make fixture-inputs bake navcheck` in the same pytest run, on the committed fixture, and compares the recorded input hashes (N-04). A missing or edited artifact fails it. `make test` installs `experiments/node_modules` from the lockfile.
- **Unit tests** use synthetic Shapely geometry. No network, and no reads from `data/raw/`.
