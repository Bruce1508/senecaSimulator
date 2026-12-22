# Test strategy

The rule: a measured claim or a fixed bug leaves an automated check. Each failure message names the fix.

| Layer | Tool | Covers | Runs in |
|---|---|---|---|
| Pipeline geometry | pytest | Holes and relations, conflict classes, passage carving, fence, frame round-trip, G1–G8, tree placement | CI (`make test`) |
| Navigation | pytest + Node Recast (`make navcheck`) | Complete path; endpoint ≤ 1 m; 0 m in construction; 0 m in solid buildings; agent ≥ player dimensions | CI, on every bake |
| Contracts | pytest (JSON Schema) + Vitest (type guard) | The same `manifest.example.json` fixture passes both; an unknown major version is refused | CI |
| Runtime units | Vitest | Fixed-step accumulator (at most 5 steps, excess dropped), interpolation between the last two states, per-step input sampling, replay determinism (M7); controller on synthetic meshes (below), world-frame formula | CI |
| End-to-end | Playwright (Chromium headless, WebKit locally) | Loads the synthetic world `contracts/fixtures/synthetic/` with 0 console errors, playable ≤ 5 s at 50 Mbit/s, screenshot uploaded by CI; refuses schema major 2, a foreign frame and an edited GLB with a visible error (M6); a click on the ground enters walk mode at the player's eye, W moves it, Escape returns to orbit, and an orbit drag or a click on the sky stays in orbit (M7, M8); refuses an edited `collision.glb` and a manifest without a collision asset (M8); recorded input reaches the goal; never inside the fence or solids; attribution lists every manifest source; screenshot | CI (Chromium); WebKit before release |
| Performance | Playwright local script | [PERFORMANCE_BUDGET.md](PERFORMANCE_BUDGET.md) | Local M-series, at milestones |

## Controller cases (Vitest, synthetic geometry)

| Case | Expect |
|---|---|
| Step 0.35 m | Climbs |
| Step 0.40 m | Blocked |
| Ramp 40° | Walks |
| Ramp 45° | Slides back |
| Corridor 0.62 m wide | Passes (capsule 0.60 m) |
| Corridor 0.58 m wide | Blocked |
| Slab at 1.80 m | Walks under |
| Slab at 1.70 m | Blocked |
| Fence 2.5 m | Never crossed by a 10 s push at run speed |
| Drop 0.3 m while walking | Stays grounded (snap) |
| Wall at 45° to the heading | Slides along it |
| Fall at 55 m/s onto a zero-thickness roof | Stops on it, from 24 start heights |

The cases live in `web/src/sim.test.ts`, on meshes built by `web/src/testworld.ts`. Each guard has been removed in turn (step limit, slope limit, wall push, sub-moves, wedge refusal, ground snap, step lookahead) and each removal failed at least one case.

## Navigation regressions (in `pipeline/tests/test_navscene.py` and `test_navcheck.py`)
- A path made only of the goal point, or starting near the goal, is rejected; a path needs 2 distinct points and must start within `start_error_m` of spawn (N-01).
- A centreline 0.1 m from a wall, or 0.1 m outside the fence, is rejected: the player capsule is scored, not the centreline; one 0.35 m from a wall passes (N-02, N-03). The goal is placed one radius off the wall and is not exempt.
- The slice regression runs `make fixture-inputs bake navcheck` in the same pytest run: it bakes `collision.glb` from the committed clipped fixture `pipeline/tests/fixtures/navslice/` (858 KB) and runs Recast on it, then compares the input hashes `navcheck.json` records (OSM, `crossval.json`, HRDEM window, `agent.json`, `collision.glb`). An OSM, `crossval.json`, HRDEM window or `agent.json` changed after the build, a `collision.glb` baked from other inputs, or a missing or edited fixture, scene, path or GLB fails; nothing skips (N-04).
- A partial path that Recast reports as `success=true` is rejected (synthetic case; the research variant C ended 125 m from the goal).
- A path through construction is rejected: baked without carved passages and without the fence, the slice path crosses 82.2 m of the site and navcheck exits 1.
- A path through a solid building is rejected (synthetic case).
- The navmesh agent is never narrower, lower or a better climber than the player.
- The slice path passes and uses the carved tagged passage (variant D).

## Determinism
- The simulation is a pure `step()` driven by recorded input frames (JSON).
- The same recording must give the same final position within 1 mm, in Node and in the browser. In Node (Vitest, M7) two replays, a replay after a JSON round trip, and replays through the loop at constant and jittered frame times all give bit-identical states on that engine (`Math.sin`/`cos` last bits may differ between engines, hence the 1 mm tolerance across them), and `step` fails the test if it reads `Math.random`, `Date.now` or `performance.now`.
- This is the basis of the end-to-end route test and of future AI tests.
