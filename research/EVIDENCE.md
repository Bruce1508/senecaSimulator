# Evidence register

Collected 2026-12-20 on macOS. All target content was treated as untrusted data:
- downloads were kept in separate directories, and my scripts ran with `python3 -I` from a different directory;
- no prompt-injection text was found in the target;
- I did not run its code, except by loading the public page in a browser.

Labels (as in REFERENCE_ANALYSIS.md):
- **V** = observed directly from the primary source;
- **I** = inferred, or taken from a search-engine summary of the source;
- **U** = unknown.

Workspace paths are temporary; re-run the reproduction steps to rebuild them:
- `$TMPDIR/miami/` holds the target downloads (`raw/`) and the decompressed copies (`dec/`), which are untrusted;
- A temporary session scratch directory (not in the repo) holds my scripts (`tools/`), the REA bundles and the OSM/HRDEM query outputs.

Hashed file names belong to build `4fd512b3e6b2`. A new deploy changes them, so start reproduction from the current `index.html`.

## 1. Tools used

### REA (MCP) tools

| Tool | Calls | Used for | Result / evidence IDs |
|---|---|---|---|
| `search_guidance`, `read_guidance_section` | several | Valid capture options and analysis-view selectors | Capture options are only `after_each_step`, `at_end`, `events`, `network`, `limits`. A `javascript-routes` view exists. |
| `capture_browser_scenario` | 4 | Launch-mode Chromium 159.0.8154.108 on `https://miamiohsimulator.com/?mp=0`, waiting 25 s | Two calls were rejected for invalid keys (`screenshots`, `console`, then `event_families`). One succeeded but recorded only the URL (`ev_f6f9248…`, parent `ev_8cccb046…`). One full run with network, console, screenshot and accessibility tree: summary `ev_1a945af05ec8108b62b007bc5557a4a724d44a0ab9b90050279e26589e3d22a7`, parent `ev_baf2ed8e747587dbbcd34cbc3d6be94022210356022795d181c7743fd4967edb` → E08 |
| `analyze_javascript_application` (structure-only, all 1,399 chunks) | 1 | Static application graph | Summary `ev_c36626977b180b7ef34522a952891af2293f9e41addce371e84e79c69f99c9f5`, parent `ev_6de1878d545abf752e28bdd3a99bcfd6f476781014af0cc254df0c51691f2198`; assets root sha256 `74eae375d2cf41ad84e907c4c2e47dc806cd5e184b60d2410d1736642e30dafd` → E05 |
| `analyze_javascript_application` (semantic, 6 networking chunks) | 1 | Request extraction from the AST, independent of my regex | Summary `ev_4687e2493999d158f881c6b6bb7d467d32f23302c50ea056659f38d5bf5db9d6`, parent `ev_1c76513363f5fe219d8aa019db8c0279b4fbf504572eba950e9d768820739f75` → E07 |
| `inspect_analysis_view` | 3 | Summary view and `javascript-routes` view | One call was rejected (`retain_page` only applies to evidence-json pages). Routes view `ev_8fe2afbaebedc6389b1daf0f74ad31eb5df929b6eeabeabc3cbc071237e4efbb` → E06 |
| `export_evidence_bundle` | 2 | Persist the evidence | `scratchpad/rea-bundle-1.json` (48,604,231 B, 6 records); `scratchpad/rea-bundle-2.json` (167,574,454 B, 9 records, a superset) |
| `reset_investigation` | 1 | Release the session after export | n/a |

### REA tools not used, and why

| Tool | Reason |
|---|---|
| `recover_javascript_sources` | Needs Linux x64, Wakaru and util-linux `prlimit`; this host is macOS. |
| `inspect_web_page`, `analyze_web_bundle`, `observe_web_session` | Need an existing CDP endpoint; launch-mode capture was used instead. |
| `inspect_wasm_artifact` | No `.wasm` is shipped: the crawl pattern matched none. |

### Non-REA tools

- `curl` and `python3 -I` for the crawl, decoders and header checks;
- the Claude browser pane `javascript_tool` for the runtime probe (E09);
- OSM Overpass and the OSM API, Toronto CKAN, NRCan S3, WebSearch, and Context7 for three.js docs.

## 2. Reference evidence (E##)

| ID | Source (paths relative to `https://miamiohsimulator.com`) | Method | Observation | Conf. |
|---|---|---|---|---|
| E01 | `/` (`raw/index.html`, 40,152 B) | curl + Python | Two inline scripts: the time-of-day poster config and `<script id="sim-pack-manifest">` (v2, build `4fd512b3e6b2`). If `mp!=="0"` the page calls `fetch("/api/mp/status")`, then `import("/assets/campus-home-Q2Y7FNCV.js")`. Uses `<canvas id="game">`. | V |
| E02 | `/robots.txt` | curl | `Disallow: /admin/` and `Disallow: /api/`. | V |
| E03 | `/assets/main-RTBRJQAV.js.map`, `/assets/app-RL63BKBG.js.map` | curl | Both return 404, and no `sourceMappingURL` comment appears in any chunk. No public source maps. | V |
| E04 | `/assets/*` | `tools/crawl.py`: regex closure over `/assets/…` references | 1,402 files (1,399 JS, `ui-67f8ed138e.css`, `touch-0be9dbd18e.css`, `app-ef446b98cd.webmanifest`), 13 MB. No `.wasm`, `.ktx2`, `.basis`, `.drc` or audio files referenced. | V |
| E05 | All 1,399 chunks | REA structure-only analysis | 0 parse failures, 3,401,855 AST nodes, 8,662 findings, 16,788 semantic unknowns; coverage partial. | V |
| E06 | All chunks | REA `javascript-routes` view | Page-route candidates `/admin/`, `/privacy/`, `/rules/` (low confidence); no SPA router. | V |
| E07 | `core`, `campus`, `voice`, `campus-home`, `chunk-AFCAH4ZL`, `analytics` | REA semantic analysis; 22 request relations, source ranges sliced from the files | `fetch("/api/voice/me",{POST, Bearer})`; ``fetch(`${W}/api/voice/${e}`)`` (POST JSON); ``fetch(`${W}/api/voice/rec`)`` (POST with `X-Voice-Meta`); `new WebSocket(wss|ws + host + "/api/chat/ws")`; `fetch(base+"data/pack/manifest.json",{cache:"no-cache"})`; `fetch(e, r?{signal,cache:"reload"}:{signal})`; `fetch(e,t)` in core (dynamic URL). REA also labelled about 15 `URLSearchParams.get` and storage `get` calls as endpoints; these are false positives. | V ✓✓ (vs. regex E29) |
| E08 | Runtime capture (REA, `?mp=0`, 25 s) | `capture_browser_scenario` | 361 transactions, 0 failed: 360 to the site and 1 to `static.cloudflareinsights.com`. By type: 210 script, 129 fetch, 12 other, 4 font, 2 xhr. Load timeline as in REFERENCE §4. Spec and build JS for landmarks were never fetched. Only 3 registry prop modules were imported (`campus-building-sign`, `dumpster`, `loaded-bike-rack`). Final accessibility tree: loading bar "Almost there", Play not clicked, chat showing "Campus offline". | V |
| E09 | Runtime probe in the Claude browser pane (fresh tab, `?mp=0`, 20 s) | `javascript_tool` (read-only) | `window.__THREE__ === "187"`; `getContext('webgl2')` is non-null. Context attributes: antialias false, stencil false, alpha true, `high-performance`. MAX_TEXTURE_SIZE 16384. Extensions include ASTC, ETC, S3TC, `WEBGL_multi_draw`, `KHR_parallel_shader_compile`, `EXT_disjoint_timer_query_webgl2`. No service worker (0 registrations), `caches.keys()` is empty, `indexedDB.databases()` is empty. localStorage keys as in REFERENCE §15. `usedJSHeapSize` 294.8 MB. 241 resource entries (207 script, 15 fetch, 2 xhr, 14 link, 3 css), 4.98 MB transfer. Canvas 1024 × 768 at DPR 1; `crossOriginIsolated` false. | V |
| E10 | Response headers | `curl -sI` | HTML: `cache-control: no-cache`. `/assets/main-*.js` and `/data/pack/*`: `public, max-age=31536000, immutable`. All `cf-cache-status: HIT`, `server: cloudflare`. Pack `.gz` files are served as `content-type: application/gzip` without `Content-Encoding`. `/data/pack/manifest.json` returns 404. | V |
| E11 | All chunks | bounded regex fingerprint search (re-run 2026-12-20 for physics, `navigator.gpu`, `getGamepads`, `serviceWorker`, `decodeAudioData`) | `REVISION="187"` present. No hits for react, vue, svelte, rapier, cannon, ammo, jolt, havok, EffectComposer, FXAA, SMAA, `serviceWorker`, `getGamepads` or `navigator.gpu` (no WebGPU path). "cannon" matches only "cannonball"/"Cannonball". meshopt decoder in `chunk-3E3XL64X.js`; KTX2 loader code in library chunks. | V (bounded) |
| E12 | `chunk-AFCAH4ZL.js`, `raw/data/*` | read + Python | Uses `DecompressionStream`. Transforms `grid` and `sections` (delta, zigzag, fixed-point). Bundles; byte-range sub-files. LMP and GP files are gzipped twice. Pack sizes are listed in REFERENCE §4. | V |
| E13 | `data/pack/world.json.78f8e9ee88.gz` | decompress + JSON metadata | Origin, kx, kz, units, axes, ring convention, counts and tolerances as in REFERENCE §3; licence field ODbL. `world_outer` is the 6 km horizon. | V |
| E14 | `dtm.bin.7429e08f46`, `dtm_outer.bin.e6c776ea88`; inline `dtm.json` and `dtm_outer.json` in the HTML manifest | independent decoder (Appendix A), re-run on 2026-12-20 | Metadata: cell 2 m, 2001 × 1761, x0 −2000, z0 −1760, `subtracted` 280.2205582 (NAVD88), min −48.636 at (x 2000, z 1452), max 17.803 at (x −1966, z −774). Outer grid: cell 20 m, 601 × 601, x0 = z0 = −6000. Decoder result: max 17.80 at row 493, column 17, which is exactly (−1966, −774). Min −48.64: 15 cells share it, and the metadata cell (1606, 2000) holds the same value; the decoder reports the first, (1600, 2000). Outer min −69.22 at (415, 598) is an exact match; outer max 40.06 at (398, 56) against metadata column 57 is a tie. | V ✓✓ |
| E15 | `buildings_lidar.json.fcbf365b08` | JSON | 3DEP block `OH_StatewideP3_7_B21`, flight 2022-03-21; per-building fields as in REFERENCE §3. | V |
| E16 | `roofs.bin.dd99465f87`, inline manifest `roofs.bin.transform` | header bytes + loader search | Bytes 0–3 are `MROF` (u32 LE 1179603533, the literal the loader checks); version 1; FNV-1a constants 2166136261 and 16777619 in `app`; flat-lid fallback. The transform lists 8 sections `{o, n, c, b, d, z}`: (96, 2916, 5×4 B, delta), (58416, 2915, 12×4 B), (204168, 226149, 3×2 B, delta+zigzag), (2239512, 226149, 1 B, delta), (2465664, 335694, 1 B, delta), (2801360, 50025, 2 B, delta+zigzag), (2901416, 3284, 4×2 B, delta+zigzag), (2927688, 4227, 4×2 B, delta+zigzag). What each section means is not decoded. | V / U |
| E17 | `trees.bin.591b6d1f9c` (837,680 B), `trees.json.175828e04f`, `landmarks/trees.json` | JSON metadata + size arithmetic | 49,275 records = 49,184 LiDAR + 81 OSM + 10 layout additions. Size: 16 B × 49,275 (f32 x, z, h, r) + 1 B × 49,275 (hint) + 5 padding = 837,680. LiDAR trees in Morton order. Extent ±2000 × ±1760 m; minimum height 4 m; crown cover 459 ha. The `LMTREES1` file lists trees declared by 60 landmarks (bake 10). | V |
| E18 | `anchors.json`, `placed.json`, `styles.bundle`, `npc.bundle`, `games.bundle` | JSON | 57 anchors with confidence and provenance; hand-measured placements; style archetypes and palette; NPC cars, cast, menus and tours. | V |
| E19 | `king-library-NETF7VCV.js` (spec), `king-library-SXHOL73E.js` (build), `_king-library-parts-PRCJ7KX5.js` (kit), `picnic-table-T4W6J7BH.js`, `/assets/manifest-055a2a9e82.json` | read + Python | Spec: `{id:"king-library", family:"landmarks", tier:1, osm:["w183831904"], frame:{x:-290.24, z:-5.6, heading:91.8, pad_y:5}, mount:"free", size:[92.4,21,53], lods:3, …}`. Registry: 513 entries with keys `{id, family, file, name, size, lods[{lod, tris, bounds}]}`; family and LOD counts as in REFERENCE §3; largest is `dive-tower` at 2,432 triangles. 424 registry-named modules are shipped as JS. | V |
| E20 | `landmarks/manifest.json`, `*.l0/.l1.lmp`, `far.lmp` | header parse (Appendix B) | Bake 9; 120 landmarks; near 1,786,516 tris (7.86 MB); far 32,937 tris; 57 rooms, each `l0.lmp` + `.gp` + `.lt`. `king-library.l0`: n 49,884, m 76,461, tris 25,487, ib 2, s 0.0015611490, bounds x −47.2515…55.0584. `far.lmp` entries carry `off`/`len`. | V |
| E21 | `site.gp.gz.227a93ae93`, `gameplay.0c524b4911.bin` | JSON (raw_decode loop) | `site.gp` is `{v:1, landmarks:{<id>:{clear, ground, lights}}}`: 120 landmarks with lights, 119 with clear, 107 with ground. `gameplay.bin` (1,020,584 B raw) is exactly 120 concatenated records `{col{b,c,p}, doors, gp, groundV, id, kind:"landmark", local{min,max}, pat[], signs[], v, warnings?}`. | V |
| E22 | `chunk-AZLSNPXO.js` | read | `Hn=150`, `In=450`; `dist:{near:Hn*(lmDist\|\|(O?.8:1)), mid:In*(…)}`; `caps:{near:(lmNear\|\|(O?20:64))*1048576, mid:(lmMid\|\|(O?12:32))*1048576}`; `gpu:{far, mid, near, rooms}`; dither pool; stats phases; eviction disposes geometry and material; sign atlas; room show/hide; Blob worker. | V |
| E23 | `app-RL63BKBG.js`, `late`, `after`, `chunk-BTGCT6TQ.js` | string extraction (`scratchpad/app_strings.txt`) | `sim.*`, `fcShade`/`simShade`, `uFog`, `uNight`, `uWindowLight`; `aMorph`, `uNearIndex`, `uTileIdx`, `GROUND_NEAR`/`GROUND_OUTER`; `aDelta` + `uMorph` smoothstep; `paintTile`/`farCover`/`outerCover`; height patches (set, lower, raise; plane, profile, follow-road); `aDim`, `aWin`, `aDoor`, `aPackA`, `aPackB`; `uPools`; shadow `low ? 512 : 1024`, capped at `maxTextureSize`; `compileAsync` with a 5 s cap; `keeparrays=1`; `webglcontextlost`; tiers `["low","medium","high"]` with `deviceMemory<=2 → "low"`, a `navigator.webdriver` check and a crash cap via `died`; `"bare"`; dynamic resolution `{minScale:.55, samples:Float32Array(120)}`; grass imported inside `e.idle(async()=>import(grass-ZAKBRO3P.js))`; InstancedMesh/BatchedMesh; "Street View" in bridge notes. The idle check was re-done 2026-12-20: `requestIdleCallback` is absent from `app` and the grass chunk, so the engine schedules this itself. | V |
| E24 | `chunk-365K5KTZ.js` | read | Frozen enums for states and surfaces. Parameter object `P` (RADIUS through WORLD_MAX_Y = 600) with the values quoted in REFERENCE §11. Move step `Et()` flow as described there. | V |
| E25 | `chunk-X5FWLAKP.js`, `late-PKB5IAY5.js`, `landmark-rooms-J5VKADDL.js` | read | Exports `collision={STEP_UP, BODY, cellKey, REG, rayReg, insideReg, add, addFootprint, resolve, move, inside, eject, raycast, waterAt, ceilingAt, remove, removeWalls, stats, spaces{world, interiors}}`. Cell key `(g+16384&32767)*32768+(f+16384&32767)`. SoA fields `ax az bx bz sy0 sy1 / nx nz ssz / cx cz cr cy0…`. Uniform-grid height queries in `late`. Room volume API. | V |
| E26 | `camera-indoor-SUNDDX6B.js`, `camera-room-WTNT46JS.js`, `car/bike/scooter/horses-*.js`, `camera-7ON4W7ZL.js` | read | Indoor exports `{C3P, PREF, createIndoor}` with tunables. Room exports `{MR, backOff, createRoomGrids, march, occHas, voxelize}` with u32 bit grids and a `worker` getter. Car camera: CAM_DIST 7.4, CAM_DIST_K 2, CAM_FOV 7, CAM_LEN 4.4, CAM_LEN_K 0.8, CAM_IDLE 0.9, CAM_FOLLOW 2.2, CAM_CATCH 3. `camera-7ON4W7ZL.js` is the photo-camera UI. | V |
| E27 | `npccars-M6KXNXIT.js`, `bus-46ZFU7ZY.js`, `car-BDVRRJH3.js`, `fleet-VI47QYOF.js`, `bike-XJ2KDUR3.js` | read | npccars `{WB 2.8, RANGES [110, 260], FAR 420, FADE_S 1.2, ACC 2.5, BRAKE 6, STOP_GAP 3, WAIT_S 4, LOOK 14, …}`. Bus `{RANGES [45, 160], FAR 700, STAY_S 180, 12 SEATS, 2 DOORS, …}`. Car classes `motorway, trunk(_link), primary(_link), secondary(_link), tertiary(_link), residential, unclassified, service, living_street, road`; LANE 2.6, SUB_DT 1/60, MAX_SUB 16. A helicopter spot is rejected if `collision.ceilingAt(x,z,y+1) < y+9`. Bike `SLOPE_K:.5`. An earlier note of bike slope thresholds 0.08/0.12 was not found on re-check and is withdrawn. | V |
| E28 | `chunk-5T674EFZ.js` (7,118 B, read in full), `core-TX2EQNW6.js` | read | Codec: version `Gt=6`; shard names; config `{cap:80, rooms:8, …}`; close codes; client packet `At=23`/`St=29` (DataView writes at offsets 0, 1, 3, 7, 11, 15, 21, and len−2); snapshot `D=12`, `X=17`, `H=23`, `It=255`, base ×16; record field offsets n+0…n+21; yaw parity `ge()`; relevance cell `Z=240`, indoor threshold `k=-500`; distance tables `U=[.02,.06,.2]`, `F=[.015,.04,.12]` with `P=100`; swing and air extrapolation `Ve()` with `y=22`, `ft=.02`; text sanitiser. `core` declares `Ls=70`, `Ds=15` beside other timing constants. | V (layout) / I (meaning of constants) |
| E29 | All chunks | regex for `/api/` and `wss?://` | The endpoint list in REFERENCE §14. The multiplayer URL builder is in `late` (outside the REA semantic scope). Chat moderation and 30-day retention notices are UI strings. | V |
| E30 | `engine-TN6HE6CB.js` + all chunks | counts + regex | AudioContext ×4, createBiquadFilter ×5, createConvolver ×1, createOscillator ×5, createBufferSource ×5. Zero `.ogg/.mp3/.opus/.m4a/.wav/.flac/.aac` references in 1,399 chunks; no audio requests in E08. | V (facts) → I (synthesis) |
| E31 | `analytics-MR64NSUR.js` | read + REA E07 | Injectable `fetch` and `beacon` (`navigator.sendBeacon` with a text/plain Blob), `requestIdleCallback`, localStorage guest memory, `utm_source`, `utm_medium`, `utm_campaign`, `ref`. No literal endpoint. | V / U endpoint |
| E32 | `assets/character/student.pak-f62fa6617a.gz`, `knock.glb-d9c7ea92bf` | `grep -a` on the decompressed files | `MSP1`; `student_pack.mjs`; "Universal Animation Library 1 and 2 by Quaternius, CC0 1.0". `knock.glb` contains the clip `Knock` and bones `pelvis`, `Head`, `clavicle_l`, `upperarm_l`, `lowerarm_l`, `hand_l`… | V |
| E33 | `after`, `games.bundle`, `campus`/`signin` chunks | string extraction (`scratchpad/app_prose.txt`) + file search | Strings for minigames, XP, money, inventory, rankings and the phone app. Chunks exist for `broomball`, `discgolf`, `fishing` and `spar`; `billiards` appears in 3 chunks. `@miamioh.edu` appears in `campus` and `chunk-TQCWR3PA`. | V |
| E34 | Decompressed packs, `index.html`, all chunks | `grep -aohE 'tools/[a-z_]+\.(py\|mjs\|js)'` | 25 tool names: `bake_landmarks.mjs`, `build_character.py`, `build_dtm.py`, `build_roofs.py`, `build_world.py`, `bus_bake.mjs`, `data_index.mjs`, `discgolf_course.mjs`, `footprint.py`, `game_{discgolf,dive,fishing,ice}_test.mjs`, `lidar_buildings.py`, `lidar_trees.py`, `lux_shell.py`, `mechanics_bake.mjs`, `npc_bake.mjs`, `npc_cars_bake.mjs`, `npc_test.mjs`, `pack.mjs`, `student_pack.mjs`, `tours_bake.mjs`, `xp_sim.mjs`, `xp_test.mjs`. | V (names) / I (roles) |
| E35 | `index.html` | Python: inline manifest parse + `<link>` scan | Preload `as="fetch" crossorigin` for `dtm.bin`, `roofs.bin`, `world.json`, `dtm_outer.bin`, `buildings_lidar.json`, `landmarks/manifest.json`, `styles.bundle`, `anchors.json`, and a font. Inline manifest keys `v, build, dir, files (20), assets, chunks, more`; `dtm.json`/`dtm_outer.json` embedded via `inline`. The poster map holds 18 WebP keys: 6 phases × `w1920`, `w1280` and `u828`. | V |

## 3. Seneca evidence (S##)

| ID | Source | Method | Observation | Conf. |
|---|---|---|---|---|
| S01 | Overpass API, bbox 43.780,−79.370,43.810,−79.330 | `wr["amenity"~"college\|university"]["name"~"Seneca",i]` | Way **703666033**, centre 43.7966934, −79.3498449. Tags: `amenity=college`, `name=Seneca Polytechnic`, `alt_name=Seneca College - Newnham Campus`, `operator:type=public`, `isced:level=4;5`, `wheelchair=yes`, `wikidata=Q7450279`. Later Overpass calls returned 502 on two instances. | V |
| S02 | `api.openstreetmap.org/api/0.6/map?bbox=-79.3600,43.7905,-79.3395,43.8030` | one GET (5,861,383 B, cgimap 2.1.1, ODbL); ways counted by centroid-in-polygon against way 703666033, nodes by point-in-polygon | See the breakdown below this table. | V |
| S03 | Toronto CKAN API `ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/` | `package_search` / `package_show` | See the breakdown below this table. | V |
| S04 | NRCan HRDEM: `open.canada.ca` package `957782bf-847c-4644-a757-e383c0057995`; S3 `canelevation-dem.s3.ca-central-1.amazonaws.com` | CKAN `package_show`; S3 list-objects-v2; point-in-polygon on project extents; one 16 KB range read | See the breakdown below this table. | V |
| S05 | Ontario Digital Terrain Model (Lidar-Derived), data.ontario.ca | WebSearch summary | Open Government Licence – Ontario; 0.5 m bare-earth raster on GeoHub. A "GTA 2023" DTM entry is listed by a university index. Not opened directly. | I |
| S06 | senecapolytechnic.ca (Newnham campus page, `NH-Campus-Map-2025.pdf`, library trademark FAQ, copyright policy) | WebSearch summaries | 1750 Finch Ave. East, Toronto M2J 2X5, at Finch and DVP/Hwy 404. CITE opened 2019. The map text layer labels CITE, Residence, Parking Garage, Fire Training Centre, Maintenance Shop, Fields & StingDome, buildings 1–10 and areas A–E. Using logos and trademarks needs permission, and nothing may imply endorsement. No public interior floor plans were found; a 360° virtual tour exists. Not opened directly; no download made. | I |
| S07 | Context7 `/mrdoob/three.js` | query-docs | `WebGPURenderer` defaults to the WebGPU backend and falls back to WebGL2 when WebGPU is unavailable; `forceWebGL` pins WebGL2. TSL compiles to WGSL or GLSL. A BatchedMesh example runs on WebGPURenderer. | V (docs) |
| S08 | NRCan news page on lidar coverage | WebSearch summary | Lidar acquired in 2023–2024 covers the whole GTA. Superseded for the campus point by S04. | I |

S02 breakdown (OSM inside the campus polygon):
- campus polygon area 290,012 m²;
- 12 building ways (40,628 m² of footprint): `college` 7, `university` 2, `yes` 2, `apartments` 1;
- 0 buildings with `height`, 0 with `roof:shape` or `min_height`;
- 3 buildings with `building:levels`, plus 8 `building:part` ways with levels;
- 2 named buildings: "Seneca College Residence" and "Centre for Innovation, Technology and Entrepreneurship (CITE)" (5 levels);
- highways: footway 133, service 96 (73 parking aisles), steps 20, unclassified 9, pedestrian 4;
- 15 `entrance` nodes; 34 street lamps; 31 crossings; 11 stops; 1 bus stop;
- 13 parking areas (12 surface, 1 multi-storey); 5 parking entrances; 4 bicycle-parking nodes;
- 19 flowerbeds, 4 `natural=wood`, 0 tree nodes, 1 pitch, 4 picnic tables;
- 0 `indoor` or `level` features anywhere in the bbox; 0 building multipolygons in the bbox;
- building edit timestamps from 2019-01-11 to 2025-09-16.

S03 breakdown (Toronto open data):
- `3d-massing`: OGL-Toronto, refreshed annually (last 2026-12-09); yearly releases from 2016 to 2026 except 2024. The 2026 shapefile zip is 166,226,781 B and the multipatch zip 253,893,971 B. The notes say it is for information and illustration only.
- `topographic-mapping-building-outlines`: OGL-Toronto, refreshed quarterly. Formats CSV, GeoJSON, SHP and GPKG. Complex buildings are drawn as overlapping polygons, one per roof elevation.
- `toronto-centreline-tcl`: OGL-Toronto, refreshed daily.
- `street-tree-data`: licence **not specified**.
- `topographic-mapping-treed-area`: last refreshed 2019.
- `ttc-routes-and-schedules` and `merged-gtfs-ttc-routes-and-schedules`: OGL-Toronto.

S04 breakdown (NRCan HRDEM):
- licence: **Open Government Licence – Canada**;
- 950 lidar projects, each with files `<Provider>-<Project>-1m-{dtm,dsm}.tif|.vrt`, `-coverage.gpkg`, `-extent.geojson` and a thumbnail;
- the campus point lies **inside** `NRCAN-GTA2015`, `NRCAN-York_2019` and `TRCA-GTA_2023`, and **outside** `NRCAN-GTA2014`;
- `TRCA-GTA_2023-1m-dtm.tif` is 26.19 GB and the DSM 28.00 GB; the York 2019 DTM is 13.17 GB and its DSM 14.01 GB;
- the TRCA DTM header shows a cloud-optimised GeoTIFF: `II+` BigTIFF, GDAL `LAYOUT=IFDS_BEFORE_DATA`, 512 × 512 tiles, float32, LZW, 112,023 × 147,972 px, and the server answers range requests with 206 Partial Content.

## 4. Reproduction steps

```bash
curl -sI https://miamiohsimulator.com/ | grep -iE 'cache-control|server|cf-'
```
```bash
curl -s https://miamiohsimulator.com/robots.txt
```
```bash
curl -s -o /dev/null -w '%{http_code}\n' https://miamiohsimulator.com/assets/main-RTBRJQAV.js.map
```
```bash
curl -sI https://miamiohsimulator.com/data/pack/world.json.78f8e9ee88.gz | grep -iE 'content-type|cache-control'
```

- **Crawl (E04).** Save `index.html` to `<ws>/raw/`, fetch the `campus-home` chunk into `<ws>/raw/assets/`, then run `python3 -I tools/crawl.py <ws>/raw`. It repeatedly regex-matches `/assets/<name>.<ext>` inside the fetched JS and downloads anything new, until nothing new appears.
- **Runtime probe (E09).** Open `/?mp=0`, wait 20 s, then evaluate in the page:
  - `window.__THREE__`;
  - `document.getElementById('game').getContext('webgl2')`, which returns the existing context or null without creating one;
  - `getContextAttributes()`;
  - `navigator.serviceWorker.getRegistrations()`, `caches.keys()`, `indexedDB.databases()`;
  - `Object.keys(localStorage)`, `performance.memory`, `performance.getEntriesByType('resource')`.
- **REA (E05–E08).** Call:
  - `capture_browser_scenario` with `{"events":["network","console"],"network":{},"at_end":["screenshot","accessibility"]}`;
  - `analyze_javascript_application` with `{input_path:<ws>/raw/assets, semantic_analysis:"structure-only", detail:"summary"}`;
  - the same tool again with `source_paths` set to the six networking chunks and `semantic_analysis:"complete"`;
  - `inspect_analysis_view` with `{kind:"javascript-routes", collection:"routes"}`.
- **OSM (S01–S02).** The S01 Overpass query, then:

  ```bash
  curl -s -A campus-research 'https://api.openstreetmap.org/api/0.6/map?bbox=-79.3600,43.7905,-79.3395,43.8030' -o campus.osm
  ```

  Then count with ray-casting point-in-polygon against way 703666033.
- **HRDEM (S04).**

  ```bash
  curl -s 'https://canelevation-dem.s3.ca-central-1.amazonaws.com/?list-type=2&prefix=hrdem-lidar/TRCA-GTA_2023'
  ```
  ```bash
  curl -s -r 0-16383 https://canelevation-dem.s3.ca-central-1.amazonaws.com/hrdem-lidar/TRCA-GTA_2023-1m-dtm.tif | strings | head
  ```

  The project extents are GeoJSON in lon/lat.
- **Toronto (S03).**

  ```bash
  curl -s 'https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/package_show?id=3d-massing'
  ```

### Appendix A: terrain decoder (my own code, E14)

Input: the outer gzip removed, w × h int16 values stored as a low-byte plane followed by a high-byte plane.

```python
import sys
path,w,h,div=sys.argv[1],int(sys.argv[2]),int(sys.argv[3]),float(sys.argv[4])
e=open(path,'rb').read(); o=w*h; assert len(e)==2*o
lo,hi=e[:o],e[o:]
def s(i): k=lo[i]|(hi[i]<<8); return (k>>1)^-(k&1)
f=[0]*o; f[0]=s(0)
for g in range(1,w): f[g]=f[g-1]+s(g)
for r in range(1,h):
    m=r*w; f[m]=f[m-w]+s(m)
    for g in range(1,w): m+=1; f[m]=f[m-1]+f[m-w]-f[m-w-1]+s(m)
y=[v/div for v in f]; mn,mx=min(y),max(y)
print(mn,divmod(y.index(mn),w),mx,divmod(y.index(mx),w))
```

Run: `python3 -I decode_dtm.py dtm.bin.7429e08f46 2001 1761 50`, then compare the output with the min/max metadata in the pack manifest.

### Appendix B: LMP1 header read (E20)

```python
import json,struct,sys
b=open(sys.argv[1],'rb').read()
assert b[:4]==b'LMP1'
n=struct.unpack('<I',b[4:8])[0]
h=json.loads(b[8:8+n])
print([(m['key'],m['lod'],m['n'],m['m'],m['tris'],m['s']) for m in h['meshes']])
```
