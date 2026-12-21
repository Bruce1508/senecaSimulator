# Reference analysis: miamiohsimulator.com

Target: public build `4fd512b3e6b2` (inline pack manifest v2), observed 2026-12-20. The inspection was read-only: shipped JS, data packs, and the running page with multiplayer disabled (`?mp=0`). No `/api/*` request was sent (robots.txt disallows it), no account was used, and no target code or asset is reused in this project.

Labels:
- **V** = VERIFIED: seen in shipped code or data, or at runtime. **✓✓** = confirmed by two independent methods.
- **I** = INFERRED: reasoned from evidence.
- **U** = UNKNOWN.

`[E##]` points to [EVIDENCE.md](EVIDENCE.md). Server logic is described only as far as the client shows it.

## 1. Architecture at a glance

```
OFFLINE BAKE (tools not shipped; names seen in data)      CLOUDFLARE STATIC                     BROWSER (three.js r187, WebGL2)
OSM extract ──► build_world.py ──► world.json(+later), world_outer.json        /data/pack/<name>.<hash>.gz     pack loader: fetch → DecompressionStream
USGS 3DEP ────► build_dtm.py ────► dtm.bin (2 m), dtm_outer.bin (20 m)          Cache-Control: immutable 1 y   → transforms → builders (terrain, ground,
LiDAR ────────► lidar_buildings.py ► buildings_lidar.json                                                       roads, buildings, trees, water, sky)
            ├─► build_roofs.py ──► roofs.bin                                     /assets/<chunk>-<hash>.js       → streaming (landmark LODs, rooms, props)
            └─► lidar_trees.py ──► trees.bin                                     1,399 ESM chunks               → gameplay (after/late chunks)
curated ──────► anchors.json, placed.json, styles/npc/games bundles,                                            → services: /api/mp, /api/chat, /api/voice
                npc_bake / npc_cars_bake / bus_bake / tours_bake / mechanics_bake
landmark JS ──► bake_landmarks.mjs ► landmarks/*.lmp (LOD0/1), far.lmp, site.gp, gameplay.bin
modules
all packs ────► pack.mjs + data_index.mjs ► hashed .gz files + manifest (core part inlined in HTML)
```
The tool names are **V**: 25 `tools/*` names are embedded in the shipped data and chunks [E34]. They include offline tests (`game_*_test.mjs`, `npc_test.mjs`, `xp_test.mjs`) and a simulator (`xp_sim.mjs`). Each tool's role is **I**, read from its name and outputs; the tool code is not shipped. The outputs are **V** [E13–E21].

## 2. Stack and frontend architecture

| Item | Finding | Conf. | Ev. |
|---|---|---|---|
| Renderer | three.js r187 (`__THREE__ = "187"`) on a WebGL2 context. Context: `antialias:false`, `stencil:false`, `alpha:true`, `powerPreference:"high-performance"`. | V ✓✓ | E09, E11 |
| Code split | 1,399 ESM chunks with `name-XXXXXXXX.js` hashes and a dynamic-import graph; esbuild-style naming. Total 13 MB. | V / I (bundler) | E04 |
| UI | No React/Vue/Svelte fingerprints. Plain DOM with CSS template strings inside JS. | I (bounded search) | E11 |
| Physics | No Rapier, cannon, Ammo, Jolt or Havok. A custom 2.5-D collision module is used instead. | V | E11, E25 |
| Post-processing | No EffectComposer, FXAA or SMAA. MSAA is off on the default framebuffer. | I / V | E09, E11 |
| Compression libs | A meshopt decoder and a KTX2 loader ship in library chunks; whether they run is unknown. | V present / U used | E11 |
| Offline/PWA | Web manifest only. No service worker, CacheStorage or IndexedDB. | V | E09 |
| Hosting | Cloudflare (`server`, `cf-ray`, `cf-cache-status`) plus the Cloudflare Web Analytics beacon. | V | E08, E10 |
| Quality | Tiers `low`, `medium` and `high`, picked automatically by device heuristics (`deviceMemory <= 2` gives `low`; `navigator.webdriver` is checked). After a recorded crash (`died`) the tier is capped. A `"bare"` mode exists; its trigger is I. Shadow map is 512 px on `low`, otherwise 1024, capped by `maxTextureSize`. Dynamic resolution: `minScale 0.55`, with a 120-sample frame-time window. | V (names, constants) / I (policy) | E23 |

Boot path [E01] V:
1. The HTML holds two inline scripts: a time-of-day poster picker and the pack manifest.
2. If `mp != "0"` it fetches `/api/mp/status`.
3. It imports `campus-home-Q2Y7FNCV.js`, which opens the chat socket (E07). That this chunk also drives the title screen and player counts is I.
4. The world chunks then load. Sizes are V; roles are I, read from identifiers in each chunk.

| Chunk | Size (bytes) | Role |
|---|---|---|
| `app-RL63BKBG.js` | 307,085 | Data loader, `sim.*` materials, terrain, ground painter, buildings, bridges, sky, clouds, shadows |
| `chunk-BTGCT6TQ.js` | 536,745 | three.js r187 |
| `after-UYLWPDXX.js` | 295,060 | Gameplay: NPC barks, cling and traversal |
| `late-PKB5IAY5.js` | 177,359 | World engine, swing and zip lines, multiplayer URL, height-grid queries, pointer lock |
| `landmark-rooms-J5VKADDL.js` | 132,848 | Interiors |
| `chunk-AZLSNPXO.js` | 53,431 | Landmark streamer with a Blob worker |
| `chunk-AFCAH4ZL.js` | 10,472 | Pack loader |
| `core-TX2EQNW6.js` | 33,585 | Multiplayer client |
| `chunk-5T674EFZ.js` | 7,118 | Binary multiplayer codec |
| `chunk-X5FWLAKP.js` | 17,635 | Collision world |
| `chunk-365K5KTZ.js` | 34,483 | Character move step |
| `engine-TN6HE6CB.js` | 54,928 | Audio |
| `campus-R5NE5HQG.js` | 35,923 | Chat and admin |
| `voice-SVYYXQSU.js` | 17,007 | Voice |

The order is V from the capture timeline [E08]; the exact dependency order within boot is I. The time-of-day poster config pins the date to `[2026,10,15]` with UTC−4 and gives a sun angle per phase (day 41.08°, golden 4.81°, blue −5.89°, dusk −4.21°, dawn −15.99°, night −35.18°). It selects WebP posters at 1920, 1280 and 828 px, each with a base64 placeholder [E01] V. The date and offset fit 15 Oct 2026 in EDT (I).

## 3. World generation pipeline (offline bake)

1. **Frame.** A local tangent plane at origin (39.50875, −84.7343):
   - x = Δlon · 85,886.434 m/° and z = −Δlat · 110,574 m/°, with +x east and +z south;
   - coordinates are integer decimetres [E13] V;
   - my own computation (I):
     - kx equals (π/180)·6,378,137·cos(lat0), the value for a sphere of equatorial radius;
     - kz is the length of a meridian degree at the equator;
     - the WGS84 values at 39.51°N are about 86,003 and 111,025 m/°;
     - so the frame is shrunk by 0.14 % east–west and 0.41 % north–south, about 7 m at the core edge;
     - this is self-consistent for play and matters only when external data is aligned to it.
2. **Vector world** (OSM, declared ODbL) [E13] V:
   - counts: 2,915 buildings, 4,782 road ways (350.7 km), 2,285 areas, 414 entrances with yaw, 1,640 points, 208 POIs;
   - simplification tolerances: 0.4, 1 and 0.3 m;
   - rings are CCW for the outer boundary and CW for holes, stored unclosed and delta-coded;
   - non-critical keys (points, POIs, places, barriers, bridges, tree rows) are split into `world+later.json` and loaded later.
3. **Terrain** [E14] V ✓✓ (independent decode reproduced the metadata extrema):
   - near grid: 2 m spacing, 2001 × 1761 cells (4.0 × 3.5 km), stored relative to 280.2206 m NAVD88;
   - outer ring: 20 m spacing, 601 × 601 cells (a ±6 km horizon);
   - encoding, in order:
     1. heights as int16 at 1/50 m (a 2 cm step);
     2. a 2-D predictor: `pred:"plane"`, L+U−UL. The loader also accepts `pred:"med"`;
     3. the residuals zigzag-coded;
     4. stored as a low-byte plane followed by a high-byte plane;
     5. gzip.

     Appendix A of EVIDENCE.md decodes it.
4. **Buildings** [E15, E16] V:
   - OSM footprints plus per-building LiDAR attributes from USGS 3DEP block `OH_StatewideP3_7_B21` (flown 2022-03-21);
   - attributes: `pad`, `h_eave`, `h_rim`, roof class, `pitch`, `ridge_dir`, `dirs`, `towers`, `conf`;
   - of 2,919 footprint records, 2,846 are LiDAR-measured and 73 use a fallback. Roof classes: pitched 2,054, complex 386, flat 266, none 140;
   - `roofs.bin` is built by `build_roofs.py` (magic `MROF`, checked as the integer 1179603533; v1; FNV-1a constants in the loader). It holds roof meshes; if it is missing or invalid, roofs fall back to flat lids;
   - its layout is 8 typed sections (V): a 2,916-entry table (one per building plus one, so I: offsets), per-building 12-float records, and 226,149 vertex triplets stored as int16 with delta and zigzag coding;
   - what each section means beyond that is U.
5. **Trees** [E17] V:
   - 49,275 trees: 49,184 from leaf-off LiDAR (2022-03-21), 81 from OSM, and 10 layout additions;
   - each record is float32 x, z, height and crown radius, rounded to 0.1 m (fixed-point `f:10` in the transform), plus a u8 species hint;
   - LiDAR trees are sorted in Morton order, which gives spatial locality for chunked instancing (I);
   - 60 landmark modules declare their own trees in a separate file (`LMTREES1`, bake 10). These go to the tree system instead of being baked into meshes.
6. **Curated layer** [E18] V:
   - 57 anchors, each with a confidence estimate (0–1);
   - `placed.json`: street furniture "placed from measurements where no map point or rule places it" (3 additions, 29 clears);
   - `styles.bundle`: `archetypes`, `palette` and per-area building styles;
   - `npc.bundle`: `cars`, `cast`, `menus`, `tours`;
   - `games.bundle`.
7. **Landmarks as code** [E19, E20] V:
   - 120 hand-written procedural modules. Each has:
     - a *spec*: id, family, tier, OSM way ids, `frame{x,z,heading,pad_y}`, mount, size, `lods:3`, `sources`, window type;
     - a *build* function `build(ctx, kit)`;
     - a shared *parts kit*: block, box, stairs, shells, sign, liveDoor, openSash, lights, finishFloors;
   - the baked index adds floor `levels`, `pad`, a bounding `box` and a `grade` per landmark;
   - the bake is version 9: LOD0 and LOD1 files per landmark, LOD2 for all landmarks in one `far.lmp`;
   - near geometry totals 1,786,516 triangles (7.86 MB) and far geometry 32,937 triangles; there are 57 interior rooms;
   - spec and build modules are never fetched at runtime; only the baked binaries are [E08] V.
8. **Props as code** [E19] V:
   - a registry of 513 procedural modules, each with triangle counts and bounds per LOD;
   - by family: fixtures 93, plants 89, sports 85, furniture 80, interior 77, props 57, vehicles 25, wildlife 7;
   - LOD count per module: 317 have three, 72 have two, 124 have one; the largest single LOD is 2,432 triangles;
   - props are built at runtime on demand: 3 modules were imported in the first 25 s (V), and this being the general policy is I [E08].
9. **Derived gameplay data** [E21] V:
   - `gameplay.bin` holds 120 concatenated JSON landmark records: collision primitives `col{b,c,p}`, doors, ground patches `pat`, signs, local bounds, a `groundV` hash and warnings;
   - `site.gp` holds clear zones, ground paint and lights per landmark.

The pattern (I): authoritative sources, plus curated overrides, plus content written as code, go through a deterministic bake into content-hashed packs. Only the data is campus-specific.

## 4. Packaging, loading, caching

- **Manifest** V [E01, E07, E12, E35]:
   - manifest v2 lists hash, size and transform per file;
   - the HTML inlines the 20 core entries and keys `v, build, dir, files, assets, chunks, more`. Tiny JSON such as `dtm.json` is embedded whole (`inline`);
   - the full index, `manifest.<hash>.json`, lists 548 files (landmarks, rooms, games, bus);
   - the code holds a fallback `fetch(base+"data/pack/manifest.json",{cache:"no-cache"})`, and that root path returns 404.
- **Preload** V [E35]: the HTML declares `<link rel="preload" as="fetch" crossorigin>` for 8 core packs (`dtm`, `roofs`, `world`, `dtm_outer`, `buildings_lidar`, the landmarks manifest, `styles`, `anchors`) and a font. Downloads therefore start before any JS runs, which explains the +0.07 s start in the timeline.
- **Transforms** V [E12, E20]:
   - `grid` for terrain;
   - `sections` for binaries (delta, zigzag, fixed-point);
   - JSON *bundles* that group small files;
   - byte-range sub-files (`far.lmp` mesh entries carry `off`/`len`);
   - `+later` key splits.
- **Transport** V [E10, E12]:
   - files are pre-gzipped and served as `application/gzip` with no `Content-Encoding`;
   - the client inflates them with `DecompressionStream`;
   - LMP and GP files are gzipped twice.
- **HTTP caching** V [E09, E10]:
   - HTML is `no-cache`;
   - hashed JS and data are `public, max-age=31536000, immutable` and hit the Cloudflare edge cache;
   - there is no app-level cache.
- **Fetch policy** [E07]: requests carry an AbortSignal, and a flag switches them to `cache:"reload"` (V). That the flag marks a retry after a bad response is I.
- **Workers** (V for the code, I for the conclusion) [E08, E09, E22]:
   - landmark loading runs in a Blob worker;
   - the page's own resource timing shows 15 `fetch` entries, while CDP saw 129;
   - so most data requests are made from the worker (I ✓✓, two methods).
- **Boot timeline** (one 25 s run with `mp=0`) V [E08]:

| Time | What loaded |
|---|---|
| +0.07 s | Core packs, in parallel |
| +0.6 s | Manifest, trees, `world_outer`, `+later` files, `far.lmp`, `site.gp`, `gameplay.bin` |
| +0.75 s | `student.pak` |
| +1–3 s | About 100 landmark LOD1 files plus nearby LOD0, then the npc, xp and games bundles |
| +3.6 s | `bus/o1.json` and `HEAD /?now=…` (clock sync) |
| +6 s | `knock.glb` |
| +17–24 s | More LOD0 files (distance-driven, I) |

- **Totals**: 361 transactions, 0 failed [E08] V. At the title screen the JS heap was 294.8 MB and page-visible transfer 4.98 MB; worker transfers are not counted in that figure [E09] V.
- **Core pack sizes (gz)** V [E12]:

| File | Size |
|---|---|
| `dtm.bin` | 1.42 MB |
| `roofs.bin` | 0.78 MB |
| `world.json` | 0.39 MB |
| `dtm_outer` | 0.27 MB |
| `far.lmp` | 0.23 MB |
| `trees.bin` | 0.21 MB |
| `world_outer` | 0.10 MB |

## 5. Terrain and ground

- **Terrain tiles** V names [E23]: they geomorph between levels (`aMorph`, `uNearIndex`, `uTileIdx`) in near and outer layers (`GROUND_NEAR`, `GROUND_OUTER`). Morphing by camera distance is I.
- **Ground colour** V [E21, E23]: painted on a Canvas2D per tile (`paintTile`, `farCover`, `outerCover`). Landmark `site.gp` ground patches (colour, pattern, rectangle) are layered on top.
- **Height patches** [E23]: patch operations set, lower or raise the terrain (V). That they target planes, profiles or roads, and serve building pads, road beds and plinths, is I.
- **Height and ceiling queries** V [E25]: a uniform grid (`start`/`items` arrays) in `late`.
- **Water and grass** V [E23]: water uses a depth attribute. The grass module is imported lazily inside the engine's `idle()` scheduler and given `heightAt` and paint-density callbacks.

## 6. Roads, paths, bridges

- **Roads** V [E13, E23]: OSM ways become ribbon meshes. Road LOD morphs an `aDelta` attribute with `smoothstep(uMorph.x, uMorph.y, distance)`.
- **Bridges** V [E23]: procedural, with source notes attributed to Street View.
- **Car routing** V [E27]: car code filters OSM `highway` classes (motorway through living_street) and uses a 2.6 m lane width.

## 7. Buildings and landmarks

- **Generic buildings** [E23]: procedural facades driven by packed vertex attributes `aDim`, `aWin`, `aDoor`, `aPackA` and `aPackB` (window grid, doors and style in the shader). The attribute names are V; the bit packing is U.
- **Roofs** V [E15, E16]: from the LiDAR roof class, pitch and ridge, plus `roofs.bin` meshes, with flat lids as fallback.
- **LMP1 landmark format** [E20]:
   - layout: `"LMP1"`, u32 header length, JSON header `{v:1, meshes:[{key, lod, n (vertices), m (indices), tris, ib, iz, s, o, min, max, dv{gp, col}, off, len}]}`, then a binary body (V);
   - positions are quantised to 16 bits per axis with a shared scale `s` and origin `o`. Check: king-library's largest extent is 102.31 m, and 102.31 / 65535 = 0.0015611, which equals its `s`. Likewise m = 3 × tris (V arithmetic ✓✓);
   - `ib:2` means u16 indices (I);
   - `iz` and the normal, UV and colour encodings are U.
- **Signs** V [E22, E23]: canvas text in one atlas shared across landmarks, rebuilt only when dirty.

## 8. Interiors

- **Rooms** [E20, E22] V: 57 rooms, each with `l0.lmp`, `.gp` and `.lt` (light file). Rooms stream by distance (`roomD`) against a separate GPU budget (`gpu.rooms`) and are hidden or disposed on exit.
- **Lighting** [E20]: baked lighting is I from the `.lt` files; the `.lt` format is U.
- **Collision** [E25] V: a separate collision space `collision.spaces.interiors` plus a room volume API (`allows`, `lid`, `stand`, `hold`, `clear`).
- **Indoor camera** [E26]:
   - room meshes are voxelised into bit-packed u32 occupancy grids, possibly in a worker (`voxelize`, `createRoomGrids`, `march`, `backOff`, `occHas`) (V);
   - the camera ray-marches and backs off in front of walls, with tunables for min distance, stand-off, fade and a 45° sector (V names, I semantics).

## 9. Rendering pipeline

- **Materials** V [E23]: a custom `ShaderMaterial` family `sim.*` (`fcShade`, `simShade`) with uniforms `uFog` (vec4), `uNight` and `uWindowLight`, an emission gain, and centroid varyings.
- **Lighting** V [E08, E23]:
   - the sun follows the real Eastern-time clock, synced with `HEAD /?now=`;
   - clouds exist; whether they are baked or generated at runtime is I;
   - the sky dome supports reversed depth (`reversedDepth`);
   - night lighting uses a light-pool texture (`uPools`) instead of many dynamic lights, plus window glow.
- **Shadows** [E23]: one shadow map at 512 or 1024 px (V); cascades are U.
- **Batching** V [E23]: InstancedMesh and BatchedMesh are both used.
- **Frame-time hygiene** V [E22, E23]:
   - generators are time-sliced across frames;
   - shaders are precompiled with `compileAsync`, capped at 5 s;
   - CPU vertex arrays are freed after GPU upload (debug flag `keeparrays=1`);
   - geometry and materials are explicitly disposed on eviction;
   - WebGL context loss is handled, and a recorded crash caps the quality tier on the next load;
   - dynamic resolution scales down to 0.55 based on a 120-sample frame-time window (V constants, I control law).

## 10. LOD, culling, streaming

| Content | Near | Mid | Far | Budget / fade | Ev. |
|---|---|---|---|---|---|
| Landmarks | LOD0 ≤ 150 m | LOD1 ≤ 450 m | LOD2 in `far.lmp`, always loaded | GPU cap: near 64 MB (low tier 20), mid 32 MB (low 12); distances × `lmDist` or × 0.8 on the low tier; dithered fades; eviction disposes GPU data | E22 V |
| Interiors | `roomD` | – | – | `gpu.rooms` | E22 V |
| NPC cars | 110 m | 260 m | 420 m | 1.2 s fade | E27 V |
| Bus | 45 m | 160 m | 700 m | 1.5 s fade | E27 V |
| Props | per-LOD bounds and triangle counts in the registry | | | built on demand | E19 V / I |

- **Streamer internals** [E22] V: it tracks camera velocity and a predicted position (`vel`, `pred`, `pvel`). It keeps per-phase timings (plan, apply, evict, signs, gp), plus upload, fade and eviction counters. Using the prediction for prefetching is I.
- **Culling**: frustum culling is I (three.js default). No evidence of occlusion culling (U).

## 11. Character controller, physics, collision

- **Integration** V [E24]: fixed 1/120 s substeps, at most 8 per frame, frame time capped at 0.05 s, at most 0.35 m of movement per step.
- **Body** V [E24]:
   - radius 0.35 m, height 1.8 m, eye height 1.6 m, hand height 1.55 m;
   - step up 0.5 m, step down 0.55 m;
   - slope slowdown starts at 0.2 and is strong at 0.55.
- **Locomotion** V [E24]:
   - speeds: walk 1.8, jog 4.5, sprint 7.5 m/s; speed cap 38;
   - acceleration 36 and deceleration 44 on the ground, air acceleration 13; gravity 22 m/s²;
   - jump height 1.3 m, or 1.7 m when running; coyote time and jump buffer both 0.12 s.
- **States** V [E24]: GROUND, AIR, SWING, ZIP, CLING, VAULT, ROLL. Surface kinds: ground, wall, roof, tree, tower, lamp, virtual.
- **Traversal** V [E24]:
   - swing lines: 65 m range, arc radius 14–45 m, auto-chaining, virtual anchors when no geometry is in range;
   - zip lines: 75 m range at 34 m/s;
   - also climb, mantle, vault and wall-jump.
- **Move step** V [E24]:
   1. integrate;
   2. clamp to `ceilingAt`;
   3. collide horizontally with `collide(x, z, y+STEP_UP, y+HEIGHT, RADIUS)`, which returns a normal, and slide along it;
   4. handle the stuck case;
   5. step up via `groundAt`.

   Result flags: wall 1, ceiling 4, stuck 8.
- **Collision world** V [E25]:
   - wall segments with a vertical span, stored as structure-of-arrays `Float64Array`s (`ax, az, bx, bz, sy0, sy1`), plus vertical cylinders (`cx, cz, cr, cy0…`);
   - kept in a sparse hashed uniform grid with key `((x+16384)&32767)·32768 + ((z+16384)&32767)`;
   - separate `world` and `interiors` spaces; owner-tagged removal (`landmark:<id>:d`);
   - queries: `raycast`, `inside`, `eject`, `waterAt`, `ceilingAt`, footprints and patches.
- **What is not here** V [E11, E27]: no 3D rigid-body engine. Vehicles use their own kinematics with collider, slope and water checks.

## 12. Cameras

- **On foot**: pointer lock, and `CAM_EASE`/`CAM_HOLD` smoothing in `after` (V). The follow model itself is U.
- **Vehicles** V [E26]: distance 7.4 m plus a speed term, look-ahead length 4.4, FOV delta 7, follow 2.2, catch-up 3, idle 0.9 (car). Bike, scooter and horses have the same set of parameters.
- **Indoors**: the voxel back-off camera described in §8.

The in-game photo "camera" and camera roll are a UI feature, not a 3D camera.

## 13. Vehicles, NPCs, gameplay

- **Vehicles** V [E27]:
   - car: substeps of 1/60 s, up to 16 per frame;
   - bike: its own kinematics with a slope factor `SLOPE_K 0.5`;
   - also scooter and horses;
   - bus: 12 seats, 2 doors, 180 s dwell at stops, route from `bus/o1.json`;
   - fleet: plane and helicopter, with 9 m of `ceilingAt` clearance for the helicopter.
- **Traffic** [E27]: NPC car constants (wheelbase 2.8, acceleration 2.5, braking 6, stopping gap 3 m, wait 4 s, look-ahead 14 m) are V. The car-following model is I.
- **Characters** V [E32]:
   - `student.pak` (magic `MSP1`) wraps glTF built by `tools/student_pack.mjs`;
   - it credits Quaternius' "Universal Animation Library 1 and 2" under CC0 1.0. That is an openly licensed library anyone can get from its own source;
   - `knock.glb` holds a `Knock` clip on a skeleton with Unreal-style bone names (`pelvis`, `clavicle_l`, `upperarm_l`…).
- **Systems** V [E33]:
   - NPC barks, tours, wildlife;
   - minigames: billiards, disc golf, diving, sparring, broomball and fishing. Each has its own chunk or an offline test tool (E34); more appear in UI strings;
   - XP, money, inventory, rankings, an in-game phone app;
   - accounts limited to `@miamioh.edu` addresses.

## 14. Multiplayer and services (client side only)

- **Endpoints** [E07, E29] V ✓✓ (regex, plus REA AST for chat, voice and the pack loader):
   - `/api/mp/status`;
   - binary WebSocket `/api/mp/…?room=&v=6&k=`;
   - WebSocket `/api/chat/ws` and `/api/chat/config`;
   - `POST /api/voice/me` (Bearer token), `POST /api/voice/<session>` (JSON) and `POST /api/voice/rec` (audio with an `X-Voice-Meta` header);
   - `/api/progress`, `/api/feedback` and `/api/admin/act`.
- **Rooms and limits** V [E28]:
   - protocol version 6;
   - 8 shards named `campus`, `campus-2` … `campus-8`;
   - defaults `{cap:80, rooms:8, rate:"normal", maxPerAddr:40, seatsPerClient:2, batch:2}`;
   - heartbeat `hb` every 30 s, plus ping and pong;
   - close codes 4000–4014 (IDLE, FULL, BAD, VERSION, FLOOD, SHUTDOWN, SLOW, OFF, BUSY, RESUMED, MANY).
- **Protocol** V [E28]:
   - JSON control messages: hello, say, emote, look, fx, away, name, lv, report;
   - client state packet, 23 bytes, or 29 when flag 16 is set: u8 movement state and flags, u16 yaw (1/65,536 of a turn), 3 × f32 position, 3 × i16 velocity·100, then with flag 16 3 × i16 (target − position)·10, then a u16 sequence/time trailer;
   - server snapshot: a 12-byte header: version nibble 1, rate nibble indexing `[0,1,2,5,10]`, record count, departed count, u16 time, 3 × i16 base position in 16 m units, u8. Then departed IDs (u16), then 17-byte records (23 with flag 16): u16 id, u8 flags, u8 yaw, one u8 scaled by 2 (meaning U), 3 × i16 position/100 relative to the base, 3 × i16 velocity/100, and optionally 3 × i16 target delta/10. At most 255 records, so 6,387 bytes at most;
   - record yaw is 8 bits, and a parity bit carries one flag. Dance index and yaw share a byte;
   - movement states: walk, run, air, swing, zip, cling, climb, glide, sit, dance, idle, slide, vault, roll, scooter;
   - a second binary message type (`2`) places world objects using 16-step speed and heading tables (I: NPCs or vehicles).
- **Interest management** V constants, I semantics [E28]:
   - relevance uses 240 m cells;
   - a player with `y < −500` counts as indoors, so interiors live in their own region below the world. Players inside and outside are mutually irrelevant;
   - send intervals step by distance: 0.02, 0.06 and 0.2 s for ≤100 m, ≤200 m and farther (a second table 0.015/0.04/0.12 s).
- **Smoothing** [E28]:
   - interpolation-delay constants of 70 ms and 15 ms (V); the exact adaptive formula is I;
   - dead reckoning steps swing ropes along a constrained arc (gravity 22, 20 ms substeps), and airborne players ballistically (V);
   - client text is sanitised before sending: NFKC, control and format characters stripped, `<` and `>` replaced with full-width forms (V).
- **Voice and chat** [E29]: client code and strings show WebRTC voice with server-provided ICE, chat moderation, and 30-day recording and chat retention notices (V). Actual server behaviour is U.
- **Server runtime**: Cloudflare is V. Workers, Durable Objects or anything else is U; the client cannot show this.

Multiplayer was not exercised live (see BLOCKERS.md B-01).

## 15. Audio, telemetry, storage

- **Audio** [E30]: the WebAudio graph uses AudioContext, BiquadFilter, Convolver, Oscillator and BufferSource. None of the 1,399 chunks references an audio file, and no audio request appeared in the capture, so audio is probably synthesised procedurally (I).
- **Telemetry** [E31]: the Cloudflare Web Analytics beacon (V). A first-party analytics module with injectable `fetch`/`sendBeacon` transport, `utm_*`/`ref` capture and a guest id in localStorage (V); its endpoint is set at runtime (U).
- **Storage** V [E09]: localStorage keys `miamioh.aid`, `miami.device`, `miamioh.load`, `mo-pic`, `miamioh.look`; sessionStorage `miami.device`.

## 16. Performance strategy (what makes it run)

The reference keeps a 4 × 3.5 km campus interactive in a browser at about 295 MB of heap by combining these choices (each item is V; that they explain the performance is I):

1. Coarse-to-fine boot: core packs first, all landmarks at LOD2, nearby landmarks at LOD1 within about 3 s, LOD0 only within 150 m.
2. Hard GPU byte budgets per LOD band, with eviction and disposal.
3. Quantised meshes and grids, pre-gzipped and decompressed natively.
4. Content-hashed immutable caching at the CDN edge.
5. Worker-side loading and voxelisation; time-sliced generation; idle-time grass; shader precompile.
6. CPU arrays freed after upload.
7. Light pools and window glow instead of many dynamic lights. Baked room lighting from `.lt` files is I.
8. 2.5-D segment and circle collision instead of full 3D physics.
9. Fixed 120 Hz substeps.
10. Device tiers with automatic crash downgrade.

## 17. Reusable patterns vs campus-specific content

| Area | Reusable (pattern / algorithm) | Campus-specific (must be replaced) |
|---|---|---|
| Frame and units | Local tangent plane, integer decimetres, +x east / +z south | Origin, scale factors |
| Bake pipeline | Sources → curated overrides → deterministic bake → hashed packs + manifest | All inputs (OSM area, LiDAR blocks, anchors, placements) |
| Terrain | Two-ring DTM, predictor+zigzag int16 grids, geomorph tiles, height patches | DTM data, patch list |
| Ground | Canvas2D tile painter driven by vector data | Palette, patterns, `site.gp` |
| Buildings | Footprint + LiDAR attributes → procedural facades and roofs; flat-lid fallback | Footprints, heights, styles |
| Landmarks | Content written as code (spec + build + parts kit) baked to quantised 3-LOD meshes | All 120 landmark modules |
| Props | Registry plus runtime procedural modules with LOD metadata | Prop catalogue |
| Streaming | Distance bands, GPU byte caps, dither fades, worker loader | Thresholds tuned to their density |
| Controller | Fixed-step substeps, slide-and-step capsule, 2.5-D collision grid | Traversal tuning (swing and zip are a game-design choice) |
| Interiors | Room packs, separate collision space, voxel camera back-off | All rooms |
| Netcode | Quantised snapshots relative to a base, adaptive interpolation, dead reckoning | Rooms, auth, school email gate |
| Time and sky | Server-synced real time and a sun model | Location, posters |
