# Implementation plan

Small milestones, each independently testable. "Done" means its acceptance checks run in CI (or in the named local script) and pass, the docs touched are updated, and nothing in earlier milestones regressed.

| M | Title | Depends on | Acceptance (measurable) | Definition of done |
|---|---|---|---|---|
| M0 | Repo and CI skeleton | — | `git init`; `web/` Vite + TS `strict`; `pipeline/` uv project; GitHub Actions runs pytest, Vitest, Playwright; a blank page loads with 0 console errors | CI green on `main`; README with 3 commands |
| M1 | Promote pipeline and frame | M0 | `research/validation` code moved to `pipeline/`; frame round-trip ≤ 1 mm; `make fetch` hash-verified on a clean clone | 16 existing tests plus frame tests pass in CI |
| M2 | Terrain bake | M1, N-06 | `terrain.glb` for the slice; G4 RMSE ≤ 0.3 m, max ≤ 1.0 m | Check in `bake_report.json`; GLB opens in the glTF validator with 0 errors |
| M3 | Buildings, passages, fence, collision | M2 | G1–G3, G8 pass; tagged passages carved (width ≥ 1.0 m clear); fence wall present; `collision.glb` built | Pipeline tests for each rule |
| M4 | Navcheck on baked collision | M3, N-01–N-04 | Recast on `collision.glb` with `agent.json`: complete path, endpoint ≤ 1 m, 0 m construction, 0 m solids; Node deps from the lockfile | `make navcheck` in CI fails on any regression |
| M5 | Manifest and contracts | M3 | Manifest v1 with hashes and sources; the schema validates in pytest; the Vitest type guard accepts the fixture and refuses major 2 | Both contract tests in CI |
| M6 | Load and view | M5, M0 | The browser loads the manifest and GLBs (meshopt) with an orbit debug camera; Playwright: 0 errors, a screenshot, time to playable ≤ 5 s locally | E2E test plus screenshot artifact in CI |
| M7 | Fixed-step loop and input | M0 | Accumulator, max 5 steps, interpolation; replaying a recording twice gives identical states | Vitest determinism tests |
| M8 | Capsule controller | M7 | Every controller case in TEST_STRATEGY passes on synthetic meshes | Vitest suite in CI |
| M9 | Walk the slice | M6, M8 | The recorded spawn→goal input reaches within 1 m of the goal; no sample inside fence or solids; the passage is traversed | Playwright route test in CI |
| M10 | Objective, HUD, attribution | M9 | Distance readout; trigger at ≤ 2 m; completion card with time; the attribution screen lists every manifest source | Playwright asserts each one |
| M11 | Environment and trees | M6 | Sun and one shadow map, sky, fog, instanced trees (estimated flag), hoarding; perf replay meets the frame, draw-call and memory budgets on the reference M1 | `perf_report.json` committed for the reference device |
| M12 | Release candidate | M10, M11 | Production build ≤ 1 MB JS gz, world ≤ 15 MB; WebKit E2E pass; 3 testers reach K unaided in < 5 min | Tag `v0.1.0`. Deploying is a separate, owner-approved step. |

**Order.** N-06 → M2 → M3 → N-01–N-04 → M4. M7–M8 can run in parallel with M2–M5. Each milestone is one PR, or a few, under 400 lines changed where possible.

## Scheduled fixes: navigation acceptance (before M4 is accepted)

An independent review found these defects in `navscene.py` (now `pipeline/navscene.py`) and its tests. The three `check_path` defects were reproduced on 2026-12-21: each case returns `pass: True`. N-06 lands before M2; N-01–N-04 land after M3 and before M4 is accepted. Each fix lands with a regression test that fails before it. **No acceptance threshold in `agent.json` may be loosened to make these pass.**

| ID | Priority | Defect | Fix | Regression test (must fail before the fix) |
|---|---|---|---|---|
| N-01 | **Done (2026-12-21)** | `check_path` accepts a path made only of the destination point, and never sees the spawn, so a path starting near the goal passes. | Pass `start_xy` in. Require a first point within `start_error_m` (add 1.0 m to `acceptance`) of spawn, the existing endpoint check, and at least 2 distinct points. | `[(goal)]` fails; `[(near goal), (goal)]` fails; the existing complete path still passes. |
| N-02 | **Done (2026-12-21)** | Solid clearance tests the centreline only, against `solids.buffer(-0.05)`. A centreline 0.1 m from a wall passes, although the capsule radius is 0.30 m. | Score `path.buffer(player.radius_m)` against solids (a 1 cm tolerance at most). Do not exempt the endpoint: define the goal point at least one radius outside the wall. | A centreline 0.1 m from a wall fails; one 0.35 m away passes. |
| N-03 | **Done (2026-12-21)** | The construction check also uses the centreline. | Use the same capsule buffer against `construction`. | A centreline 0.1 m outside the fence fails. |
| N-04 | **Done (2026-12-21)** | `test_slice_regressions` reads the committed `results/navcheck.json`, which can be stale, and **skips** when the file is absent. | The regression must run on artifacts produced in the same run, with the input hashes (OSM, HRDEM window, `agent.json`, collision) recorded in the result and compared. A missing artifact fails; it never skips. CI supplies inputs from a hash-keyed cache or a small committed clipped fixture (< 1 MB, licence permitting), never a full download. | Deleting or editing the artifact makes the test fail, not skip. |
| N-06 | **Done (2026-12-21)** | `make process` loaded NRCan geoid grids that PROJ downloads from cdn.proj.org on first use. They are cached, but not hash-pinned or recorded in provenance, so a changed grid would silently shift heights. | Both grids PROJ's best operation uses (`ca_nrc_HT2_2010v70.tif`, `ca_nrc_CGG2013n83.tif`) are pinned in `sources.json` and placed by `fetch`. `frame.cgvd28_to_cgvd2013` checks their sha256, disables PROJ networking, and runs PROJ's operation with absolute grid paths, so no search path, cache or CDN is consulted and there is no ballpark fallback. `crossval.json` records the grid hashes. | A missing or altered grid fails `fetch` or `process`, and does not download a new one. |
| N-05 | **Done (M1)** | Access filtering disagreed. `crossval.graph(routable=True)` drops `access`/`foot` = `private`/`no`, but `navscene.is_passage` carves passages with no access check. | One shared `is_public_pedestrian(tags)` used by routing and passage selection, with the policy written in DATA_PIPELINE. | A `tunnel=building_passage` way with `foot=no`, or with `access=private`, is neither carved nor routed. |

## Status

- **M0: done (2026-12-21).** Commits `bc8a954` and `7050fb6` on `main` at github.com/Bruce1508/senecaSimulator; GitHub Actions ran green on both (jobs `web` and `python`).
- **M1: done (2026-12-21).** PR #1, squash-merged as `9d8a463`. Code moved with `git mv`; `frame.py`; 34 pytest tests; Ruff; N-05; the preview no longer parses data as HTML. Measured results are in [research/HANDOFF.md](../research/HANDOFF.md).
- **N-06: done (2026-12-21).** PR #3, squash-merged as `96733f2`. 42 pytest tests (8 new); offline `make process` in a clean environment reproduces `main`'s outputs, plus the grid hashes.
- **M2: done (2026-12-21).** PR #5, squash-merged as `f75fb36`. `pipeline/terrain.py` and `make bake`: `terrain.glb` for the K/CITE slice, G4 RMSE < 1e-6 m and max 1.2e-5 m on 57,438 DTM samples outside footprints, recorded in `bake_report.json`; Khronos glTF validator 2.0.0-dev.3.10: 0 errors, 0 warnings. 50 pytest tests (8 new). Next: M3.
- **M3: done (2026-12-21).** Part 1, PR #7, squash-merged as `06f8b68`: `buildings.glb` with roof tiers, G1 1.38 m at IoU 0.638, G2 max 0.209 m on 30 flat tiers, G3 0.000 m, G8 0/0 holes. Part 2, PR #8, squash-merged as `18160d6`: tagged passages carved (2 in the slice, 1.0 m clear, 2.25 m headroom), a 479 m fence wall, `collision.glb` with passage, fence and seam checks; 68 pytest tests. Next: N-01–N-04, then M4.
- **N-01–N-04: done (2026-12-21).** PR #10, squash-merged as `4e12cfa`. `check_path` takes the spawn, needs 2 distinct points and scores the player capsule (1 cm tolerance) against solids and construction; `build` places the goal one radius off the wall. `test_slice_regressions` reruns build, Recast and check on the committed fixture `pipeline/tests/fixtures/navslice/` (821 KB, ODbL + OGL-Canada) and compares the recorded input hashes; CI installs Node for it. 73 pytest tests. The real K/CITE route still passes (D_slice 193.82 m, endpoint 0.28 m, capsule clearance 0.413 m). Next: M4.
- **M4: done (2026-12-21).** PR #12, squash-merged as `7f55fbb`. Recast on the baked `collision.glb` with `agent.json`, scored by `check_path`: K/CITE complete, 193.87 m, endpoint 0.35 m, 0 m construction, 0 m solids. Terrain, buildings, collision and `navcheck.json` record and check the sha256 of their inputs. CI bakes the committed fixture and runs `make navcheck`; a bake without passages and fence fails it (82.18 m in construction). 77 pytest tests. Next: M5.

**Out of plan until specified:** the full campus, AI, survival systems and façades ([PRODUCT.md](PRODUCT.md) "Later").
