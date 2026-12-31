# Performance budget

**Reference device:** MacBook Air M1, 8 GB, Safari and Chrome current, 1440×900 CSS px at DPR 2 (canvas capped at DPR 1.5). Numbers are **targets** until M10 measures them.

| Metric | Budget (slice) | Measured how |
|---|---|---|
| Frame time | p95 ≤ 16.7 ms; p99 ≤ 25 ms | Playwright replay of the spawn→goal input recording; rAF deltas, 3 runs |
| Simulation step | ≤ 1.0 ms p95 (60 Hz) | `performance.now()` around `step()`, in a debug overlay and Playwright |
| Draw calls | ≤ 150 | `renderer.info.render.calls`, max over the replay |
| Triangles on screen | ≤ 1.5 M | `renderer.info.render.triangles` |
| Shadow casters | ≤ 60 draw calls | Separate shadow-pass count |
| Download (compressed) | ≤ 15 MB world + ≤ 1 MB JS (gz) | Every `vite build` fails over it (`web/budget.ts`); 1 MB = 1,000,000 bytes |
| Time to playable | ≤ 5 s on 50 Mbit/s, warm CDN | Playwright with network throttling |
| GPU memory (buffers, shadow maps, textures, render targets, canvas) | ≤ 256 MiB | computed from sizes by `gpuBytes` and the canvas (`web/src/perf.ts`) |
| JS heap | ≤ 300 MB | `performance.memory` (Chrome) |
| BVH build at load | ≤ 100 ms | Timed in the loader. Experiment: 45k triangles in 12 ms. |

## Download check (M12)
`web/budget.ts` runs at the end of every `vite build` and fails it when a budget is exceeded. JS is every `.js` file in the output, gzipped. World is `manifest.json` plus the assets it lists, **uncompressed**, an upper bound on the compressed download, so passing needs no assumption about the server. CI builds the synthetic world and the navslice bake, whose geometry is the real one (D-19). `npm run perf` reports the same two numbers.

## Evidence so far
Navmesh experiment (`research/validation/results/navcheck.json`, one Mac run):
- the slice collision scene of 45k triangles builds its BVH in 12 ms;
- 10,000 ground raycasts take 18 ms;
- the Recast build offline takes 2.0 s.

These show headroom for queries, not frame time.

Time to playable (M6; navigation start to the first frame of the loaded world, `performance.mark("playable")`), measured 2026-12-22 on an Apple M4 Pro (macOS 26.6.2), Playwright 1.66.1 Chromium headless, production build, CDP throttling 50 Mbit/s down, 20 ms latency (`npm run build -- --mode bake && npx playwright test --project chromium --repeat-each=3 --workers=1 -g loads`):
- real bake (world `2f85847e0c8c7f7e`, 3,163,964 bytes of render GLB): 661.0, 676.8 and 711.0 ms;
- synthetic fixture world (61,144 bytes): 216 ms. CI asserts ≤ 5 s on the fixture in every run.

With the collision GLB loaded and its BVH built (M8), measured 2026-12-22 on the same machine:
- time to playable, real bake, same command and throttling: 1323.8, 1246.1 and 1251.8 ms (`collision.glb` adds 3,389,460 bytes);
- BVH build (the `bvh` measure), real bake collision of 173,230 triangles, production build in Playwright Chromium headless, 7 loads without throttling: 35.1–44.0 ms, median 36.6 ms;
- `step()` on the real bake in the dev server (Chromium, unminified), 19,200 steps of running into walls and the fence: p95 0.40–0.50 ms, max 1.0 ms.

Perf replay with the M11 environment (sun with one 2048² shadow map re-rendered only when its box moves a 9.4 m step, the sky baked once into a cube map, fog, 194 instanced trees, hoarding), measured 2026-12-22 at commit `a3f000f` on an Apple M4 Pro, 24 GB (macOS 26.6.2), **not the reference M1**. Command: `npm run perf` (Playwright 1.66.1 headless Chromium 161 with ANGLE Metal on the M4 Pro GPU, page cross-origin isolated for a 5 µs clock). It replays the M9 route 3 times on the real bake (world `c63de3bee49d86ed`) at 1440×900, DPR 2, canvas 2160×1350. Worst of the 3 runs; full numbers in `web/perf_report.json`:
- frame time: p95 16.67 ms, p99 16.67 ms (every run vsync-locked at 60 Hz; max 133 ms, once, at load);
- step: p95 0.21 ms;
- draw calls: 25; shadow pass: 11 draw calls on the frames that re-render it (0 on the others); triangles: 218,625;
- GPU memory: 21.2 MB (4.4 MB geometry, 16.8 MB shadow map); JS heap: 18.2 MB;
- world: 6,795,028 bytes uncompressed; JS: 192,904 bytes gzipped.

All within budget on the M4 Pro. The M11 acceptance, `perf_report.json` from the reference M1, is still open: run `npm run perf` on an M1 MacBook Air and commit its report. Headless Chromium without the Metal flags draws with SwiftShader on the CPU (frame p95 317–333 ms in a first run); the replay now refuses a software renderer.

CI renders with SwiftShader too. The route test used to step the replay on the real clock (at most 5 steps a frame), so its wall time grew with render cost: 100 s on `main`, and 178–277 s on CI once M11 drew more, past its timeout and starving the walk test on the other worker. A test replay now steps 60 steps per rendered frame whatever the clock (4.3 s locally, same score); only `?perf` keeps the real clock it measures. Drawing the sky once into a cube map and re-rendering the shadow map only per 9.4 m step stay, as they cut the per-frame cost the perf replay measures.

Perf replay with the CITE south-wall façade (D-21), measured 2026-12-22 (uncommitted work on top of `d7cc385`) on an Apple M4 Pro, 24 GB (macOS 26.6.2 kernel 25.6.0), Playwright Chromium 161 with the Metal flags, `npm run perf` (3 runs of the route, then 300 frames at the fixed stop `?stop=62.87,15.85,191.59,0.2958,0.08`, 30 m from the wall), world `639d5f05f125b9cb`. The M1 check is still open: this is not the reference device.
- frame time: p95 16.67 ms, p99 16.67 ms on the route and at the stop (every run vsync-locked at 60 Hz, so this is a ceiling reading: no headroom figure); step p95 0.20 ms;
- draw calls (max of `renderer.info.render.calls`, as the M11 figure): 33 on the route against 25 before (+8, target ≤ +8); shadow pass 14 against 11 (+3, target ≤ +3); 19 at the stop (the shadow map is not re-rendered there);
- triangles: 219,769 against 218,625 (+1,144; the façade itself is 858 triangles, the recess changes `buildings.glb` by +143); 190,548 at the stop;
- GPU memory as `renderer.info`/`gpuBytes` counts it: 21,248,196 bytes, geometry 4,470,980 + shadow map 16,777,216 (against 21.2 MB; the façade's geometry is inside the geometry figure). The three 512² RGBA textures add about 4.2 MB with mips (computed, 3 × 1,398,101 bytes, not measured), and the sky PMREM for metallic materials is not counted by `gpuBytes`: the +20 MB target holds with room, but only the geometry part is measured;
- world: 6,888,420 bytes uncompressed against 6,795,028 (+93,392; `facades.glb` is 81,268 of them); JS 193,411 bytes gzipped (+8.5 KB, 192,904 before); JS heap 20.5 MB.

Perf replay with the CITE ground (D-22), measured 2026-12-22 (uncommitted work on top of `c70c95a`) on the same Apple M4 Pro and browser, `npm run perf`, world `3c31f9e21caa8e1d`. The M1 check is still open.
- frame time: p95 16.67 ms, p99 16.67 ms on the route and at the stop (vsync-locked, a ceiling reading); the longest frame of the three runs was 133, 83 and 133 ms (183, 83 and 100 ms before); step p95 0.20 ms;
- draw calls: 48 on the route against 33 (+15); shadow pass 15 against 14; 32 at the stop against 19;
- triangles: 360,972 against 219,769 (+141,203; `ground.glb` itself is 109,127, counted again where shrubs cast shadows); 299,493 at the stop;
- GPU memory as `gpuBytes` counts it: 25,008,776 bytes (geometry 8,231,560). The ten generated textures add about 7.4 MB with mips (computed, not measured);
- world: 11,517,968 bytes uncompressed against 6,888,420 (+4,629,548, `ground.glb`), 73 % of the 15 MiB budget; JS 194,251 bytes gzipped; JS heap 23.1 MB.

Perf replay after the ground review fixes (D-23), measured 2026-12-22 on commit `3f00ca6`, the same Apple M4 Pro and browser, `npm run perf`, world `9be33ff240a96779`, against the D-22 figures above. The route is longer (224 m against 194 m) and follows the walkways. The M1 check is still open.
- frame time: p95 16.67 ms, p99 16.67 ms (vsync-locked, a ceiling reading: it shows no regression below 60 Hz, not a gain); longest frame of the three runs 200, 167, 133 ms; step p95 0.17 ms with the curbs, walls and stairs in the BVH;
- draw calls: 50 against 48; shadow pass 14 against 15; 36 at the stop against 32;
- triangles: 489,036 against 360,972 (+35 %), 444,514 at the stop against 299,493: 3,167 plants instead of 1,782 and fuller crowns, drawn from 63,340 bytes; `ground.glb` itself is 112,821;
- GPU memory as `gpuBytes` counts it: 23,525,574 bytes against 25,008,776;
- world: 10,254,537 bytes uncompressed against 11,517,968 (11 % less), 68 % of the 15 MB budget; JS 194,429 bytes gzipped; JS heap 23.1 MB.

Perf replay with an exterior on every building (D-24), measured 2026-12-22 (uncommitted work on top of `b39ec16`), the same Apple M4 Pro and browser, `npm run perf`, world `296731e4dbc1326c`, against the D-23 figures above. The M1 check is still open.
- frame time: p95 16.67 ms, p99 16.67 ms (vsync-locked, a ceiling reading); longest frame of the three runs 233, 150, 150 ms against 200, 167, 133 ms; step p95 0.17 ms;
- draw calls: 53 against 50; shadow pass 17 against 14; 36 at the stop, as before;
- triangles: 590,061 against 489,036 (+21 %), 495,034 at the stop against 444,514; `facades.glb` itself is 57,055 in 13 nodes;
- GPU memory as `gpuBytes` counts it: 25,738,980 bytes against 23,525,574;
- world: 12,612,407 bytes uncompressed against 10,254,537 (+23 %), 84 % of the 15 MB budget; JS 194,548 bytes gzipped; JS heap 26.0 MB.

The budgets of the table above are unchanged. The façade stage's own limits, which D-21 set for one wall, are now 16 nodes, 120,000 triangles and 4,500,000 bytes (8 nodes and 30,000 triangles before), and its position grid is 10 mm (5 mm before): raised for ten buildings, approved by the owner on 2026-12-22.

Perf replay with the whole environment (D-25 to D-31), measured 2026-12-23 (uncommitted work on top of `66b9934`), the same Apple M4 Pro, Chromium 161, `npm run perf`, world `b0354ef09475e4cf`, against the D-24 world replayed the same day. The M1 check is still open. A run ten minutes earlier on the same world missed one budget: p99 33.33 ms in the first of its three 300-frame stops at the south wall, with other programs holding the Mac at a load average of 41 to 68; its three walks had p99 16.67 ms. The run below passes everything, at a load average of 40.
- frame time: p95 16.67 ms, p99 16.67 ms (vsync-locked, a ceiling reading), as before; longest frame of the three runs 850, 750, 750 ms (517 to 600 ms on a quieter machine), cause not established; step p95 0.16 ms;
- draw calls: 95 against 53; shadow pass 31 against 17;
- triangles: 1,034,144 against 590,061 (+75 %);
- GPU memory as `gpuBytes` counts it: 41,882,242 bytes against 25,738,980;
- world: 14,407,952 bytes uncompressed against 12,612,407, 96 % of the 15 MB budget, so little can be added without packing (stage 11); JS 218,942 bytes gzipped against 194,548; JS heap 123 MB against 26 MB, 39 % of its budget (grown plants, painted leaves and the ground cover grid);
- time to playable 3.27, 3.37 and 3.46 s at 50 Mbit/s and 20 ms (budget 5 s), BVH build 58 to 61 ms (budget 100 ms), both on the world before (`cbba507159250fbb`, 8 kB smaller), 1440 × 900.

No budget of the table was raised. New stage limits: ground 16 nodes, 200,000 triangles, 5 MB; objects 32 nodes, 700,000 bytes, 14 shadow casters; surroundings 6 nodes, 180,000 triangles, 2,200,000 bytes with their trees.

### GPU baseline at eight fixed cameras (before the 3A graphics work)
Measured 2026-12-23 on an Apple M4 Pro, 24 GB (macOS, Darwin 25.6.0), **not the reference M1**, Chromium 161 headless with ANGLE Metal, 1440×900 at DPR 2 (canvas 2160×1350), real bake world `b0354ef09475e4cf`, after the run speed became 6 m/s (`dbcdb2f`). Command: `cd web && SHOTS=baseline npm run perf`, three runs; each times 299 frames at each camera of `web/e2e/stops.json`. `web/perf_report.json` is run 3; the shots stay local in `data/shots/baseline/`. No older figure compares: the route changed and the memory count now covers more.

| Camera | GPU p50 ms, runs 1 / 2 / 3 | GPU p95 ms, runs 1 / 2 / 3 | Draw calls |
|---|---|---|---|
| `spawn` | 6.6 / 7.8 / 7.7 | 8.0 / 9.0 / 8.6 | 66 |
| `south-wall` | 8.0 / 12.6 / 9.5 | 12.3 / 14.1 / 12.3 | 65 |
| `goal` | 4.3 / 7.7 / 7.2 | 7.9 / 8.5 / 8.6 | 53 |
| `north-west` | 6.9 / 7.1 / 7.0 | 7.9 / 8.3 / 8.0 | 66 |
| `mid-route` | 5.4 / 5.6 / 5.6 | 5.7 / 5.9 / 6.0 | 60 |
| `canopy` | 7.9 / 12.4 / 11.0 | 9.3 / 14.1 / 13.1 | 49 |
| `into-sun` | 6.7 / 6.7 / 9.5 | 12.1 / 12.4 / 12.3 | 55 |
| `glass` | 4.6 / 5.7 / 5.8 | 5.9 / 6.0 / 6.1 | 56 |

While walking (run 3, three replays): p50 5.2 to 5.9 ms and p95 8.9 to 10.4 ms on frames that keep the shadow map, p50 5.9 to 7.7 ms and p95 9.4 to 12.4 ms on frames that redraw it.

**The GPU times are not repeatable to 1 ms:** p50 at one camera differed by up to 4.6 ms between runs of the same scene, cause not established (other programs held a load average of 3 to 5; the GPU's clock is not controlled). Judge a later change by running old and new back to back, several times, not against one of these figures.

**GPU memory**, the same at every camera and in runs 2 and 3, computed from sizes by `gpuBytes`: 245,603,237 B (234.2 MiB) of the 256 MiB budget, 21.8 MiB to spare.

| Kind | Bytes |
|---|---|
| Canvas (4 samples of colour and depth, plus the resolved colour) | 104,976,000 |
| Textures with mips | 56,834,723 |
| Shadow map (2048², colour and depth) | 33,554,432 |
| Textures drawn at load, with depth (sky, reflections, far trees) | 25,133,056 |
| Geometry (vertex and index buffers, instances, batch textures) | 25,105,026 |

Cross-check, one-off and not committed: the same page's WebGL allocation calls, hooked, summed to within 0.03 % of everything but the canvas (the far-tree sheet's mips computed, since `generateMipmap` does not report them). The canvas figure is computed only; the browser does not report it.

### Packed render GLBs (stage 11, D-32)
Measured 2026-12-23 on an Apple M4 Pro, 24 GB (macOS, Darwin 25.6.0), **not the reference M1**, Chromium 161 headless with ANGLE Metal, 1440×900 at DPR 2. World `416c61115416842b` (packed) against `b0354ef09475e4cf` (the baseline above); the source GLBs, `collision.glb` and the instance files are byte-identical between the two.

**Size**, `make -C pipeline bake navcheck`:

| File | Baked, B | Packed, B |
|---|---|---|
| `facades.glb` | 2,736,232 | 1,006,292 |
| `ground.glb` | 4,730,880 | 2,085,324 |
| `context.glb` | 2,140,204 | 1,099,340 |
| `props.glb` | 699,196 | 268,500 |
| `hoarding.glb` | 96,236 | 44,464 |
| World (manifest and its assets) | 14,407,952 | 8,509,164 |

World is 57 % of the 15,000,000 B budget, against 96 %. JS is 227,244 B gzipped against 219,641 (+7,603, the decoder).

**Time to playable** at 50 Mbit/s and 20 ms (`npm run build -- --mode bake && npx playwright test --project chromium --repeat-each=5 --workers=1 -g loads`), five loads each, on the same machine: 3,493–3,610 ms (median 3,500) before, 2,235–2,398 ms (median 2,242) packed. Budget 5,000 ms.

**GPU memory:** 245,582,999 B against 245,603,237 (geometry 25,084,788 against 25,105,026; the rest unchanged), of 268,435,456.

**GPU time**, `cd web && SHOTS=<name> npm run perf`, p50 / p95 ms. "Baseline" is the report committed with the eight stops; the other three were run back to back (old world, then packed twice; the old world by putting its manifest back).

| Camera | Baseline | Old world, rerun | Packed, run 1 | Packed, run 2 |
|---|---|---|---|---|
| `spawn` | 7.7 / 8.6 | 4.1 / 8.7 | 7.6 / 8.6 | 7.7 / 9.0 |
| `south-wall` | 9.5 / 12.3 | 8.1 / 10.5 | 8.5 / 13.9 | 10.5 / 13.9 |
| `goal` | 7.2 / 8.6 | 4.2 / 8.9 | 7.6 / 8.3 | 7.5 / 8.7 |
| `north-west` | 7.0 / 8.0 | 3.8 / 8.4 | 6.7 / 7.5 | 6.9 / 8.2 |
| `mid-route` | 5.6 / 6.0 | 5.5 / 6.5 | 5.5 / 5.8 | 5.5 / 6.3 |
| `canopy` | 11.0 / 13.1 | 9.3 / 11.2 | 5.8 / 10.9 | 10.4 / 14.2 |
| `into-sun` | 9.5 / 12.3 | 9.3 / 12.5 | 5.6 / 12.0 | 5.6 / 12.5 |
| `glass` | 5.8 / 6.1 | 6.0 / 7.4 | 5.0 / 5.7 | 5.6 / 6.2 |
| walk, shadow map kept (3 replays) | 5.2–5.9 / 8.9–10.4 | 4.5–5.1 / 9.0–9.8 | 6.7–7.1 / 11.4–11.7 | 6.7–7.1 / 11.2–12.1 |
| walk, shadow map redrawn | 5.9–7.7 / 9.4–12.4 | 5.6–7.2 / 11.0–11.8 | 8.1–8.6 / 13.3–13.6 | 7.9–8.4 / 12.6–13.3 |

The walk and `south-wall` read higher on the two packed runs than on the two unpacked ones. A controlled comparison found no regression: one build, one browser, the old and packed manifests in turn, 10 interleaved rounds (a one-off script, not committed). Median of the paired differences, packed minus old, in GPU p50: walk −0.02 ms (packed slower in 4 of 10 rounds), `south-wall` +0.40 ms (6 of 10), `canopy` +0.52 ms (5 of 10). Single rounds ran from 3.5 to 12 ms for the same scene, one round 33 ms, so this cannot exclude a difference under about 1 ms.

**Frame time:** packed run 2 passed every budget. Two runs missed p99 ≤ 25 ms in one 300-frame stop each with p95 at 16.67 ms: packed run 1 at `canopy` (50.00 ms) and the old world's rerun at a `south-wall` stop (33.33 ms), so late frames occur with and without packing; their cause is not established (load average 3 to 6).

The eight shots match the baseline: above 16 of 255 levels only the world-version label differs, and 3 pixels in `north-west`.

### Low sun and two shadow maps (D-31, D-33)
Measured 2026-12-23 on an Apple M4 Pro, 24 GB (macOS, Darwin 25.6.0), **not the reference M1**, Chromium 161 headless with ANGLE Metal, 1440×900 at DPR 2 (canvas 2160×1350), world `416c61115416842b`. "Old" is a build of `3886097` (sun 197°, 40°, one 2048² map), "new" this change. `web/perf_report.json` is the new build's `cd web && SHOTS=sun-b npm run perf`, which passed every budget.

**Counts**, `npm run perf`: draw calls 90 at most; shadow pass 29 at most on any frame after the first; 54 to 60 on the first frame, which draws both maps and is in no sample; triangles 889,787; JS 228,318 B gzipped (old 227,244); world unchanged at 8,509,164 B; JS heap 97 MB; step p95 within budget; frame p95 and p99 16.67 ms. The first of the three replays had one frame of 3,567 ms (the other two 533 ms at most), cause not established.

**GPU memory:** 249,777,303 B of 268,435,456 (old 245,582,999): shadow maps 37,748,736 (old 33,554,432), canvas 104,976,000, textures 56,834,723, textures drawn at load 25,133,056, geometry 25,084,788.

**GPU time**, p50 ms at each camera of `web/e2e/stops.json`, old and new loaded back to back at each stop in 5 rounds, the order swapping each round (a one-off Playwright script, not committed; 299 timed frames a load; load average 3.2 to 6.1). Target: at most 1.5 ms over old.

| Camera | Old, rounds 1 to 5 | New, rounds 1 to 5 | Median of new − old |
|---|---|---|---|
| `spawn` | 5.2 / 7.6 / 4.3 / 3.9 / 3.7 | 5.2 / 3.6 / 4.8 / 4.6 / 4.7 | +0.52 |
| `south-wall` | 5.5 / 5.6 / 5.1 / 3.9 / 5.0 | 6.0 / 5.7 / 5.6 / 3.9 / 5.5 | +0.47 |
| `goal` | 4.3 / 7.0 / 5.5 / 3.4 / 4.8 | 4.4 / 6.1 / 5.5 / 3.6 / 3.7 | −0.04 |
| `north-west` | 4.4 / 4.6 / 4.0 / 3.9 / 5.9 | 4.0 / 4.3 / 3.6 / 4.7 / 3.5 | −0.33 |
| `mid-route` | 3.4 / 5.5 / 5.5 / 5.5 / 3.1 | 5.9 / 4.4 / 3.7 / 4.8 / 5.3 | −0.71 |
| `canopy` | 5.6 / 8.2 / 6.3 / 6.8 / 6.2 | 6.3 / 7.4 / 6.7 / 6.7 / 6.5 | +0.29 |
| `into-sun` | 6.3 / 5.1 / 5.5 / 5.1 / 4.2 | 7.1 / 7.1 / 4.9 / 4.2 / 4.2 | −0.02 |
| `glass` | 5.6 / 5.0 / 5.5 / 5.1 / 2.9 | 5.9 / 5.0 / 3.8 / 3.6 / 5.9 | −0.04 |

While walking (three replays of the run above): p50 / p95 4.1–5.0 / 7.2–7.4 ms on frames that keep the near map, 4.6–5.5 / 7.5–8.5 ms on frames that redraw it.

**Time to playable** at 50 Mbit/s and 20 ms, the `loads` test of `world.e2e.ts` on each build, ten loads each, old and new in turn: median 2,272 ms old, 2,416 ms new. Budget 5,000 ms.

**Frame time was not clean at every sun.** Two other angles were replayed for comparison. 216°, 35° passed. 244°, 19° failed twice, at a different place each time: frame p95 66.66 ms at the `goal` camera (its GPU p95 was 7.1 ms), then p99 50 ms in one replay. Late frames of this kind also occur on older builds; their cause is not established.

### Light from the sky, sharper sky, fog (D-34)
Measured 2026-12-23 on an Apple M4 Pro, 24 GB (macOS, Darwin 25.6.0), **not the reference M1**, Chromium 161 headless with ANGLE Metal, 1440×900 at DPR 2, world `416c61115416842b`. "Old" is a build of `3886097`, "main" of `d96d80b` (D-33), "new" this change. `web/perf_report.json` is the new build's `cd web && SHOTS=3a npm run perf`, which passed every budget.

**Counts**, `npm run perf`: draw calls 90 at most; shadow pass 29 at most after the first frame, 54 to 60 on the first; triangles 889,787; JS 228,875 B gzipped; JS heap 92 MB; step p95 0.31 ms; frame p95 and p99 16.67 ms; longest frame of the three replays 683 ms.

**GPU memory:** 257,641,623 B of 268,435,456 (main 249,777,303): render targets 32,997,376 (25,133,056: the 512² sky cube without depth), the rest unchanged.

**GPU time**, p50 ms at each camera of `web/e2e/stops.json`, the three builds loaded in turn at each stop, the order rotating, 5 rounds (a one-off Playwright script, not committed; 299 timed frames a load; load average 9 to 15, other programs busy). Target: at most 1.5 ms over old. New was timed before the last change of light and fog constants, which changed no shader work.

| Camera | Old, rounds 1 to 5 | New, rounds 1 to 5 | Median of new − old | Median of new − main |
|---|---|---|---|---|
| `spawn` | 4.6 / 4.0 / 4.4 / 3.6 / 3.7 | 4.6 / 5.0 / 5.0 / 3.5 / 4.1 | +0.36 | +0.12 |
| `south-wall` | 4.9 / 5.9 / 5.8 / 5.0 / 6.0 | 5.6 / 5.7 / 6.1 / 4.9 / 4.0 | −0.02 | 0.00 |
| `goal` | 4.6 / 3.7 / 2.7 / 5.6 / 4.7 | 5.4 / 3.6 / 3.3 / 4.2 / 5.2 | +0.55 | −0.04 |
| `north-west` | 5.0 / 2.9 / 3.1 / 4.9 / 4.5 | 4.3 / 3.7 / 3.1 / 5.0 / 5.5 | +0.14 | +0.15 |
| `mid-route` | 3.3 / 3.1 / 2.6 / 5.6 / 5.5 | 3.0 / 4.0 / 2.9 / 3.9 / 4.2 | −0.32 | −0.76 |
| `canopy` | 5.6 / 4.6 / 7.1 / 4.7 / 4.8 | 5.3 / 5.1 / 5.1 / 5.1 / 5.1 | +0.32 | −0.32 |
| `into-sun` | 4.5 / 3.4 / 6.9 / 4.4 / 3.0 | 6.0 / 3.6 / 7.3 / 4.2 / 5.6 | +0.38 | +0.66 |
| `glass` | 5.5 / 5.0 / 5.5 / 2.4 / 5.5 | 4.1 / 3.1 / 2.9 / 3.4 / 5.8 | −1.43 | −0.25 |

**Time to playable** at 50 Mbit/s and 20 ms, ten loads each, old, main and new in turn (the method of the `loads` test, in a one-off script). **The target of at most 0.3 s over old is missed in a software renderer**, which the test and CI use:

| Renderer | Old, median | Main, median | New, median |
|---|---|---|---|
| SwiftShader (headless default) | 1,979 ms | 1,981 ms | 2,574 ms (+595) |
| Apple M4 Pro GPU | 2,113 ms | 2,114 ms | 2,135 ms (+22) |

The difference is in drawing the sky at load: the 512² cube has four times the pixels of the former 256², and a second 256² capture is drawn without the sun disc. Budget 5,000 ms.

### The player's character (Phase 4, D-35, D-36)
Measured 2026-12-24 on an Apple M4 Pro, 24 GB (macOS, Darwin 25.6.0), **not the reference M1**, Chromium 161 headless with ANGLE Metal, 1440×900 at DPR 2 (canvas 2160×1350), world `416c61115416842b`, uncommitted work on top of `dac8f43`. "Before" is `dac8f43`, measured 2026-12-23 with the same command. Command: `cd web && SHOTS=p4-after npm run perf`; `web/perf_report.json` is that run. Every budget passes and none was changed. Other programs were running (load average about 17 as it ended), so read the times as upper readings, not as a quiet machine's.

| | Before | After | Budget |
|---|---|---|---|
| Draw calls | 90 | 99 | 150 |
| Shadow pass, after the first frame | 29 | 33 | 60 |
| Triangles | 889,787 | 984,065 | 1,500,000 |
| GPU memory, B | 257,641,623 | 262,728,465 | 268,435,456 |
| JS heap, MB | 92 | 103 | 314 |
| JS, B gzipped (the head's data is 106 kB of it) | 228,875 | 399,643 | 1,000,000 |
| Frame p95 / p99, ms (vsync-locked, a ceiling reading) | 16.67 / 16.67 | 16.67 / 16.67 | 16.7 / 25 |
| Step p95, ms | 0.31 | 0.36 | 1 |

**GPU memory has 5,706,991 B (5.4 MiB) left**: little more can be added without freeing some. The route was recorded again for the new speeds (2.0 and 8.0 m/s), so a replay has about 1,730 frames against 2,290.

**GPU time**, measured earlier the same day, before the hair and the running jump were reworked, under a load average of 43 to 64: old and new in turn, three interleaved rounds on the new route; "old" is `dac8f43` rebuilt with only the two speeds and the route changed. Medians of the three, p50 / p95 ms: old 5.43 / 8.95, new third-person 5.49 / 9.54, new first-person 5.82 / 8.30. Rounds of one build differ by up to 1.1 ms at p50 and 2.2 ms at p95, so the difference is within the noise. The main thread's work per frame rose from 1.53 to 1.96 ms at p50 in third person. p99 frame time was 16.67 ms in all nine runs.

**Building the character**, also measured before that rework: it appears 5.8 to 5.9 s after the page opens, about 5.1 s after the walk is playable (three loads of the production build from localhost), in a worker; the visitor walks meanwhile without a body.

### Movement (Phase 5, D-37 to D-39)
Measured 2026-12-24 on an Apple M4 Pro, 24 GB (macOS, Darwin 25.6.0), **not the reference M1**, Chromium 161 headless with ANGLE Metal, 1440×900 at DPR 2, world `416c61115416842b`, on mains power. "Main" is `520a063`. Command: `cd web && npm run perf`, the two builds in turn, then Phase 5 with the review's fixes; `web/perf_report.json` is that last run. Each run is three replays and the south-wall stop; the worst counts.

| | Phase 5, first | Main, first | Main, second | Phase 5, second | Main, last | Phase 5, reviewed | Budget |
|---|---|---|---|---|---|---|---|
| Frame p95, ms | **50.00** | **33.34** | 16.67 | 16.67 | 16.67 | 16.67 | 16.7 |
| Frame p99, ms | **116.67** | **83.33** | 16.67 | 16.67 | 16.67 | 16.67 | 25 |
| Step p95, ms | 0.42 | 0.38 | 0.37 | 0.42 | 0.38 | 0.44 | 1 |
| Step max, ms | 1.98 | 1.14 | 1.51 | 1.78 | 1.37 | 1.65 | none |

**The first run of each build missed the frame budget**, both in their first replay and stop, with other programs running (load average 10 to 20) and the battery at 5 %; the later runs of both met it. Two more runs of Phase 5 failed and are left out because the lid was closed during them: the system log has the Mac asleep from 14:54:55 to 15:10:33 and from 15:15:59 to 15:22:30, and the replay timed out. No difference in frame time between the builds shows above that noise. GPU p50 on the route was 4.4 to 5.4 ms, main's 4.3 to 5.2 ms, in the last pair, and 4.4 to 5.4 ms with the fixes.

Draw calls (99), shadow calls (33), GPU memory (262,728,465 B) and world bytes are main's; triangles are 984,033 (main 984,065); the heap was at most 123 MB in both; JS is 404,150 B gzipped, 4,478 B more. The second BVH (`World.seen`) shows in neither the heap nor the frame time.

### Startup and arrival (Phase 5.1, D-40)
Measured 2026-12-24 on an Apple M4 Pro, 24 GB (macOS 26.6.2), **not the reference M1**, in Safari 26.6.2 in a visible window at 60 Hz, on mains power with nobody touching the machine; 1440×900, drawing buffer 2160×1350, production builds served from localhost, world `416c61115416842b`, the two builds in turn. "Main" is `cbdf7fe`. Times are from navigation, in ms, one figure per load.

| | Main | Phase 5.1 |
|---|---|---|
| New shaders, first visit: playable | 5,343 / 5,105 / 5,751 | 2,855 / 2,779 / 2,839 |
| … the character is there | 12,485 / 12,283 / 12,792 | 3,416 / 3,440 / 3,414 |
| … longest gap between frames as it arrives | 200 / 204 / 204 | 73 / 66 / 72 |
| The same at 50 Mbit/s: playable | 6,610 / 5,112 / 5,061 | 3,917 / 2,875 / 3,038 |
| Shaders known, first visit: playable | 1,160 / 1,095 / 1,078 | 1,048 / 1,026 / 998 |
| … the character is there | 8,163 / 8,060 / 8,067 | 2,721 / 2,701 / 2,700 |
| Later visits: the character is there | 8,131 / 7,923 / 7,818 | 1,154 / 1,169 / 1,149 |

"New shaders" gives every shader a unique comment, because Safari keeps compiled ones between visits.

**A minute of play** (turns, a sprint through plants, stairs, jumps, a vault, both views; three runs of each) was already smooth on this machine, and its percentiles did not change: p50 / p95 / p99 were 17 / 18 / 18–19 ms in both, the longest frame 24 to 36 ms in main and 33 to 39 ms now. The main thread's p99 fell from 7.1–7.8 to 5.3–5.9 ms. No frame passed 50 ms in either. **Five minutes** of the new build: p99 18 ms, but one cluster near 170 s with four gaps of 110 to 155 ms in which the page worked under 5 ms; its cause is not known, and main was not run that long.

**Nothing drawn changed.** The eight cameras of `web/e2e/stops.json` and 14 views of the walk, captured in Safari on a made-up clock at 2160×1350, are equal to main's in every pixel, with the same draw calls and triangles; two captures of main are equal too. In Chrome on the same clock, all 3,601 frames of the minute have main's draw calls and triangles. `npm run perf`, on the real clock, meets every budget; its most triangles (984,049 against 984,033) depend on which moments get a frame, and GPU time cannot be compared, since two runs of main differ by up to 5.3 ms at p50. GPU memory is main's (262,728,465 B); JS is 423,263 B gzipped, 19,113 B more.

### The public page (Phase 5.2, D-41)
Measured 2026-12-25 on an Apple M4 Pro, 24 GB (macOS 26.6.2), **not the reference M1**, on mains power; 1440×900, drawing buffer 2160×1350, served from localhost, world `416c61115416842b`. "Phase 5.1" is `c43654f`; "package" is `web/dist-release/`, whose page has a title, menus and messages around the same game.

**A minute of play in Safari 26.6.2**, a script's keys, the two builds in turn, three runs of each, in ms:

| | Phase 5.1 | Package |
|---|---|---|
| p50 / p95 / p99 | 17 / 18 / 21, 23, 18 | 16–17 / 18–19 / 19, 18, 18 |
| Longest frame | 60 / 1,769 / 50 | 66 / 61 / 83 |
| Frames over 50 / over 100 | 1, 21, 0 / 0, 3, 0 | 1, 2, 2 / 0, 0, 0 |

The second Phase 5.1 run had 21 such gaps in 20 s while the page itself never worked for more than 17 ms at a time, so their cause lies outside it; the run is kept. Longest frames differ from run to run by more than the builds do.

**The first pair of glasses** stopped the page: the default character wears none, so their two shaders compiled at the first draw. They now compile in the background once the character is there. With shaders no cache holds, in Chrome 159: 383 / 383 / 383 ms before, 67 / 50 / 67 ms now, and the character arrives no later. Five minutes of play with four changes of character showed it as one gap of 883 ms in Chrome and 648 ms in Safari; in the final package the longest gap of those five minutes in Chrome is 33 ms. Not measured again in Safari.

**Battery:** in Low Power Mode macOS holds Safari at 30 frames a second, in both builds.

**The cost** is a slightly later start: in Safari, first visit, the campus can be played after 1,219 / 1,179 / 1,262 ms against 1,138 / 1,124 / 1,126, and the character is there after 2,828 / 2,840 / 2,912 against 2,756 / 2,761 / 2,754. With shaders no cache holds, in Chrome: 3,088 / 2,996 / 3,089 against 2,889 / 2,931 / 2,916 for the character. The title is on screen meanwhile.

**The page's new look (D-42)**, measured the same day on the same machine against the package before it, the two in turn; Safari 26.6.2 in a visible window and Chrome 159 without one, the page measuring 1440×900, buffer 2160×1350, other programs busy (load average 11 to 21). Three starts and two walks of a minute each, in ms:

| | Before | D-42 |
|---|---|---|
| Playable, Safari, new shaders | 3,054 / 3,017 / 3,060 | 3,030 / 3,008 / 2,973 |
| Playable, Safari, kept shaders | 1,165 / 1,288 / 1,236 | 1,134 / 1,208 / 1,236 |
| Playable, Chrome, new shaders | 2,485 / 2,345 / 2,326 | 2,315 / 2,306 / 2,308 |
| Playable, Chrome, kept shaders | 775 / 778 / 766 | 758 / 773 / 773 |
| Minute of play, Safari: p95 / p99 / longest | 19 / 19 / 53, 55 | 19 / 19 / 45, 55 |
| Minute of play, Chrome: p95 / p99 / longest | 16.7 / 16.7 / 33, 50 | 16.7 / 16.7 / 33, 50 |
| Five minutes of play, Chrome: p95 / p99 / longest | 16.7 / 16.7 / 16.7 | 16.7 / 16.7 / 117 |
| Five minutes of play, Safari: p95 / p99 / longest | 19 / 19 / 54 | 19 / 19 / 66 |
| Longest frame at Play, 8 starts, Chrome: median (range) | 18 (17 to 32) | 28 (18 to 34) |
| Longest frame at Play, 8 starts, Safari: median (range) | 34 (28 to 50) | 30 (25 to 40) |
| Bytes of a first visit | 10,070,878 | 10,026,766 |

The game's picture is the same: the eight stops and 14 views of the walk differ from the package before it by no more than two captures of that package differ from each other. The 117 ms frame came once, at Play, and in none of the 8 starts after it. Behind the title one more frame is drawn when the character arrives: the longest there went from 20 to 42 ms in Safari (medians), under a still picture.

**Optional accounts (Phase 6A)**, measured 2026-12-30 on an Apple M4 Pro (macOS 26.6.2), Chrome 159 headless with Metal, 1440×900 at DPR 1.5, the real bake, `ff175e1` against the working tree with accounts off and on, the three in turn. Five first visits, two walks of six seconds; medians, in ms. Not measured in Safari itself or on the M1:

| | Before | Accounts off | On, guest |
|---|---|---|---|
| Playable | 740 | 742 | 736 |
| Character there | 2,124 | 2,130 | 2,124 |
| Frame p95 / longest | 16.8 / 16.8 | 16.7 / 16.8 | 16.8 / 16.8 |
| Requests / to another host | 23 / 0 | 23 / 0 | 23 / 0 |
| JS of a first visit, gzipped bytes | 426,433 | 426,498 | 427,345 |

Signing in adds about 15 kB once: the dialog (6,223 B), Google's mark (6,566 B) and, on its own page, 2,287 B. On later visits over HTTPS with kept files, a player who is signed in can play after 761 ms against a guest's 757, with the character after 885 against 876, and one request to the account server that nothing waits for.

## Profiling
- `?profile=1` on an ordinary visit: every frame's parts, uploads, shadow redraws and new programs, the ten longest gaps with what is known of them, saved as a file (D-40).
- Debug overlay (`?debug`): FPS, step time, draw calls, triangles, BVH queries per frame.
- The perf run is local on Apple Silicon, because GitHub-hosted runners have no GPU. CI runs the same replay headless only for correctness.
- On a budget breach, fix in this order: draw calls (merge per material) → shadow casters → triangles (simplify) → resolution (DPR cap). Never trade away collision accuracy.
