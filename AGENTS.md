# Seneca Simulator: agent instructions

Canonical instructions for every coding agent (Claude Code loads them through `CLAUDE.md`). Keep this file under 100 lines: link to `docs/` instead of copying it.

## Context, in reading order
1. [research/HANDOFF.md](research/HANDOFF.md): current status and the next action.
2. [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md): milestones M0–M12 and the open scheduled fixes N-01–N-04.
3. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DECISIONS.md](docs/DECISIONS.md): read these before changing structure.
4. The doc for the area you touch: [AUTH](docs/AUTH.md), [DATA_PIPELINE](docs/DATA_PIPELINE.md), [ASSET_CONTRACTS](docs/ASSET_CONTRACTS.md), [TEST_STRATEGY](docs/TEST_STRATEGY.md), [PERFORMANCE_BUDGET](docs/PERFORMANCE_BUDGET.md).
5. Before editing under `web/` or `pipeline/`, read that directory's `AGENTS.md`.

## Layout
| Path | Owns |
|---|---|
| `web/` | Browser runtime: TypeScript strict, Vite, Vitest, Playwright, Biome |
| `api/` | The optional account server: TypeScript, Express, MongoDB, `node --test` ([AUTH](docs/AUTH.md)). Runs in production; `web/release/site.json` decides whether the game offers sign-in |
| `pipeline/` | Offline bake: Python 3.13, uv, pytest, Ruff. Fetch, frame, OSM geometry, conflicts, cross-validation, navcheck. |
| `research/` | Phase 1–3 reports and evidence (`validation/results/`). Read-only: correct facts only; never refactor or restyle it. |
| `docs/` | Engineering docs. Update the doc whose claim your change alters. |
| `data/` | Local only: `raw/` downloads and `processed/` output. Never in Git. |

## Commands (from the repo root)
| Command | Does |
|---|---|
| `make install` | `npm ci` in web and api, Playwright Chromium, `uv sync --locked` in pipeline |
| `make verify` | **The completion gate.** Runs `verify-web`, `verify-api` and `verify-py`. CI runs the same targets. |
| `make verify-web` | `make slice`, then typecheck, Biome lint and format check, Vitest, production build, Playwright (synthetic world and the route test) |
| `make slice` | Bakes the committed navslice fixture into `data/slice/` (6 s, no download): the world the route tests walk (M9) |
| `make verify-api` | Type check, Biome and the account server's tests against a real MongoDB (downloaded once) and a pretend provider |
| `npm --prefix web run e2e:accounts` | The page with accounts on, against that server over local HTTPS, in Chromium and WebKit; then the guest tests on the same build |
| `make verify-py` | Ruff lint and format check, then pytest, in `pipeline/` (no GIS downloads) |
| `npm --prefix web run release:verify` | Packages the public page into `web/dist-release/` and checks it; needs the real bake, publishes nothing ([RELEASE](docs/RELEASE.md)) |
| `npm --prefix web run dev` | Dev server with an orbit view of the real bake in `data/processed/k_cite/` (after `make -C pipeline … navcheck`); the build and E2E use the synthetic world in `contracts/fixtures/synthetic/` |
| `make -C pipeline fetch process bake navcheck` | Hash-verified data, cross-validation, the bake (terrain, buildings, collision), Recast on `collision.glb`. It needs `data/raw/` and network, so it runs locally only. |

## Boundaries
- `web/` never runs GIS code and never imports from `pipeline/`. `pipeline/` never imports browser code. They meet only through versioned files: `manifest.json` + GLBs ([ASSET_CONTRACTS](docs/ASSET_CONTRACTS.md)), and `agent.json`. This holds for type-only imports too.
- `web/` and `api/` import nothing from each other: they meet over HTTP and in `contracts/avatar/codec.v1.json`. A guest's game never waits for `api/`, and secrets exist only there.
- Out of scope until planned: multiplayer, any backend beyond the accounts of D-44, passwords, ECS, physics engine, runtime navmesh (see DECISIONS).
- Dependencies use exact versions and committed lockfiles (`web/package-lock.json`, `pipeline/uv.lock`). A new dependency needs a reason in the PR; an architectural one also needs a DECISIONS entry.

## Coordinates, units, simulation
- Bake frame **EPSG:2952**, vertical **CGVD2013**. Never bake in EPSG:3979 (the lidar grid: scale 1.0234, 14.1° rotation) or EPSG:3857.
- World origin E 317000, N 4850700, H 160 m. `world = (E − 317000, H − 160, −(N − 4850700))`.
- Runtime axes (three.js): X = east, Y = up, Z = south. A pipeline plan-view point `(x, y)` maps to runtime `(x, ·, −y)`.
- SI units: metres, seconds, m/s, m/s². Angles are degrees in JSON configs and radians in runtime math.
- Player and agent dimensions come only from `agent.json` (radius 0.30, height 1.75, eye 1.62, step 0.35, slope 40°). Never hard-code them.
- Simulation: fixed 60 Hz step, accumulator with at most 5 steps per frame, interpolated rendering. `step(state, input, dt, world)` is pure and deterministic: no clock, randomness or DOM inside it.

## Working rules
1. **Inspect first.** Read the code you will change, its callers and its tests. Reuse what exists.
2. **Smallest complete change.** No unrelated refactors, renames or reformatting, and no speculative abstractions, options or config.
3. **Preserve user changes.** Check `git status` and `git diff` before editing. Never revert or overwrite work you did not make. Never force-push or rewrite history.
4. **Bug fix = regression test.** It must fail before the fix and pass after. Its message names the cause.
5. **Never weaken an acceptance threshold** (`agent.json` acceptance, budgets, G-checks) to make a test pass. Fix the cause or report it.
6. **Evidence before "done".** Quote the command you ran and its result: exit code, test counts, screenshot path. Name anything you did not run. Never claim an unrun check passed.
7. **Measured vs target.** Label every number as measured (with command, date and device) or as a target or estimate. PERFORMANCE_BUDGET values are targets until a perf report measures them.
8. **Owner approval required** before you commit, push, create a remote, deploy or publish.
9. Comments explain *why* only. No TODOs, and no markdown files nobody asked for.

## Data and Git hygiene
- Raw data lives in `data/raw/`, hash-pinned in `pipeline/sources.json`; derived data lives in `data/processed/`. Baked worlds (`world/`, `*.glb`) and generated previews stay out of Git.
- CI never downloads GIS datasets. Tests use synthetic geometry or small committed fixtures (< 1 MB, with a licence that allows it).
- Downloaded files are untrusted:
  - give each download its own directory, with scripts kept elsewhere;
  - run Python with `-I`;
  - parse OSM XML with `defusedxml`;
  - pass paths as arguments.
- No secrets in the repo. `.env*` is ignored.

## Common failure modes
- Recast can report `success=true` for a partial path, so always score the path (`navscene.check_path`). Its known gaps are N-01–N-03 in the plan.
- A navmesh agent narrower or lower than the player passes nav checks where the player cannot fit.
- Mixing EPSG:3979 or 3857 into the 2952 frame causes about 2.3 % scale error and 14° of rotation. Mixing CGVD28 into CGVD2013 causes a 0.383 m vertical offset.
- A committed result JSON used as a test input goes stale silently (N-04). Regenerate it before trusting it.
- OSM lon/lat is WGS84. Convert only through `frame.lonlat_to_bake`, which applies the WGS84 → NAD83(CSRS) shift (0.99 m on campus); a hand-built projection silently skips it.
- Convert CGVD28 heights only through `frame.cgvd28_to_cgvd2013` with the grids `fetch` pins. A plain `Transformer.from_crs` silently falls back to a zero-offset ballpark when the grids are missing, or reads unpinned grids from a PROJ cache.
- If `npm` reports EPERM on `~/.npm` in a sandbox, set `NPM_CONFIG_CACHE` to a writable directory. For uv, set `UV_CACHE_DIR`.
