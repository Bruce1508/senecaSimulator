# Phase 3 graphics: design of 3.0 and 3A

Status: approved by the owner, 2026-12-23. No code exists for it yet. Sessions 3B–3D are outlined in §7 only; each gets its own spec.

## 1. Goal

Art direction: stylized realism, a Canadian autumn afternoon. Golden low sun, blue sky with white clouds, long tree shadows on the paths, shade that still reads as lit, glass that mirrors its surroundings. Vivid, not cartoonish, in a browser.

This spec covers:
- **3.0 Measure and free budget:** GPU time and full GPU memory in `npm run perf`, fixed camera stops, compressed render GLBs.
- **3A Light, shadow, sky:** sun position as one parameter, shadows over the whole slice, light from the sky, a sharper sky, fog that meets it.

Out of scope here: normal and roughness maps, AO, bloom, tone-mapping choice, reflection probes, falling leaves, quality tiers, day/night, weather.

Fixed by the approved plan: three 0.188.0 on WebGL2 (D-01), no WebGPU, no HDRI file, no TAA or SSR, MSAA stays, `collision.glb` is never touched (D-17).

## 2. Where we start

| Fact | Value | Source |
|---|---|---|
| GPU time, south-wall stop | p50 3.85 ms, p95 6.20 ms | Measured 2026-12-23, M4 Pro, 2160×1350, dev server, 30 forced frames. Indicative |
| Draw calls / shadow calls | 95 / 31 (budgets 150 / 60) | `perf_report.json`, M4 Pro, 2026-12-23 |
| Triangles | 1,034,144 (budget 1.5 M) | same |
| World | 14,407,952 B of 15,000,000 (96 %) | same |
| JS | 218,942 B gz of 1 MB | same |
| Time to playable | 3.27–3.46 s (budget 5 s) | same |
| GPU memory as counted | 41.9 MB of 268 MB (256 MiB) | same; textures, sky, PMREM and canvas are not counted |

The run speed is 6 m/s and the route re-recorded since PR #36 (`dbcdb2f`), after the figures above. 3.0 records a new baseline, so 3.0 and 3A are measured on the same walk.

No M1 figure exists. Nothing here may claim 60 FPS on an M1 until one is measured.

Visible faults this spec fixes: flat grey shade; shadows end 60 m from the box centre; grain at close shadow edges; sky burnt white near the horizon and blurred; fog of one colour in every direction. Flat glass and materials wait for 3B.

## 3. Session 3.0

### 3.1 GPU time
- `web/src/perf.ts` gains `gpuTimer(renderer)`: one `EXT_disjoint_timer_query_webgl2` `TIME_ELAPSED` query around each whole draw, the shadow pass included. Results are read in later frames, when available. A disjoint result is dropped.
- `PerfRun` gains `gpu_ms: (number | null)[]`, aligned with `calls`. It is all null where the extension is missing (Safari, Firefox); the report then says "not available", never 0.
- Timer queries cannot nest, so the shadow pass is not timed on its own. The report splits frames into those that redrew shadows (`shadow_calls > 0`) and those that did not, and gives p50 and p95 of each.
- GPU time has no pass/fail budget in 3.0. It is recorded as the baseline for 3A.

### 3.2 GPU memory
`gpuBytes` counts, as separate fields: geometry (each array once, so interleaved buffers are not counted per attribute), shadow maps, textures with their mips, cube and PMREM targets, and the canvas (4 colour and 4 depth samples per pixel, plus the resolved colour).

The 256 MiB budget now applies to the sum. This is stricter than today; the limit does not move. Today's scene, counted by `npm run perf` (2026-12-23, Apple M4 Pro, 2160×1350 canvas): 245.6 MB (234.2 MiB) of 268.4, of which geometry 25.1, shadow maps 33.6 (colour and depth), textures 56.8, textures drawn at load 25.1 and canvas 105.0.

### 3.3 Camera stops
`web/e2e/stops.json` holds eight named stops. `npm run perf` measures each one and saves a PNG of each to its test output. Coordinates are frozen when the first PR merges, so later shots compare like for like.

| Name | `x,y,z,yaw,pitch` | Shows |
|---|---|---|
| `spawn` | the manifest's spawn, facing the first leg of the route | first impression |
| `south-wall` | `62.87,15.85,191.59,0.2958,0.08` | the CITE façade; the existing perf stop |
| `goal` | `75.8,13.7,125,3.14,0.05` | entrance, soffit, near shade |
| `north-west` | `-120,16.37,-20,-2.3,0.03` | wide view over the car park, far shadows |
| `mid-route` | `20,13.5,30,2.4,0.02` | paths and trees |
| `canopy` | `-60,19.76,195,1.57,0.3` | under tree crowns (no point on the route has three overhead): leaf light, dappled shade |
| `into-sun` | `50,16.28,195,2.25,0.12` | facing the 3A sun along Finch Avenue, open horizon: sky clipping, fog towards the sun |
| `glass` | `16.2,18.59,171.2,1.43,0` | 4 m from the south glazing, at a flat angle: reflections, for 3B |

### 3.4 Compressed render GLBs (pipeline stage 11, compression half)
- New `pipeline/experiments/pack.mjs` writes `<id>.meshopt.glb` beside each render GLB the manifest lists, using `@gltf-transform/core`, `/extensions`, `/functions` 4.5.1 and `meshoptimizer` 1.3.0 (exact versions, MIT).
- **Lossless:** `reorder()` plus `EXT_meshopt_compression` in `QUANTIZE` mode, **without** `quantize()`. The convenience `meshopt()` transform is not used, because it would quantize again geometry that the bake already placed on shared grids (D-25). Vertex layout is `SEPARATE`.
- **Check, fails the bake:** each packed file is decoded and compared with its source: same nodes, extras, materials, textures and instance transforms, and the same triangles with bit-identical attributes, whatever their order. The Khronos validator keeps running on the source GLBs.
- `pack_report.json` records the sha256 and size of source and result. `manifest.py` checks the source GLB exactly as today, checks that the pack report names that source, then lists the packed file. Its order: bake → navcheck → pack → manifest. `asset.uri` changes; the schema does not.
- `web/src/world.ts` passes three's bundled `MeshoptDecoder` to `GLTFLoader`. It adds 7,690 B gz (measured with `gzip`).
- `make slice` runs the same stage, so CI decodes packed files in its route test.
- Content-hashed file names stay deferred to deployment.
- **Risk:** the decoder is WebAssembly. A future host with a strict CSP needs `'wasm-unsafe-eval'`.

### 3.5 Done when
- `perf_report.json` has GPU time and the full memory sum for all eight stops, on the M4 Pro.
- World ≤ 11,000,000 B. A trial on copies of the real bake gave 8,509,124 B (2026-12-23), lossless by the check above.
- `collision.glb` keeps its sha256, and the recorded route still passes.
- Time to playable is no more than 0.3 s above the baseline, and ≤ 5 s.

## 4. Session 3A

### 4.1 Sun as one parameter
`environment.ts` takes the sun's azimuth and elevation from one constant. Direction, light axes, shadow boxes, sky, environment map, fog colours and the vegetation's `uSun` all derive from it. No other file holds a sun angle. Changing it at run time is not built; day/night would call the same functions again.

Candidates, for 5 October at the campus (computed; shadow length per metre of height):

| | Local time | Azimuth, elevation | Shadow | Look |
|---|---|---|---|---|
| Today | about 14:00 | 197°, 40° | 1.2× | neutral |
| A | 15:00 | 216°, 35° | 1.4× | slightly warm |
| **B (recommended)** | 16:00 | 231°, 28° | 1.9× | golden, long shadows, paths still lit |
| C | 17:00 | 244°, 19° | 3.0× | strongest gold, much of the ground in shade |

The owner picks from shots of all eight stops. Until then B is the default. Sun colour and intensity are tuned at the chosen angle.

### 4.2 Shadows: one map that follows, one that never changes
The scene is static and plants cast shadows without wind, so the far shadow needs drawing only once.

| | Near | Far |
|---|---|---|
| Covers | 48 × 48 m around the view | the whole slice: 505 × 294 m across the light at sun B, plus the fade |
| Map | 2048² (2.3 cm per texel; today 5.9) | 4096 × 2048 (about 14 × 16 cm) |
| Redrawn | when the view moves a 3.75 m step (160 texels) | once, at load |
| Memory | 16.8 MB | 33.6 MB |

- Two stock `DirectionalLight`s with the same direction, each with its own map, bias and `autoUpdate = false`. The far box is fitted to `manifest.bounds` on the light's axes.
- One patch to three's `lights_fragment_begin` chunk: light 0 is shaded with the near shadow, blended into the far one over the outer 10 % of the near box; light 1 only supplies its map and adds no light. Outside the far box the shadow fades out over its outer 5 %.
- The patch replaces exact source text and **throws if that text is missing**, as `vegetation.ts` `swap` does, so a three upgrade cannot drop it silently.
- `follow` keeps centring the near box ahead of the view.

**Alternative to benchmark:** three's own `SunLight` (two cascades fitted to the view). It needs no patch, but its boxes follow the camera's frustum, so it redraws both cascades whenever the camera turns. By estimate that is about 62 shadow calls per moving frame against a budget of 60. It is measured on a throwaway branch at the eight stops and on the route. It wins only if it stays within 60 shadow calls and its GPU p95 on the route is within 0.5 ms of the two-map version.

**Risk:** near redraws come 2.5 times as often as today's 9.4 m steps, about every 0.6 s at a run of 6 m/s. If frames with a redraw push frame p99 over budget, the step grows before the map shrinks.

### 4.3 Light from the sky
- `scene.environment` gets the PMREM that `reflections()` already builds from sky, treeline and ground. It lights PBR and Lambert materials alike, so the plants need no shader change. The `HemisphereLight` is removed.
- The environment capture hides the sun disc (`showSunDisc = 0`): the directional light already carries the sun, and a disc in the PMREM would count it twice.
- One `environmentIntensity` replaces the hemisphere intensity and `MIRROR_INTENSITY`. Per-material `envMap` goes away.
- Calibration: an upward grey surface in shade starts at today's brightness, then is tuned on the shots.
- Shade under soffits will stay too bright until 3B bakes AO. That is expected here.

### 4.4 Sky
- The sky stays baked once into a cube map. Faces go from 256² to 512² half-float (12.6 MB). 1024² is tried only in `R11F_G11F_B10F` (25 MB); in half-float (50 MB) it would break the memory budget. The sharper one is kept if it renders correctly and the difference shows at `into-sun`.
- Cloud cover and density are set for blue sky with separate white clouds. They do not move until 3C.
- `scene.backgroundIntensity` brings the drawn sky into range without changing the light it gives.

### 4.5 Fog
- Colour depends on direction: a warm horizon colour towards the sun, a cool one away from it. Both are read from the baked sky cube at load, averaged over the band 2–4° above the horizon, so fog and sky agree at any sun angle.
- three applies fog after tone mapping, in output colours. The patch moves it to the end of `opaque_fragment`, in linear light, and empties `fog_fragment`. The same colours then hold when 3C renders into an HDR target.
- Distance is measured to the eye rather than along the view axis, so fog does not shift when the camera turns.
- The patch uses the same throw-if-missing rule. Start and end distances (120 m, 900 m) stay unless the shots show a hard edge.

### 4.6 Done when
| Check | Threshold | How |
|---|---|---|
| Shadow boundary | none visible along the route | owner and reviewer, on eight stops and a route video |
| Shade has direction | in shade, at equal albedo, a surface facing up is brighter than one facing down, and a wall facing the sun's side of the sky is brighter than one facing away | E2E pixel test on a small test page |
| Sky clipping | ≤ 1 % of sky pixels with all channels ≥ 250, sun disc excluded | E2E test page, eight views of the sky alone |
| Fog meets sky | a surface beyond the fog's end (900 m) and the sky 2–4° above the horizon behind it differ by ≤ 8 of 255 per channel, towards and away from the sun | E2E pixel test with a wall at 1,000 m on the test page |
| GPU cost | p50 at each stop ≤ 3.0 baseline + 1.5 ms (target), old and new timed back to back | `npm run perf`, M4 Pro |
| Calls, triangles | ≤ 150, ≤ 60 shadow, ≤ 1.5 M | same; the load frame draws both maps and is reported apart |
| GPU memory | ≤ 256 MiB, full sum | same; computed ≈ 258 MB ([plan](../plans/2026-12-23-graphics-3.0-3A.md), Task 14) |
| Time to playable | ≤ 3.0 result + 0.3 s, and ≤ 5 s | existing throttled test |
| Look | approved | owner, before/after shots |

## 5. Tests
- **Unit:** `gpuTimer` drops disjoint results and keeps frames aligned (fake GL context); `gpuBytes` counts each new kind once; near and far boxes snap and fit for several sun angles; the far map is requested once and the near map only after a step; each chunk patch throws when its text is missing.
- **Pipeline:** pack round trip on the synthetic world; a changed vertex, a lost `extras` field and a stale pack report each fail.
- **E2E:** existing route test on packed files; the shade test above; no console errors or shader warnings.
- `make verify` passes on every PR. Existing thresholds do not move.

## 6. Delivery
Four PRs, in order, each with shots of the eight stops and the perf table:
1. GPU timer, memory count, stops (3.1–3.3).
2. Meshopt pack (3.4).
3. Sun parameter and two-map shadows, with the `SunLight` comparison (4.1, 4.2).
4. Sky light, sky and fog (4.3–4.5).

Docs changed with them: DECISIONS (new entries for the pack, the shadow scheme and the sky light; D-17 and D-31 amended), ARCHITECTURE §9, PERFORMANCE_BUDGET, DATA_PIPELINE stage 11, ASSET_CONTRACTS, IMPLEMENTATION_PLAN. New dependencies are build-time only, in `pipeline/experiments`.

## 7. After this
- **3B Materials:** normal and roughness from the pipeline's texture generators, baked AO, glass by zone with about four reflection probes captured at load. World stays under 15 MB.
- **3C Post and motion:** half-resolution GTAO and light bloom for High and Ultra through `renderer.setEffects`, tone mapping (ACES, AgX or Neutral) with grading inside the tone-mapping function, falling leaves, drifting clouds, reduced motion respected.
- **3D Tiers:** Low, Medium, High, Ultra, chosen automatically and changeable. A MacBook Air M1 and one named weak laptop are needed before the Low and Medium targets can be claimed.
- **Later:** day/night, rain, snow, wet ground, night lights.
