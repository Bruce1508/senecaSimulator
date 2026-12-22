# Performance budget

**Reference device:** MacBook Air M1, 8 GB, Safari and Chrome current, 1440×900 CSS px at DPR 2 (canvas capped at DPR 1.5). Numbers are **targets** until M10 measures them.

| Metric | Budget (slice) | Measured how |
|---|---|---|
| Frame time | p95 ≤ 16.7 ms; p99 ≤ 25 ms | Playwright replay of the spawn→goal input recording; rAF deltas, 3 runs |
| Simulation step | ≤ 1.0 ms p95 (60 Hz) | `performance.now()` around `step()`, in a debug overlay and Playwright |
| Draw calls | ≤ 150 | `renderer.info.render.calls`, max over the replay |
| Triangles on screen | ≤ 1.5 M | `renderer.info.render.triangles` |
| Shadow casters | ≤ 60 draw calls | Separate shadow-pass count |
| Download (compressed) | ≤ 15 MB world + ≤ 1 MB JS (gz) | Bake report + Vite build stats |
| Time to playable | ≤ 5 s on 50 Mbit/s, warm CDN | Playwright with network throttling |
| GPU memory (geometry + textures) | ≤ 256 MB | `renderer.info.memory`, plus Safari Web Inspector |
| JS heap | ≤ 300 MB | `performance.memory` (Chrome) |
| BVH build at load | ≤ 100 ms | Timed in the loader. Experiment: 45k triangles in 12 ms. |

## Evidence so far
Navmesh experiment (`research/validation/results/navcheck.json`, one Mac run):
- the slice collision scene of 45k triangles builds its BVH in 12 ms;
- 10,000 ground raycasts take 18 ms;
- the Recast build offline takes 2.0 s.

These show headroom for queries, not frame time.

Time to playable (M6; navigation start to the first frame of the loaded world, `performance.mark("playable")`), measured 2026-12-22 on an Apple M4 Pro (macOS 26.6.2), Playwright 1.66.1 Chromium headless, production build, CDP throttling 50 Mbit/s down, 20 ms latency (`npm run build -- --mode bake && npx playwright test --repeat-each=3 --workers=1 -g loads`):
- real bake (world `2f85847e0c8c7f7e`, 3,163,964 bytes of render GLB): 661.0, 676.8 and 711.0 ms;
- synthetic fixture world (61,144 bytes): 216 ms. CI asserts ≤ 5 s on the fixture in every run.

With the collision GLB loaded and its BVH built (M8), measured 2026-12-22 on the same machine:
- time to playable, real bake, same command and throttling: 1323.8, 1246.1 and 1251.8 ms (`collision.glb` adds 3,389,460 bytes);
- BVH build (the `bvh` measure), real bake collision of 173,230 triangles, production build in Playwright Chromium headless, 7 loads without throttling: 35.1–44.0 ms, median 36.6 ms;
- `step()` on the real bake in the dev server (Chromium, unminified), 19,200 steps of running into walls and the fence: p95 0.40–0.50 ms, max 1.0 ms.

Perf replay with the M11 environment (sun, one 2048² shadow map, sky, fog, 194 instanced trees, hoarding), measured 2026-12-22 on an Apple M4 Pro, 24 GB (macOS 26.6.2), **not the reference M1**. Command: `npm run perf` (Playwright 1.66.1 headless Chromium 161 with ANGLE Metal on the M4 Pro GPU, page cross-origin isolated for a 5 µs clock). It replays the M9 route 3 times on the real bake (world `c63de3bee49d86ed`) at 1440×900, DPR 2, canvas 2160×1350. Worst of the 3 runs; full numbers in `web/perf_report.json`:
- frame time: p95 16.67 ms, p99 16.67 ms (every run vsync-locked at 60 Hz; max 150 ms, once, at load);
- step: p95 0.20 ms;
- draw calls: 25, of which 12 in the shadow pass; triangles: 218,625;
- GPU memory: 21.2 MB (4.4 MB geometry, 16.8 MB shadow map); JS heap: 19.3 MB;
- world: 6,795,028 bytes uncompressed; JS: 192,798 bytes gzipped.

All within budget on the M4 Pro. The M11 acceptance, `perf_report.json` from the reference M1, is still open: run `npm run perf` on an M1 MacBook Air and commit its report. Headless Chromium without the Metal flags draws with SwiftShader on the CPU (frame p95 317–333 ms in a first run); the replay now refuses a software renderer.

## Profiling
- Debug overlay (`?debug`): FPS, step time, draw calls, triangles, BVH queries per frame.
- The perf run is local on Apple Silicon, because GitHub-hosted runners have no GPU. CI runs the same replay headless only for correctness.
- On a budget breach, fix in this order: draw calls (merge per material) → shadow casters → triangles (simplify) → resolution (DPR cap). Never trade away collision accuracy.
