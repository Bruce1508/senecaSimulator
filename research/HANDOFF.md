# Handoff

**Goal.** Build an independent, technically stronger simulator of Seneca Polytechnic's Newnham Campus (1750 Finch Ave E, Toronto) that can be explored, with survival gameplay possible later. The owner is a solo student working with coding agents.

**Status (2026-12-21).**
- **Phase 4 / M0 (engineering harness) is complete locally.** A fresh session starts with the root [AGENTS.md](../AGENTS.md) (Claude Code loads it via `CLAUDE.md`). `make install` then `make verify` is the gate.
  - Last local run: typecheck, Biome, Vitest (0 test files, by design until M5/M7), `vite build`, Playwright smoke 1 passed, pytest 16 passed.
  - A copy holding only the files Git would track passed `make install` and `make verify`, both exit 0.
  - `git init` was run on `main`. **There is no commit and no remote, and CI (`.github/workflows/ci.yml`) has never run on GitHub.** Those steps wait for owner approval.
  - The review's navigation defects are scheduled as N-01–N-05 in [IMPLEMENTATION_PLAN.md](../docs/IMPLEMENTATION_PLAN.md) and block M4 acceptance. The three `check_path` defects were reproduced.
- Phases 1, 2, 2.5 and 3 (architecture) are complete. No game code exists.
- **Engineering docs are in [../docs/](../docs/).** Start with [ARCHITECTURE.md](../docs/ARCHITECTURE.md) and [IMPLEMENTATION_PLAN.md](../docs/IMPLEMENTATION_PLAN.md) (M0–M12). Decisions D-01 to D-14 are in [DECISIONS.md](../docs/DECISIONS.md).
- Stack: TypeScript strict, Vite, three.js 0.188 and three-mesh-bvh at runtime. Recast offline only, until AI. Python + uv pipeline.
- Phase 3 navmesh findings (`validation/results/navcheck.json`, `make navcheck`):

  | Variant | Path | Endpoint error | Construction crossed | Result |
  |---|---|---|---|---|
  | Baseline | 255.03 m | 0.96 m | **80.59 m** | Fail |
  | Fence, no passage | Reported `success=true` | **125.43 m** | — | Partial, rejected |
  | Player-sized agent, tagged passage carved, fence | **193.80 m** | **0.59 m** | 0 m (0 m in buildings) | **Pass** |

  The reviewer's 3 m opening with a 0.6 m agent stays blocked in our geometry, so their 205.35 m was not reproduced. The cause is inferred as a narrow gap (U). The OSM reference route is unchanged after access and construction filtering: 223.07 m, step-free.
- Fixed this phase:
  - the Makefile's machine-specific three.js path is gone: Node deps are pinned in `validation/experiments/package-lock.json`, and the preview now uses three 0.188, with 0 console errors;
  - the pipeline Python environment moved out of `research/` to `.venv-validation/`;
  - there are 16 pytest tests, including the navigation regressions.
- Downloads live in `data/raw/` and derived data in `data/processed/`. The root `.gitignore` excludes all of `data/`, as well as the generated `CAMPUS_PREVIEW.html`.

**Verdict:** ready to bake the **K/CITE vertical slice** (exterior geometry), under four conditions. Not ready for the full campus. See [VALIDATION_REPORT.md](VALIDATION_REPORT.md).

The files:

| File | Phase | Use it for |
|---|---|---|
| [VALIDATION_REPORT.md](VALIDATION_REPORT.md) | 2.5 | **Start here.** Datum, alignment, cross-validation, path conflicts, authoritative source per category, the slice, acceptance criteria, tool shortlist |
| [REFERENCE_ANALYSIS.md](REFERENCE_ANALYSIS.md) | 1 | How miamiohsimulator.com works, each finding labelled V, I or U |
| [EVIDENCE.md](EVIDENCE.md) | 1 | Sources S##/E##, tool calls, reproduction |
| [SENECA_ADAPTATION.md](SENECA_ADAPTATION.md) | 1 | Replacement map and where to beat the reference. **§4 is superseded by WORLD_GENERATION_PLAN.** |
| [BLOCKERS.md](BLOCKERS.md) | 1 | Risks R-01..R-17. Updated in SENECA_DATA_AUDIT §1 and in the Phase 2.5 banner. |
| [SENECA_DATA_AUDIT.md](SENECA_DATA_AUDIT.md) | 2 | Measured coverage per building, gap areas, licences, evidence D01–D14 |
| [OPEN_SOURCE_SOLUTIONS.md](OPEN_SOURCE_SOLUTIONS.md) | 2 | A tool per challenge, licence and fit. Release-checked shortlist in VALIDATION_REPORT §9. |
| [WORLD_GENERATION_PLAN.md](WORLD_GENERATION_PLAN.md) | 2 | Frame, inputs and the 13-stage bake, each stage with a failing check |
| [FEASIBILITY_MATRIX.md](FEASIBILITY_MATRIX.md) | 2 | Automated vs manual work, effort, cost |
| [CAMPUS_PREVIEW.html](CAMPUS_PREVIEW.html) | 2.5 | Offline 3D view: 16 toggleable layers, building and map labels, Massing layer, height-discrepancy colouring, conflict markers, slice outline and route, estimated (wireframe) vs measured (solid) geometry, attribution |
| [validation/](validation/) | 2–2.5 | Reproducible pipeline: `make fetch process test preview`. See [validation/README.md](validation/README.md). Results are in `validation/results/`. |

## Findings that should shape the build

From Phase 1 (the reference):
1. Everything is baked offline into content-hashed packs.
2. three.js on WebGL2.
3. Terrain, heights and trees come from lidar.
4. A 120 Hz capsule without a physics engine.

From Phase 2 (measured):
1. **Lidar is the height source.** HRDEM 2023 at 1 m covers 100 % of the campus.
2. **OSM is the footprint and path source.**
3. **About 23,000 m² is under construction** (the HWC site).
4. **A seasonal dome** (StingDome) is in no map.
5. **Bake in EPSG:2952**, because the lidar grid EPSG:3979 has k 1.0234 and a 14.1° rotation.
6. Exterior data is open: OGL-Canada, ODbL and OGL-Toronto.

From Phase 2.5 (measured unless marked):
1. **The vertical datum is CGVD2013.** 3D Massing's base agrees with the lidar DTM to −0.07 m. There is no horizontal offset: best shift ≤ 1.38 m, IoU gain ≤ 0.007.
2. **3D Massing 2026 is unsuitable for campus heights.** It gives one height per building ID: roof error median +6.38 m and p90 49.65 m. It lacks K and 1068689376, and still shows the demolished block on the HWC site.
3. **K/CITE exists only in OSM and lidar.** Both City datasets miss it.
4. **The "north building" (OSM 1424670821) is the Parking Garage.** Its three service roads ending 10–17 m inside are ramps.
5. **The review's path conflicts are not mapping errors.**
   - 703666025 is a correctly tagged building passage.
   - 1068689376 has a tagged covered path plus two untagged ones under a lidar roof (I: a covered passage).
   - The Residence sidewalk runs under a 6 m podium roof (I).
   - Each conflict has a recorded action; nothing was deleted.
6. **The citywide pedestrian network is not needed.** The OSM walk+service graph is 96.8 % connected, with 27 boundary links. It was not downloaded.
7. **The Seneca map is schematic** (fit RMS 22.6 m). Use it for names, not positions.
8. **The tools work on real slice data.** Recast navmesh in 1.16 s (648 polygons). Lot → K path 266.6 m, which is +19.5 % over the OSM route until passages are carved.

## Decisions taken

| Decision | Reason |
|---|---|
| No target code or assets copied | Only structure and behaviour are described |
| Bake frame EPSG:2952; lidar heights; OSM footprints | Audit §1, §5; VALIDATION §7 |
| 3D Massing and Toronto outlines are cross-checks only | VALIDATION §3 |
| Path/building conflicts are classified, never auto-deleted | Review item 1; VALIDATION §5 |
| The citywide pedestrian network is not downloaded | The sufficiency rule passed (VALIDATION §6) |
| Raw downloads are kept apart from processed data, hash-pinned and not in Git | Brief constraints; `sources.json`, `.gitignore` |
| The Toronto Tree, Sidewalk and Parking layers are for validation only | No open-data licence found |
| Google 3D Tiles and the Sketchfab mesh are excluded | Terms or licence |
| The first prototype is the K/CITE slice | VALIDATION §8 |

## Questions for the owner

1. **Delivery:** browser, desktop, or both? Which are the weakest target devices?
2. **Survival framing:** what are the threat and the goal? (R-13)
3. **Seneca permission** for the name, interiors and logos? (R-06, R-07)
4. **Site visit, which settles 3 open items:**
   - the pass-throughs under 1068689376 and the Residence podium;
   - the HWC hoarding line;
   - the 7,273 m² Massing-only structure north of the Residence.
5. **Construction state:** show today's fenced site, or the finished HWC from published facts?

## Next steps, in order

1. **Owner:** approve the first commit, then create the GitHub remote and push, so CI runs remotely. That closes M0's "CI green on `main`".
2. **M1** ([IMPLEMENTATION_PLAN.md](../docs/IMPLEMENTATION_PLAN.md)): move the `research/validation` code into `pipeline/`, add the frame round-trip test and ruff, and drop the pytest pointer in `pipeline/pyproject.toml`. Fix N-01–N-05 with regression tests during or right after the move, and before M4. M7–M8 (loop and controller) can run in parallel with M2–M5 (bake).
3. Questions 2 and 5 can wait until after the slice. Question 1 is answered: browser, Apple Silicon first.
3. Site survey day (question 4) before M11. Re-bake.
4. Only then: façades, interiors (after permission) and the survival loop.

## Not verified

- The lidar flight date (only the TIFF tag says 2023-05-11).
- The HWC footprint (only published totals exist).
- What the 7,273 m² Massing-only structure is.
- The StingDome season.
- Whether the pass-throughs are covered (inferred from lidar roofs).
- Device performance: the timings come from one Mac run.
- The licence of OSM2World. GitHub's licence field says MIT; confirm it before any use.
- The CI workflow was checked by YAML parse only. `actionlint` was not run, because auto mode blocked the download, and no remote run has happened.
- `research/EVIDENCE.md` contains local machine paths (it is a research record and was left unchanged). Review it before publishing the repository.
