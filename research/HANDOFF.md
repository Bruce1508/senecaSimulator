# Handoff

**Goal.** Build an independent, technically stronger simulator of Seneca Polytechnic's Newnham Campus (1750 Finch Ave E, Toronto) that can be explored, with survival gameplay possible later. The owner is a solo student working with coding agents.

**Status (2026-12-22).**
- **M0 is done.** `main` is at github.com/Bruce1508/senecaSimulator (`bc8a954`, `7050fb6`) and GitHub Actions passed on both. A fresh session starts with the root [AGENTS.md](../AGENTS.md); `make install` then `make verify` is the gate.
- **M1 is done.** PR #1 was squash-merged into `main` as `9d8a463` on 2026-12-21, after CI passed (`python`, `web`) and an independent review found no blocking issues. It combined the move, the M1 changes and the preview XSS fix. Measured on 2026-12-21 on one Mac (M-series):
  - The `research/validation` code was moved into `pipeline/` with `git mv` and formatted with Ruff 0.17.8 (line length 160). `research/validation/` keeps only evidence; see its README.
  - **Behaviour is preserved.** `make fetch process navcheck` on the pinned inputs reproduced the Phase 3 outputs value for value:
    - `audit.json`: 411 values; `conflicts.json`: 438; `navcheck.json`: 150, timings excepted;
    - `crossval.json`: 598 values, of which only the access-filter label changed;
    - D_slice is still 193.80 m, endpoint error 0.59 m, 0 m in construction, pass.
  - **Fetch is reproducible.** All 9 sources match their sha256 pins, both from the worktree and from a clean copy (exit 0). `provenance.json` is now written to `data/raw/`.
  - **Frame.** `pipeline/frame.py` holds EPSG:2952, the origin, `lonlat_to_bake`/`bake_to_lonlat` and `to_world`/`from_world`; `conflicts`, `crossval` and `navscene` use it. Measured:
    - round trip 4326 → 2952 → world → 2952 → 4326 stays within 1 mm across the campus;
    - grid distances agree with geodesic distances within 0.01 %;
    - EPSG:4326 input gets a **0.99 m WGS84 → NAD83(CSRS) shift**, and PROJ picks the same operation with network on or off;
    - golden fixture: `pipeline/tests/fixtures/frame_points.json`.
  - **Preview XSS fixed.** `preview_template.html` builds the tooltip, stats table and layer labels with DOM nodes and `textContent`, and `build_preview.py` writes `<` in the inlined JSON as `\u003c`. Measured: a preview with every OSM building name set to `<img src=x onerror=...>` showed the payload as text (no `<img>`, the handler never ran, 0 console errors). The real preview kept its 16 layers, 15 stats rows, tooltip and toggles. `tests/test_preview.py` bans HTML sinks in the template and checks the inlined JSON; both tests failed on the old code.
  - **N-05 is done.** `osmgeom.is_public_pedestrian` (`foot` overrides `access`) is used by both routing and passage carving, with regression tests.
  - **Tests and lint.** `make verify` exits 0: pytest 34 passed (16 original, 18 new), Ruff check and format clean, web checks unchanged. Before the XSS fix, a clean copy of only the files Git would track also passed `make install` and `make verify` (32 tests).
- **N-06 is done.** PR #3 was squash-merged into `main` as `96733f2` on 2026-12-21, after CI passed (`python`, `web`) and an independent review found no blocking issues. The CGVD28 → CGVD2013 comparison now uses only the two NRCan grids pinned in `pipeline/sources.json` (`ca_nrc_HT2_2010v70.tif`, `ca_nrc_CGG2013n83.tif`, OGL-Canada), placed by `make fetch`, with PROJ networking off. Measured on 2026-12-21 on one Mac (M-series):
  - `make verify` exits 0: pytest 42 passed (34 before, 8 new), Ruff clean, Playwright smoke 1 passed.
  - Clean environment (only the files Git would track, a new venv, an empty `HOME`): `make fetch` downloaded and verified both grids; `make process` then ran with all network egress denied and exited 0. Every output equals `main`'s on the same inputs, except that `crossval.json` adds `datum.geoid_grids`. The campus offset is −0.383 m (−0.3828412734281841, bit-identical to the old EPSG transformer).
  - With poisoned grids in `PROJ_DATA` and the PROJ user directory and `PROJ_NETWORK=ON`, the output is unchanged. A missing or altered grid stops `crossval.py` with the file named; nothing is downloaded.
- **M2 is done.** PR #5 was squash-merged into `main` as `f75fb36` on 2026-12-21, after CI passed (`python`, `web`) and an independent review found no blocking issues. `pipeline/terrain.py` (stage 2) and `make -C pipeline bake` write `terrain.glb` and `bake_report.json` to `data/processed/k_cite/`. Measured on 2026-12-21 on one Mac (M-series), after `make fetch process` (all 11 pins `ok`):
  - **Mesh:** 81,410 vertices, 161,330 triangles, 2,913,904 bytes, sha256 `e4943ac1…e100468`, identical on a re-run. Heights 169.42–181.13 m CGVD2013; node `terrain`, extras record the source, frame and datum.
  - **G4 passes:** RMSE < 1e-6 m, max 1.2e-5 m, on 57,438 DTM pixel centres inside the slice envelope (20,917 inside OSM footprints excluded, 0 uncovered). G4 reads the GLB back and goes world → EPSG:2952 → EPSG:3979 independently of the writer.
  - **Why vertices sit on the lidar lattice (D-15):** the first version resampled onto a 1 m grid aligned to EPSG:2952 and failed G4 (max 1.48 m, RMSE 0.03 m): a grid 14.1° off the lidar lattice smears sharp steps, and the slice has 3–6 m walls (for example near E 316903–316935, N 4850690–4850696). The thresholds were not touched.
  - **Khronos glTF validator** 2.0.0-dev.3.10 (new pinned dev dependency in `pipeline/experiments/`): 0 errors, 0 warnings, 0 infos, 0 hints; recorded in `bake_report.json`.
  - `make verify` exits 0: pytest 50 passed (42 before, 8 new; each new check was shown to fail under a targeted mutation), Ruff clean, Playwright smoke 1 passed.
- **M3 is done.** Part 1, PR #7, was squash-merged into `main` as `06f8b68` and part 2, PR #8 (passages, fence, `collision.glb`), as `18160d6`, both on 2026-12-21 after CI passed (`python`, `web`) and an independent review found no blocking issues. Measured on 2026-12-21 on one Mac (M-series), `make -C pipeline fetch process bake` exit 0:
  - **`buildings.glb`:** 9 buildings, 35 roof tiers, 5,971 triangles, 246,944 bytes, sha256 `5b343c01…8304f78`. G1 1.38 m at best IoU 0.638 (≥ 0.5); G2 max 0.209 m on 30 flat tiers (18,515 of 19,966 m², 5 sloped tiers reported, not held); G3 0.000 m; G8 0 holes in, 0 out.
  - **Passages:** the two tagged public passages in the slice are carved: way 1227543906 through 703666025 (3.37 m, slab at 175.04 m, 3.0 m above the highest ground) and way 1228588848 through 1068689376 (5.34 m, slab at 174.97 m). Cast checks: 1.0 m clear at 0.40, 1.0 and 1.75 m and nothing within 2.25 m overhead, on all 16 samples.
  - **Fence:** 479.4 m of construction boundary inside the slice; all 479 samples blocked at 0.05, 1.25 and 2.4 m above the terrain. **Seam:** 1,888 samples across building walls 0.05 m above the terrain, 0 open.
  - **`collision.glb`:** 100,359 vertices, 169,471 triangles, 3,238,784 bytes, sha256 `2f12c0e5…0fc3651f`. Khronos glTF validator 0 errors, 0 warnings on all three GLBs; `terrain.glb` is byte-identical to M2.
  - `make verify` exits 0: pytest 68 passed, Ruff clean, Playwright smoke 1 passed. Each new check failed under a targeted mutation (no carving, no access filter, no slab floor, unbounded segments, fence without skirt).
  - Not done: approved untagged pass-throughs (`passages.json`) are not carved; the fence is not yet in a manifest (M5 added it, below).
- **N-01–N-04 are done.** PR #10 was squash-merged into `main` as `4e12cfa` on 2026-12-21, after CI passed (`python`, which now runs the fixture navcheck in Node, and `web`) and two independent reviews found no blocking issues. A review note led to one more guard: `clear_point` refuses to move spawn or goal more than `endpoint_error_m`. Each regression test failed first: 5 new `check_path` tests failed against the old scoring, and `main`'s slice test skipped with `navcheck.json` absent and passed with it edited. Measured on 2026-12-21 on one Mac (M-series):
  - **N-01:** `check_path(path, start_xy, target_xy, …, agent)` needs a first point within `acceptance.start_error_m` (new, 1.0 m) of spawn, the endpoint within 1.0 m, and 2 distinct points.
  - **N-02, N-03:** the centreline closer than radius − 1 cm (0.29 m) to a solid or to construction counts as `building_m` or `construction_m`; both must stay 0. The K entrance node lies on the wall (0.000 m), so `build` now moves spawn and goal to the nearest point 0.31 m outside any solid (`clear_point`); the endpoint is not exempt.
  - **N-04:** scenes record sha256 of the OSM, the HRDEM window and `agent.json`; `navmesh_check.mjs` records the sha256 of each scene it read; `check` refuses stale paths or scenes and writes all of them into `navcheck.json`. `test_slice_regressions` reruns build, Recast and check in the same pytest run on `pipeline/tests/fixtures/navslice/` (821 KB: OSM clip, cropped DTM, slice subsets of `crossval.json` and `conflicts.json`; ODbL and OGL-Canada, pinned in `fixture.json`). Built from the fixture, all five scenes equal the full-data scenes. `make navfixture` regenerates it byte for byte.
  - **Real route, `make -C pipeline fetch process bake navcheck` exit 0** (11 pins `ok`, G1–G4 and G8 unchanged): D_slice and E pass, 193.82 m, start error 0.00 m, endpoint 0.28 m, capsule clearance 0.413 m to solids and 12.38 m to construction, 0 m in either. A crosses 82.37 m of construction (fail); C ends 125.46 m short (rejected).
  - `make verify` exits 0: pytest 73 passed, Ruff clean, Playwright smoke 1 passed.
  - At that point `navcheck` still ran on the research navscene, with each scene file as its "collision" hash; M4 (below) switched it to `collision.glb`.
- **M4 is done.** PR #12 was squash-merged into `main` as `7f55fbb` on 2026-12-21, after CI passed (`python`, `web`) and the third independent review found no blocking issues (the first two found stale-input gaps, fixed in the PR). Measured on 2026-12-21 on one Mac (M-series):
  - `navcheck.py` runs Recast (`navmesh_check.mjs`, Node deps from the lockfile) on `k_cite/collision.glb` with `navscene.recast_config(agent.json)`, and scores the path with `navscene.check_path` against the baked walls (`collision.walls`) and the construction sites. The research navscene is gone from `make navcheck`.
  - Provenance: terrain, buildings and collision GLBs record the sha256 of the OSM, `crossval.json`, HRDEM window and `agent.json` they were baked from; collision refuses a terrain or buildings GLB from other inputs, `build` refuses a `collision.glb` from other inputs, and `check` rehashes all five inputs (N-04).
  - CI: `test_navcheck.py` runs `make fixture-inputs bake navcheck` on the committed fixture `pipeline/tests/fixtures/navslice/` (857,903 bytes: OSM clip, gzipped DTM and DSM crops, slice `crossval.json`). Its bake has the same GLB geometry as the full data. With neither passages nor fence the baked path crosses 82.18 m of construction and `check` exits 1 (regression test).
  - CI on Linux x86 found the fence top dipping between wall vertices (1 of 479 samples open): the fence wall is now densified to 0.5 m.
  - **Real route, `make -C pipeline fetch process bake navcheck` exit 0** (11 pins `ok`): `collision.glb` 109,130 vertices, 173,230 triangles, sha256 `140991bb…`; fence 0 of 479 open, seam 0 of 1,888 open. Recast 3,580 polygons; path 193.87 m, start error 0.00 m, endpoint 0.35 m, 0 m in construction and solids, capsule clearance 0.459 m.
  - `make verify` exits 0: pytest 77 passed, Ruff clean, Playwright smoke 1 passed.
  - Low-severity review notes, not fixed: `fixture-inputs` accepts `DATA=../data` if typed; `navmesh_check.mjs` does not bound-check indices; `navcheck.py` runs `check` for an unknown subcommand.
- **M5 is done.** PR #14 was squash-merged into `main` as `8b8e666` on 2026-12-22, after CI passed (`python`, `web`) and two independent reviews. The first found 5 low-severity issues, fixed in the PR; the re-review of the fix found none. Measured on 2026-12-22 on one Mac (M-series):
  - `pipeline/manifest.py`, the last step of `make bake`, writes `k_cite/manifest.json` (schema 1.0.0). It records each GLB's size, sha256 and source ids, the bake inputs' sha256 (`terrain.bake_inputs`), each cited source's licence, URL and pin from `sources.json`, the player from `agent.json`, bounds and the construction fence line. `world_version` is a content hash (D-16).
  - It refuses a GLB node that records other inputs, a `bake_report.json` entry that is not the GLB on disk, a failed bake check, an unknown source id, and anything `contracts/manifest.schema.json` rejects. `make bake` deletes the old manifest first.
  - Contracts: pytest validates the committed example `contracts/fixtures/manifest.example.json` and the fixture bake's manifest against the schema, and refuses major 2. Vitest runs `isManifest` (`web/src/contracts.ts`) on the same example, which it accepts; it refuses majors 0 and 2, a foreign frame, and an asset `uri` outside the manifest directory. The refusals of stale inputs, stale reports, failed checks and other majors each failed under a targeted mutation. A review found that Python's `$` let a trailing newline through the schema; every pattern now ends `$(?!\n)`, with regression tests.
  - New dependency: `jsonschema` 4.26.0 (pipeline).
  - **Real route, `make -C pipeline fetch process bake navcheck` exit 0** (11 pins `ok`): GLBs unchanged from M4 (collision `140991bb…`); path 193.87 m, endpoint 0.35 m, 0 m in construction and solids. The manifest is `world_version 2f85847e0c8c7f7e`, 2,809 bytes, byte-identical to the committed example.
  - `make verify` exits 0: pytest 85 passed, Ruff clean, Vitest 18 passed, Playwright smoke 1 passed.
  - Follow-up (2026-12-22): the two gaps left at merge are closed. `manifest.py` now runs at the end of `make navcheck` and refuses a `navcheck.json` that failed or was computed on other inputs or another `collision.glb`. `test_a_failed_bake_or_navcheck_leaves_no_manifest` checks that `make bake` and `make navcheck` each delete the old manifest first. Both tests failed under a targeted mutation.
- **M6 is done.** PR #17 was squash-merged into `main` as `ab6be25` on 2026-12-22, after CI passed (`python`, `web`) and an independent review. It found 2 low-severity issues (a failure inside the viewer left the page on "Loading"; an unhelpful error off a secure context), fixed with a regression test each; the re-review found none. Measured on 2026-12-22 on one Mac (Apple M4 Pro, macOS 26.6.2):
  - `web/src/world.ts` fetches `manifest.json`, refuses what `isManifest` rejects (another schema major included) and any render GLB whose size or sha256 is not the manifest's, with a visible error, then loads them with three 0.188 `GLTFLoader`. `web/src/main.ts` renders on demand behind `OrbitControls`; the GLBs are already in the runtime frame, so nothing is transformed.
  - `npm --prefix web run dev` (`vite --mode bake`) shows the real bake from `data/processed/k_cite/`: 167,301 triangles drawn (terrain 161,330 + buildings 5,971), 0 console errors, orbit and zoom work. The build and CI load the synthetic world `contracts/fixtures/synthetic/` (`pipeline/webfixture.py`, CC0, 62 KB, sealed by `manifest.seal`; `test_webfixture.py` regenerates and compares bytes) (D-18).
  - Time to playable (production build, Playwright 1.66.1 Chromium, CDP 50 Mbit/s, 20 ms latency): real bake 661.0, 676.8 and 711.0 ms; fixture about 200–270 ms. CI asserts ≤ 5 s and uploads the screenshot as the `playwright-results` artifact.
  - The E2E refuses schema major 2, a foreign frame, an edited GLB, no WebGL and no secure context with a visible error; removing the manifest or sha256 check made the refusal tests fail.
  - Meshopt is deferred to stage 11 (D-17): render GLBs are 3,163,964 bytes, 21 % of the 15 MB budget.
  - **Real route, `make -C pipeline fetch process bake navcheck` exit 0** (11 pins `ok`): path 193.87 m, endpoint 0.35 m, 0 m in construction and solids; manifest `2f85847e0c8c7f7e` byte-identical to the committed example.
  - `make verify` exits 0: pytest 89 passed, Ruff clean, Vitest 18 passed, Playwright 6 passed.
- **M7 is done.** PR #19 was squash-merged into `main` as `bce7332` on 2026-12-22, after CI passed (`python`, `web`) and two independent reviews. The first found 2 bugs (an orbit drag ended in walk mode; entering walk mode jumped the eye onto the bounds edge) and 5 smaller issues, fixed in the PR; the re-review found none. Measured on 2026-12-22 on one Mac (Apple M4 Pro):
  - `web/src/loop.ts`: `FixedStep` at 60 Hz, at most 5 steps per frame, excess dropped, alpha in [0, 1); `start()` is the only `requestAnimationFrame`. `web/src/sim.ts`: pure `step(state, input, dt, world)` and `interpolate`. In M7 `step` moved the eye along the view direction at 1.4 m/s (Shift 3.0) without collision; M8 replaced it with the capsule controller. `web/src/input.ts`: one JSON input frame per step; held keys repeat, the mouse movement goes to the first step of a frame only.
  - `web/src/main.ts`: the M6 orbit view (rendered on demand) is unchanged until a click (not a drag); the click walks from the exact view (WASD or arrows, mouse look under pointer lock), Escape returns to orbit. Walking does not need the lock, which headless Chromium and the in-app browser refuse.
  - Vitest: two replays of a 1,200-step recording, a replay after a JSON round trip, and replays through the loop at constant and jittered frame times are bit-identical; a 10 s frame runs exactly 5 steps; the drawn pose stays between the last two states. Removing the cap, the time drop or the mouse drain, or adding `Math.random` to `step`, each failed tests.
  - Real bake (`npm --prefix web run dev`): click → walk, W moves, Escape → orbit; the only console message is the pointer-lock warning.
  - `make verify` exits 0: pytest 89 passed, Ruff clean, Vitest 37 passed, Playwright 8 passed.
  - Not covered: mouse look in a browser (pointer lock is refused headless; Vitest covers `Input`); Node-vs-browser agreement within 1 mm waited for the M9 replay (measured there: 4.99e-7 m). Low-severity review notes, not fixed: a drag that returns within 4 px of its start still enters walk; no Vitest case for a start pose outside the bounds (the E2E covers it); the drag E2E does not check that the view moved.
- **M8 is done.** PR #21 was squash-merged into `main` as `bb1323a` on 2026-12-22, after CI passed (`python`, `web`) and two independent reviews. The first found 1 bug: a capsule whose axis crossed a triangle got a zero contact normal and froze. It was fixed in the PR with a regression test that failed first. The re-review found none. Measured on 2026-12-22 on one Mac (Apple M4 Pro):
  - `web/src/sim.ts`: `step` moves a capsule from `agent.json` through a three-mesh-bvh 0.10.1 `MeshBVH` over `collision.glb`. It handles gravity, walk and run, wall slide, step-up ≤ 0.35 m, no ground steeper than 40°, a 0.4 m ground snap, and sub-moves of half a radius, so nothing tunnels. `web/src/world.ts` verifies `collision.glb` like the render GLBs and builds the BVH. A click on walkable ground enters walk mode; a click on the sky stays in orbit. The synthetic web fixture gains `collision.glb`.
  - Vitest: every TEST_STRATEGY controller case, plus wall slide, a 55 m/s fall onto a zero-thickness roof from 24 heights, and a capsule sunk through a floor. Removing each guard in turn failed at least one case.
  - Real bake (dev server, the same `step` and collider): 60 runs into building walls and 32 into the fence, 10 s at run speed each, 0 crossings of a collision triangle; the owner got a before/after wall screenshot. BVH build 35.1–44.0 ms (173,230 triangles, production build, headless Chromium); time to playable 1246–1324 ms at 50 Mbit/s; `step` p95 0.40–0.50 ms in dev.
  - `make verify` exits 0: pytest 89 passed, Ruff clean, Vitest 53 passed, Playwright 11 passed.
  - Node-vs-browser agreement, then not covered, was measured in M9. Review notes left as they are: grounded wall slides also run the climb probe each step (inside the measured step p95); a capsule axis lying exactly in a vertical triangle's plane is pushed out to an arbitrary side.
- **M9 is done.** PR #23 was squash-merged into `main` as `d651c5f` on 2026-12-22, after CI passed (`python`, `web`) and two independent reviews. The first found no blocking bug and 5 minor notes; one was fixed in the PR (an old `navcheck.json` without `gameplay` raised a bare `KeyError`; now a stale-file error, with a regression test that failed first). The re-review found none. Measured on 2026-12-22 on one Mac (Apple M4 Pro):
  - Contract: `manifest.json` schema 1.1.0 gains an optional `gameplay` block: spawn (the navcheck start, in parking lot way 231384816) and goal (K/CITE entrance node 10223122908) from `navcheck.json`, each carved passage's centreline and width, and the `agent.json` route acceptance. `web/src/contracts.ts` checks it; `web/` reads nothing from `pipeline/`.
  - `web/src/route.ts`: `spawnState`, `replay` (feet after every `step`) and `scoreRoute`: capsule overlap via the BVH, plan clearance to the fence, endpoint, step length and passage traversal. The page spawns at `gameplay.spawn` and replays `?replay=<same-origin JSON>`.
  - Recording `web/e2e/route.json`: 3,902 steps, 193.60 m, endpoint 0.243 m (limit 1 m), max overlap 3.3e-15 m, fence clearance 12.08 m, 0 m in buildings or construction, passage way 1227543906 traversed. Vitest (Node) and Playwright (Chromium) give the same score; 67 checkpoints agree within 4.99e-7 m (limit 1 mm).
  - CI: `make slice` bakes the committed navslice fixture (852 KB, geometry byte-identical to the real bake) in 6 s with no download; the Playwright `slice` project replays the route on it.
  - Real bake, `make -C pipeline fetch process bake navcheck` exit 0 (11 pins `ok`, G1–G8 pass, manifest `374f0dbfba5f6205`): Vitest and Playwright route tests pass with the same score; the owner got the screenshot at the goal.
  - `make verify` exits 0: pytest 96 passed, Ruff clean, Vitest 72 passed, Playwright 14 passed.
  - Review notes left as they are: the score does not require a passage (as `check_path`); a way crossing one footprint twice would list its passage twice; `npm run e2e` needs `make slice` first (documented).
- **M10 is done.** PR #25 was squash-merged into `main` as `c00240b` on 2026-12-22, after CI passed (`python`, `web`) and independent reviews. The reviews found no blocking bug; the weak guards they named were closed in the PR with tests that fail when the guard is removed (inclusive 2 m radius, the contrast helper on known pairs, Escape on the completion card keeping walk mode). Measured on 2026-12-22 on one Mac (Apple M4 Pro):
  - Contract: `manifest.json` schema 1.2.0 adds an optional `gameplay.arrival_m` (2.0 m, `pipeline/manifest.py` `ARRIVAL_M`). `isManifest` now also checks `sources` (id, non-empty licence, https url, sha256). The `hrdem` licence names NRCan HRDEM and the TRCA-GTA 2023 lidar under OGL-Canada.
  - `web/src/objective.ts`: `play` wraps `step`, counts steps and latches `arrived_step` the first step the feet are within `arrival_m` of the goal (3D, inclusive), inside the fixed step; no clock or DOM (D-20). `web/src/hud.ts` shows the distance, opens the completion card (time from steps at 60 Hz) and the attribution dialog (every manifest source and licence), both native `<dialog>`s reachable by keyboard.
  - The M9 recording arrives at step 3,837 (1:03.95); the snapshot gains only `arrived_step`. Playwright asserts the distance, the card, the step count and time, the attribution list, keyboard paths and WCAG AA contrast, on the synthetic world and the navslice fixture (no download).
  - Real bake, `make -C pipeline fetch process bake navcheck` exit 0 (11 pins `ok`, manifest `c1b6444dacad3c25`, GLB hashes unchanged): Vitest and Playwright route tests pass with the same score; the owner got screenshots of the completion card and the attribution screen.
  - `make verify` exits 0 before the review fixes (pytest 98, Vitest 84, Playwright 15); after them Vitest 85 and the Chromium project 13 passed locally, and CI ran the full gate on the merged head.
  - Known gaps, left as they are: a click on the orbit view still stands the player anywhere (the M7/M8 debug orbit), so a player can teleport near the goal; the time keeps counting from the spawn, but that arrival is not walked. WebKit E2E is not run (M12).
- **M11 is merged; its acceptance was waived for `v0.1.0` (2026-12-31), not passed.** PR #27 was squash-merged into `main` as `64bcd1b` on 2026-12-22, after CI passed (`python`, `web`) and independent reviews of each fix. The acceptance, `web/perf_report.json` from the reference M1 MacBook Air, is not met: the committed report is from an Apple M4 Pro (`is_reference_device: false`). Measured on 2026-12-22 on that Mac:
  - Pipeline stage 9 `pipeline/trees.py` bakes 194 trees from the TRCA 2023 lidar canopy into `trees.bin` (heights 4.01–16.93 m, placement and ground checks pass); `collision.py` writes the fence-line hoarding as `hoarding.glb`. Both are `estimated` in the manifest; neither is in `collision.glb` (unchanged, `140991bb3824`).
  - `web/src/environment.ts`: a sun (azimuth 160°, elevation 60°) with one 2048² shadow map re-rendered only when its box moves a 9.4 m step, the Preetham sky drawn once into a cube map, fog, and the trees as 3 instanced models. Rendering only; the M9 route and the M10 arrival are unchanged (3,902 steps, endpoint 0.243 m, arrival step 3,837).
  - `npm run perf` (ANGLE Metal on the M4 Pro GPU, 1440×900, DPR 2, 3 replays of the M9 route on the real bake): frame p95 and p99 16.67 ms, 25 draw calls, 218,625 triangles, 21.2 MB GPU, 18.2 MB heap, world 6.8 MB, JS 193 KB gz; all within budget on that device. Meshopt stays deferred (D-17).
  - CI fixes in the PR: the route test's replay steps 60 steps per rendered frame instead of the real clock, and a walker standing still draws nothing (as the orbit view), so CI's software renderer no longer decides pass or fail. CI route test 24.2 s (was 100 s on `main`).
  - Real bake, `make -C pipeline fetch process bake navcheck` exit 0 (manifest `c63de3bee49d86ed`); `make verify` exits 0 (pytest 102, Vitest 90, Playwright 17). The owner got screenshots of the sky, sun shadows and trees.
  - Known gap: the walk E2E test reads its "walk" screenshot right after `data-mode` turns `walk`, before the first walk frame is guaranteed drawn (a race found in review, older than M11).
- **M12 is done (2026-12-31), with the M1 report waived.** PR #29 was squash-merged into `main` as `8b15d1d` on 2026-12-22, after CI passed (`python`, `web`) and an independent review (two doc findings on the playtest rule, fixed). Measured on 2026-12-22 on one Mac (Apple M4 Pro):
  - `web/budget.ts` fails every `vite build` over 1,000,000 B of gzipped JS or 15,000,000 B of world. Real bake: 192,981 B and 6,799,287 B (uncompressed).
  - WebKit (Playwright, not Safari): 19 tests × 5 repeats passed; the route tests also pass on the real bake.
  - Fixed: keys aimed at a closed dialog's button were ignored (WebKit can leave focus there), so walking and Escape died after Credits; `data-mode=walk` was set before the first walk frame was drawn (the gap noted under M11). The HUD gained a controls line.
  - `make -C pipeline fetch process bake navcheck` exit 0 (manifest `c63de3bee49d86ed`, path 193.87 m, endpoint 0.35 m); `make verify` exit 0 (pytest 102, Vitest 93, Playwright 19).
  - **The two checks that need people and hardware (2026-12-31):** the owner reports that 3 testers reached CITE unaided in < 5 min, without times for each; the owner waived `npm run perf` on an M1 MacBook Air, which has never been run. Steps: [TEST_STRATEGY](../docs/TEST_STRATEGY.md), "Release checks only a person can do". The public alpha went live on 2026-12-26 without them (Phase 5.2, below).
- Phases 1, 2, 2.5 and 3 (architecture) are complete. The browser shows the world (M6) and walks it on the fixed-step loop (M7) with the capsule controller against `collision.glb` (M8), from the baked spawn to the K/CITE entrance on a recorded route (M9), with a distance readout, an arrival card timed in simulation steps, and an attribution screen (M10), in a lit scene with sky, shadows, trees and hoarding (M11).
- **Engineering docs are in [../docs/](../docs/).** Start with [ARCHITECTURE.md](../docs/ARCHITECTURE.md) and [IMPLEMENTATION_PLAN.md](../docs/IMPLEMENTATION_PLAN.md) (M0–M12). Decisions D-01 to D-31 are in [DECISIONS.md](../docs/DECISIONS.md).
- Stack: TypeScript strict, Vite, three.js 0.188 and three-mesh-bvh at runtime. Recast offline only, until AI. Python + uv pipeline.
- Phase 3 navmesh findings (`validation/results/navcheck.json`, now `make -C pipeline navcheck`):

  | Variant | Path | Endpoint error | Construction crossed | Result |
  |---|---|---|---|---|
  | Baseline | 255.03 m | 0.96 m | **80.59 m** | Fail |
  | Fence, no passage | Reported `success=true` | **125.43 m** | — | Partial, rejected |
  | Player-sized agent, tagged passage carved, fence | **193.80 m** | **0.59 m** | 0 m (0 m in buildings) | **Pass** |

  The reviewer's 3 m opening with a 0.6 m agent stays blocked in our geometry, so their 205.35 m was not reproduced. The cause is inferred as a narrow gap (U). The OSM reference route is unchanged after access and construction filtering: 223.07 m, step-free.
- Downloads live in `data/raw/` and derived data in `data/processed/`. The root `.gitignore` excludes all of `data/`. `make -C pipeline preview` now writes `CAMPUS_PREVIEW.html` to `data/processed/`; the copy in `research/` is an older, untracked local file.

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
| [validation/](validation/) | 2–3 | Evidence only (`results/`). The code now lives in [../pipeline/](../pipeline/). |

**Phase 4, the player's character (2026-12-24; D-35, D-36; merged as [PR 41](https://github.com/Bruce1508/senecaSimulator/pull/41)).** An avatar sculpted in code, with a head baked from MakeHuman's CC0 mesh (approved by the owner on 2026-12-24), 18 categories and 83 options, a creator panel with a live preview, planted-foot animation, and a third-person camera beside the first-person one (V or the wheel). Physics and collision are unchanged; a jump (Space) is new. On 2026-12-24 the owner raised the walk to 2.0 m/s and the run to 8.0 m/s, and the route was recorded again for them. Figures in [PERFORMANCE_BUDGET](../docs/PERFORMANCE_BUDGET.md). All 10 findings of the technical review are fixed. No independent visual review has passed the character as a whole. The last one, after the hair and the running jump were reworked, failed both again (cap-like hairlines, a moulded look to every style, a flight that still reads as one split); earlier ones passed the camera and, narrowly, the difference between the three faces, and failed the faces (hollow cheeks on Defined), the body and clothes, the options and the motion. The owner decided on 2026-12-24 to keep this version with those defects and to stop the visual work. Building the character takes about 6 s on an M4 Pro; the M1 is not measured. Previews, videos and findings: `data/phase4_character_review.zip` (local, not in Git).
- **Open:** the owner's review of that package, the M1 check, and Safari itself.
- **Not included:** other players. The state they would need exists already: `Motion` (feet, yaw, pitch, grounded) and the appearance code, about 20 characters.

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
| The Toronto Tree, Sidewalk and Parking layers are OGL-Toronto (checked 2026-12-22, `pipeline/sources.json`); the tree layer is still used for validation only | The City publishes each as an Open Data package |
| Google 3D Tiles and the Sketchfab mesh are excluded | Terms or licence |
| The first prototype is the K/CITE slice | VALIDATION §8 |

## Questions for the owner

1. **Delivery:** browser, desktop, or both? Which are the weakest target devices?
2. **Survival framing:** what are the threat and the goal? (R-13)
3. **Seneca permission** for the name, interiors and logos? (R-06, R-07) Answered 2026-12-23: the owner asked the college and reports full permission; no written copy is in the repo.
4. **Site visit, which settles 3 open items:**
   - the pass-throughs under 1068689376 and the Residence podium;
   - the HWC hoarding line;
   - the 7,273 m² Massing-only structure north of the Residence.
5. **Construction state:** show today's fenced site, or the finished HWC from published facts?

**CITE ground review fixes (2026-12-22, merged as #32).** D-22's validation claims corrected; the walk follows the paving that carries OSM's route, 224.18 m with 0 m on lawn or planting (D-23); false trees removed; curbs, walls and stairs solid; `ground.glb` quantized and shrubs instanced. World `9be33ff240a96779`. Stairs have equal risers from the foot up, meet the paving at both ends within 5 cm and can all be climbed. Open: a constant offset of about 0.9 m north–south between the lidar's stairs and the orthophoto's, cause not proven; the M1 perf report, and the retaining wall south of the spawn that the 1 m lidar draws as a slope.

**Environment of the whole slice (2026-12-23, merged as #34; D-25 to D-31).** Ground, plants, campus objects and surroundings everywhere a player can go. World `b0354ef09475e4cf`, 14,407,952 bytes; route 223.48 m; every bake check, every part of `make verify` (run one by one) and WebKit pass; figures in [PERFORMANCE_BUDGET](../docs/PERFORMANCE_BUDGET.md). Two independent reviews and one re-review; their findings are fixed; the last round of fixes (low walls, kerbs at crossings, the tree belt along Finch) has tests, was inspected and was read again before the merge; `props_models.py`, `plantart.ts` and most of `plants.ts` were not part of that last reading.
- **Estimated or inferred, to check on site:** the flight layout of CITE's south stair; the north pavilion's setback, columns and red room (± 0.5–0.7 m); deck-stair rails; `wayfinder-2`, `sign_round-2`, picnic tables 5–8, planters 1–3, bin 8, both red frames; what the plates of signs say; fittings of the farm container and the tank; tree species; widths of the roads that the kerbs past the slice follow.
- **Left out because no source settles it:** an unidentified light-blue object at (−117, −2), the repair station, banners on the parking lights, the designs of two flags, a third-party mural, Odeyto's cedars (absent on the 2025 orthophoto).
- **Known cosmetic limits:** a faint line at sill height on some walls within 2 m; slightly serrated shadow edges under sills; one tree hides the letters from some points on Finch.

**Graphics 3.0 and 3A (2026-12-23; D-32 to D-34).** Done: [spec](../docs/superpowers/specs/2026-12-23-graphics-phase3-design.md), [plan](../docs/superpowers/plans/2026-12-23-graphics-3.0-3A.md); figures in [PERFORMANCE_BUDGET](../docs/PERFORMANCE_BUDGET.md). Open: the owner's review of `data/shots/baseline` against `data/shots/3a`, the M1 check, and one missed target: time to playable grew by 0.6 s, not 0.3 s, in a software renderer (0.02 s on the M4 Pro GPU). Left to 3B as planned: shade under soffits is too bright and glass is flat. **3B, 3C and 3D are not started.**

**Phase 5, movement (2026-12-24; D-37 to D-39; branch `phase5-movement`).** Momentum, a jog (R), a held jump with a buffer and late jumps, a crouch (X), and vaults and climbs over obstacles of 0.36–1.30 m found in the collision mesh; poses for all of them; stairs smoothed out of the view; a third-person camera that ignores posts and sees through leaves. Rules in [ARCHITECTURE](../docs/ARCHITECTURE.md) §6, cases in [TEST_STRATEGY](../docs/TEST_STRATEGY.md), figures in [PERFORMANCE_BUDGET](../docs/PERFORMANCE_BUDGET.md). The bake is unchanged; the route was recorded again.
- **Checked 2026-12-24 on an M4 Pro:** `make verify` exit 0 (325 Vitest, 33 Playwright, 242 pytest); before the review's fixes, which leave `sim.ts`, `capsule.ts` and `traverse.ts` alone, 36,000 random steps on the real `collision.glb` with no overlap, no sticking, no fence crossing, longest step 1.0 ms (a one-off script, not in the repo).
- **Open:** the same M1 check and playtest as before. Nobody but the agent has played it, on film frame by frame and with scripted keys.
- **Known limits:** at the very end of a wall the third-person camera can come within millimetres of it, or settle where the wall's end hides the player, at a few angles (4 of 35 tried for a 0.1 m wall 1.5 m behind the right shoulder), exactly as in Phase 4; now and then a clump of leaves beside the opened crown crosses the player for a moment; a player who runs off a roof lands and staggers but takes no harm.

**Phase 5.1, Safari's startup (2026-12-24; D-40; branch `phase5.1-safari-perf`).** The walk and the character are there sooner, and the character's arrival no longer freezes the page for 0.2 s; nothing drawn or simulated changed. Figures in [PERFORMANCE_BUDGET](../docs/PERFORMANCE_BUDGET.md), "Startup and arrival".
- **Checked 2026-12-24 on an M4 Pro:** `npm run verify` exit 0 (335 Vitest, 36 Playwright; the review's fixes, which draw nothing differently, add 3 and 1), `make verify-py` (242 pytest), `npm run e2e:webkit` (21), `npm run perf`; 22 Safari captures equal to `cbdf7fe` in every pixel.
- **Open:** the M1 check; a 120 Hz Safari window; one cluster of 110 to 155 ms gaps in a five-minute run, cause unknown.

**Phase 5.2, public alpha (2026-12-25; D-41, D-42).** `npm --prefix web run release:verify` packages the approved bake into `web/dist-release/`, the one folder to upload, and checks that folder in Chrome and WebKit; the steps to put it online and take it back are in [RELEASE](../docs/RELEASE.md). The public page has a title, a pause menu, an arrival card, a message with a retry for each failure, and a page for phones. Its look and flow were redone the same day (D-42): one dark board under the red K of the campus marker, first steps that leave once used, and the character changed from the title or the pause menu. What is drawn, the world and the steps are unchanged; the shaders of glasses now compile with the rest of the character, because the first pair put on used to stop the page. Released 2026-12-26 (below). The evidence and the LinkedIn draft are in `data/release/5.2/`, which is not in Git; the UI review is in its `ui-review/`. The draft and its pictures show the page before D-42.
- **The third-person view follows the player (2026-12-25, D-43).** Packaged again with it: `release:verify` passes, 62 Playwright tests in Chrome and WebKit. The owner played that package by hand in Safari and found no problem.
- **Waived by the owner for the public alpha only (2026-12-25), not passed:** the M1 check and the three-player test. For `v0.1.0` see M12 above.
- **Released 2026-12-26**, each step approved by the owner: package `7d512cab` is production on the Cloudflare Pages project `seneca-simulator`, at https://playseneca.online, `www.` and `seneca-simulator.pages.dev`. Checked there: 25/25 files identical; 52 of 64 browser tests pass, the other 12 only on the Web Analytics script Cloudflare injects on the domain, which the policy blocks. **Open:** turning that off (owner), LinkedIn Post Inspector (needs the owner's sign-in), a real phone and the post.

**Phase 6A, accounts (2026-12-30; D-44 to D-47; merged as #47).** Optional sign-in with Google keeps one character per account: the server in `api/`, the game's side in `web/src/account/`, the pages `/signin/` and `/privacy/`. `web/release/site.json` names the production server with `entry` on, so a page packaged from here offers sign-in; with it off, `/signin/` still lets people sign in, sign out and delete. How it works, its settings, going live and taking it back: [AUTH](../docs/AUTH.md); figures in [PERFORMANCE_BUDGET](../docs/PERFORMANCE_BUDGET.md).
- **Checked 2026-12-30 on an M4 Pro, against a pretend provider and a local MongoDB only:** `make verify-api` (36 tests), `make verify-py` (242 pytest), 423 Vitest, 89 Playwright tests of the guest's game in Chromium and WebKit, 67 with accounts on (18 in each of the two browsers for accounts, 31 for the guest), and in a throwaway copy `release:verify` (64). `release:preflight` refuses, as it should: the gates on record are about the package before. Requests of the tests' own through the local proxy now and then ended in `ECONNRESET` (1 in 3,802 under load, and once in CI): Playwright's end closed the connection during the TLS handshake, before the server had a request. They go straight to the server now (0 in 39,749). With the Mac's screen locked, WebKit takes no clicks and its tests fail.
- **Staging, 2026-12-31**, with real Google accounts, from the server's log: sign-in in Chrome and Safari, two saves, deletion after the second check, sign-in after it, sign-out, a sign-in left halfway. **Not proven, and the owner chose to go on:** a conflict between two places, a blocked tab, a second computer.
- **Production, 2026-12-31**, each step approved by the owner: the server at `https://api.playseneca.online` (Render, Virginia), its own Atlas database and Google client. Checked: `/healthz` 200, `http` goes to `https`, a forged `X-Forwarded-For` is ignored with `TRUST_PROXY_HOPS=2`, a sign-in leads to Google with the right client and return address, another origin gets 403, Render's own certificate is issued. The page with `entry` on (package `d3b7c204`, Pages deployment `cf37b908`; to go back, `9287e7db`, the same page with `entry` off) is live: a guest's page asks the account server for nothing, and a signed-in owner sees the account in the game; there too 52 of 64 browser tests pass, the other 12 only on the script Cloudflare injects. Google's consent screen is published, and a real account signed in at `/signin/`.
- **Phase 6A.1 (live 2027-01-01; #51, package `44df989b`, Pages deployment `6ace818c`; to go back, `cf37b908`):** edits that crossed between accounts and the guest, nicknames reported wrongly, and `www.` without accounts are fixed in the code; results and what the owner has to do, first a try with a real account on the live page: [PHASE_6A_1_AUDIT](../docs/PHASE_6A_1_AUDIT.md). All 64 browser tests pass on the live page.
- **Never tried in production:** saving a character from the live game; the owner skipped it on 2026-12-31. It was tried on staging.
- **Open, with the owner's approval:** Google's check of the branding, until which players see `playseneca.online` instead of the game's name.
- **Known limits:** the second check before a deletion proves the same Google account, not that a password was typed; an unsaved look lasts only as long as its tab.

## Next steps, in order

1. **Order: N-06 (done) → M2 (done) → M3 (done) → N-01–N-04 (done) → M4 (done) → M5 (done) → M6 (done) → M7 (done) → M8 (done) → M9 (done) → M10 (done) → M11 (merged) → M12 (done).** `v0.1.0` is tagged. Next action: the owner's choice; nothing is scheduled.
2. Questions 2 and 5 can wait until after the slice. Question 1 is answered: browser, Apple Silicon first.
3. Site survey day (question 4) before M11. Re-bake.
4. Only then: façades, interiors (question 3) and the survival loop.

## Not verified

- `terrain.glb` loads in three.js (M6) but has no normals, so `GLTFLoader` shades it flat; it is not simplified or meshopt-compressed (stage 11). Safari itself has not been tried (Playwright WebKit has).
- The lidar flight date (only the TIFF tag says 2023-05-11).
- The HWC footprint (only published totals exist).
- What the 7,273 m² Massing-only structure is.
- The StingDome season.
- Whether the pass-throughs are covered (inferred from lidar roofs).
- Device performance: the timings come from one Mac run.
- The licence of OSM2World. GitHub's licence field says MIT; confirm it before any use.
- `analyze.py`, `crossval.py` and `conflicts.py` print Shapely 2.2 `shapely.ops.transform` deprecation warnings. Behaviour is unaffected; migrate them when those stages are rewritten for the bake.
- `research/validation/experiments/node_modules/` and `.venv-validation/` are leftover local folders (ignored by Git) and can be deleted.
