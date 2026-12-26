# Test strategy

The rule: a measured claim or a fixed bug leaves an automated check. Each failure message names the fix.

| Layer | Tool | Covers | Runs in |
|---|---|---|---|
| Pipeline geometry | pytest | Holes and relations, conflict classes, passage carving, fence, hoarding = fence, frame round-trip, G1–G8, tree detection (an open crown kept, a crown in the site and a flat roof edge dropped) and placement (in a footprint, the site, outside the slice or off the terrain fails), campus objects (each placement check fails its own case) and their solids, surroundings (joins, classes, lanes) | CI (`make test`) |
| Navigation | pytest + Node Recast (`make navcheck`) | Walkway route and shortest path both complete, every leg to its via point; walkway route 0 m off the paving; endpoint ≤ 1 m; 0 m in construction; 0 m in solid buildings; agent ≥ player dimensions | CI, on every bake |
| Contracts | pytest (JSON Schema) + Vitest (type guard) | The same `manifest.example.json` fixture passes both; an unknown major version is refused | CI |
| Runtime units | Vitest | Fixed-step accumulator (at most 5 steps, excess dropped), interpolation between the last two states, per-step input sampling, replay determinism (M7); controller on synthetic meshes (below), world-frame formula; route scoring on synthetic meshes (each check fails its own case) and the slice route replayed in Node (M9); plants (determinism, triangle counts, crowns clear of a walker's head, levels of detail that add up to one), ground cover, the wear shader's hooks | CI |
| End-to-end | Playwright (Chromium headless; WebKit locally, `npm run e2e:webkit`) | Loads the synthetic world `contracts/fixtures/synthetic/` with 0 console errors, playable ≤ 5 s at 50 Mbit/s, screenshot uploaded by CI; refuses schema major 2, a foreign frame and an edited GLB with a visible error (M6); a click on the ground enters walk mode at the player's eye, W moves it, Escape returns to orbit, and an orbit drag or a click on the sky stays in orbit (M7, M8); refuses an edited `collision.glb` and a manifest without a collision asset (M8); refuses an edited `trees.bin` (M11); on the navslice fixture bake (`make slice`), the page starts at the spawn in walk mode, and the recorded spawn→goal input replayed through the page's loop ends within 1 m of the goal, 0 m in the fence or solids, through the passage, within 1 mm of Node's replay, with a screenshot at the goal (M9); the HUD shows the distance to the goal, the replay's completion card opens on Node's arrival step (≤ 2 m) with its time in steps, and the attribution screen, opened from the card and in game by keyboard and by click, lists every manifest source with its licence (ODbL, OGL-Canada for NRCan/TRCA lidar, CC0 on the synthetic world), all text at WCAG AA contrast (M10) | CI (Chromium); WebKit before release |
| Public page | Vitest: a small package passes `release/check.ts`, and twelve broken copies of it (no worker, one byte changed, HTML at an asset's address, an extra report, a link, a local path, …) and four wrong worlds are each refused for their own reason; every source has a credit; a rollback with a warm cache. Playwright, project `public`: the `--mode release` build around the slice, served with its host's headers by `release/serve.ts`: title, play, pause, restart, arrival, the character changed from the title and from the pause menu, first steps that leave once used, drag to look, dialogs, eight failures with a retry and no reload loop, a phone, no JavaScript, no storage, no clipboard, types and cache rules. This project draws nothing, because it tests the page and not the picture. `npm run release:smoke` runs the same tests, drawing, on the packaged real world in Chrome and WebKit, and walks the whole recorded route | D-41, [RELEASE.md](RELEASE.md) | CI; the smoke before a release |
| Download budget | `web/budget.ts` in every `vite build`; Vitest shows each limit failing | [PERFORMANCE_BUDGET.md](PERFORMANCE_BUDGET.md) | CI |
| Light | Playwright, project `light` (part of `npm run e2e`): a small scene lit by `environment` (`web/e2e/light/`), served from source by `vite` on port 4316 and never built, so the product carries no test hook. It reads pixels: a post must shade the ground, equally in the near map, where it blends into the far one and far into the far map; of posts added after the first frame, one near the view must shade it (the near map is used and redrawn) and one beyond must not (the far map is drawn once). Of the light from the sky: a grey cube in the shade of a wall is darker than in the sun, brighter on top than underneath and brighter towards the sun than away; a mirror aimed where the sun is shows no sun disc; in eight views of the sky alone, the disc's 3° left out, burnt-white pixels are counted; walls 1,000 m away, towards the sun and away, match the sky behind them, also when `EXT_color_buffer_float` is hidden, as on a GPU that draws only half floats; of the cube maps made at load, only the drawn sky and the prefiltered light stay allocated. A console error or a `THREE.` warning fails | Spread of the four shadows < 6 of 255; each below 0.75 of the lit ground; shade below 0.75 of lit; up over down by > 8 and sunward over leeward by > 4 of 255; mirror luminance < 249; ≤ 1 % of sky pixels ≥ 250 in every channel; wall and sky within 8 of 255 per channel | CI |
| Avatar | Vitest: appearances (every id survives its code; anything else is refused; blocked storage), meshes of five looks that between them wear every shape (finite, weights sum to 1 as floats and as bytes, under 80,000 triangles, **no hole seen by level rays from 24 sides**), six baked heads that differ, are symmetric, lie on the sculpted cranium and neck, and carry their painted lids and lips on their own edges, the shortest hair covering the skin round the ears, colour edges cut clean, planted feet that do not slide and hips that stay over them on level ground, stairs, slopes and sharp turns, a jump that tucks and lands in the knees or, at a run, keeps its legs moving through the air and lands on one foot, a crouched walk with planted feet, vaults and climbs that take no limb through the obstacle and jolt nothing, knees that never swing out sideways on stairs, a shirt print that stays on the front, the ground probe, the creator's poses, the builder making only the latest look asked for; the third-person camera (clear sight and near-plane room in a corner in 63 headings × 5 pitches, no jump in a switch or at a post run past). Playwright, project `avatar`, after `chromium` because building characters takes every core and those tests time the load: **every option of the creator is chosen and shown as chosen, and the last of each section is made** (every shape is made in Vitest), Done survives a reload, Cancel and Escape do not save, V and the wheel switch views, a failed build or arrival leaves the campus walkable; a second visit reuses the kept meshes and a damaged store is replaced; a visit with `?profile=1` saves a report that names no key and shows **no program compiled while drawing** | D-35, D-36 | CI |
| Performance | Playwright, `npm run perf` (`web/playwright.perf.config.ts`, never in `npm run e2e`): the M9 route replayed 3 times on the real bake at 1440×900, DPR 2, after a replay of its own for the screenshots, which stall the page, then eight fixed cameras (`web/e2e/stops.json`: spawn, south-wall, goal, north-west, mid-route, canopy, into-sun, glass), each timed on the GPU and saved as a PNG in `data/shots/<SHOTS>/`, so later changes compare like for like; writes `web/perf_report.json` with the device; fails on any budget breach | [PERFORMANCE_BUDGET.md](PERFORMANCE_BUDGET.md) | Local M-series, at milestones |

WebKit differs from Chromium in two places the tests allow for: macOS WebKit moves focus to buttons with Option+Tab (as Safari does), and only Chromium can throttle the network, so the WebKit load time is unthrottled and says nothing about the 50 Mbit/s budget. Playwright's WebKit is not Safari itself.

## Release checks only a person can do (M12)
Both are **open**. Do not tag `v0.1.0` until both pass, unless the owner says so.

Prepare, on the Mac that will be used: `make install`, then `make -C pipeline fetch process bake navcheck`.

1. **Performance, on the reference M1 MacBook Air** (M11's acceptance): plugged in, other apps closed, run `npm --prefix web run perf`. Commit `web/perf_report.json`; `device.is_reference_device` must be `true` and the command must exit 0.
2. **Playtest:** package the public page (`npm --prefix web run release:build`), serve it (`node release/serve.ts dist-release 4321` in `web/`), and open http://127.0.0.1:4321/ in Safari or Chrome. Use 3 people who have not seen the project. Say only "walk to the CITE building", then give no help. Reload the page for each person. Time each run with a stopwatch, from Play to the arrival card: a tester passes under 5:00. Do not use the card's time for this, because it stops in the menus. Record for each, with no names: browser, stopwatch time, where they got stuck.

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
| Key down, key up, turning about | Moves on the same step; at a run within 0.6 s; stops from it within 0.35 s and 1.1 m |
| Jump: tapped, held, early, late, in the air, under a ceiling | About half height; 0.59 m; happens on landing; happens up to 0.1 s late; never a second one; falls at once |
| Fall of 3 m | Staggers, and the stagger passes |
| Inner corners of 20–135°, an outer corner | Never sticks |
| Any input (24 seeded random runs among boxes, thin walls and ramps) | Never through a wall, out of the world, or at a speed nothing gave |
| Vault and climb, by height, depth, room above and ground behind | Only where the player fits and lands; never through the obstacle, a wall or the fence |
| The same recording at 30, 60, 120 and 144 Hz | Bit-identical end state |

The cases live in `web/src/sim.test.ts`, `web/src/traverse.test.ts` and `web/src/loop.test.ts`, on meshes built by `web/src/testworld.ts`. Each guard has been removed in turn (step limit, slope limit, wall push, sub-moves, wedge refusal, ground snap, step lookahead) and each removal failed at least one case.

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
- M9: `web/src/route.test.ts` replays `web/e2e/route.json` on the slice in Node and snapshots checkpoints every 60 steps (`web/e2e/route.node.json`, 1 µm rounding); `web/e2e/route.e2e.ts` replays it in Chromium through the page's loop and compares. Measured 2026-12-24 (Apple M4 Pro, Node 24.24, Playwright Chromium), on the route recorded for 2.0 and 8.0 m/s: 30 checkpoints at most 4.9e-7 m apart, the snapshot's rounding.
- The recording is itself a file snapshot: the route test regenerates it by steering along navcheck's Recast path and fails if it differs from the committed file. Re-record with `npx vitest run -u src/route.test.ts` after a deliberate change, twice (the first run writes the recording, the second its checkpoints), and read the new score.
- This is the basis of future AI tests.
