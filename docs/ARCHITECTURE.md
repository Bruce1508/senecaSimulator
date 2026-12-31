# Architecture

Two isolated halves joined by versioned files.

```
pipeline/ (Python + uv, offline) ──► world/<version>/*.glb, manifest.json ──► web/ (TypeScript, browser)
         sources.json, data/raw (not in Git)       content-hashed, schema v1          Vite + three.js
```

Beside them, and not needed by either, stands `api/`, the optional account server (§14, D-44).

The browser never runs GIS code. The pipeline never imports browser code. The only shared file is [`agent.json`](../pipeline/agent.json), which holds player and navmesh dimensions. It is copied into the manifest at bake time, so runtime and pipeline cannot disagree.

## 1. Offline pipeline
See [DATA_PIPELINE.md](DATA_PIPELINE.md). It promotes the validated research code (`osmgeom`, `fetch`, `conflicts`, `navscene` checks) into `pipeline/`, and every stage has a failing check.

## 2. Coordinates and world origin

| Item | Choice |
|---|---|
| Horizontal | EPSG:2952 (NAD83(CSRS) / MTM zone 10). Scale 0.9999 on campus, so distances are ground metres within 0.01 %. |
| Vertical | CGVD2013 (the HRDEM datum) |
| World origin | Fixed for the whole campus, not per slice: E 317,000, N 4,850,700, H 160 m. Every future tile shares it. |
| Runtime axes (three.js) | X = east, Y = up, Z = −north (south). Metres. |
| Precision | The campus spans under 1.2 km from the origin. float32 gives ≤ 0.1 mm there, so no rebasing is needed. |

`world = (E − 317000, H − 160, −(N − 4850700))`. Pipeline and runtime test this one formula against shared fixtures.

## 3. Runtime asset contracts
See [ASSET_CONTRACTS.md](ASSET_CONTRACTS.md). There is one `manifest.json` per world version, with semver `schema`. The loader refuses an unknown major version.

## 4. Scene management and loading
- One `World` module (`web/src/world.ts`, M6): it fetches the manifest, refuses one `isManifest` rejects, checks each GLB's size and sha256 against it, and loads them with `GLTFLoader`. It refuses a manifest with no render or no collision asset. Its `MeshoptDecoder` (it ships with three) decodes the packed render GLBs (stage 11, D-32). It builds one `MeshBVH` over the collision GLB (`StaticGeometryGenerator`, positions only; timed as the `bvh` measure, M8).
- Scenes are plain functions (`loadSlice()`), not a scene graph framework. There are two states, `loading` and `playing`; the completion card is an overlay.
- No streaming in milestone 1: the slice is one load, under 15 MB compressed.
- The public page (D-41, [RELEASE.md](RELEASE.md)): `web/release/index.html` loads the small `src/public.ts`, which opens the page around the game (`src/shell.ts`) and then imports `main.ts`, so a phone is asked before it downloads the game. The steps stand still (`held`) behind the title, the pause menu and the arrival card; the creator opened from one of them goes back to it. `src/lessons.ts` says which first controls the player has used. An error's `cause` (`Fault`) says which message the visitor reads.

## 5. Simulation loop
- Fixed step **60 Hz** (`dt = 1/60`), with an accumulator and at most 5 steps per frame. Excess time is dropped, so a stalled tab does not fast-forward.
- Rendering interpolates the camera between the last two simulated poses, `alpha = acc/dt`.
- Input is sampled into one input frame per step (`web/src/input.ts`): held keys are the same for every step of a frame, and the mouse movement goes to the frame's first step only, so a frame that runs several steps turns the view once. A recording is the JSON array of these per-step frames.
- Pure functions `step(state, input, dt, world)` make the loop deterministic under a recorded input stream, which Vitest and Playwright both replay. Because inputs are per step, the final state does not depend on frame timing (Vitest, M7).
- `web/src/loop.ts` owns the accumulator and the page's only `requestAnimationFrame`; `web/src/sim.ts` holds `step` and `interpolate`. `step` runs the capsule controller (§6–7, M8). A click (not a drag) on walkable ground (a collision hit with normal y ≥ cos 40°) puts the player's feet there, facing the orbit camera's heading; a click on the sky or a wall stays in orbit, and Escape returns to orbit. The orbit view renders on demand; while walking, the loop renders a frame only when the camera moved (the scene is static), except under `?perf`, which renders every frame it times. A world with a `gameplay` block starts the player at its spawn, facing the goal (M9); a click then takes the pointer lock for mouse look.
- `web/src/route.ts` (M9): `replay` runs a recording through `step` from the spawn, and `scoreRoute` scores a walked path as `check_path` does (endpoint and start in plan view, the capsule against the collision mesh and the fence lines, steps under one radius, passages walked mouth, middle, mouth). `?replay=<file>` makes the page feed a recording's frames to the same `FixedStep` loop, 60 steps per rendered frame whatever the clock (so the test's wall time does not grow with render cost), and publish the score on `window.route`; with `?perf` it keeps the real clock.
- `web/src/objective.ts` (M10): the loop steps `play`, which runs `step` and decides the objective inside the simulation: steps counted, the feet's 3D distance to the goal, and the first step within `gameplay.arrival_m` (2 m), latched (D-20). `web/src/hud.ts` only displays it: the distance readout, the completion card with the time (arrival step × 1/60 s), and the attribution screen built from the manifest's `sources`, opened by the Credits button in game or on the card. Both are native `<dialog>`s, so focus, Tab and Escape work without a pointer.

## 6. First-person controller
- A custom capsule: radius 0.30 m, height 1.75 m, eye 1.62 m (from `agent.json`).
- Walk 2.0, jog 4.5, run 8.0 and crouch 1.2 m/s; gravity 9.81 m/s²; fall speed capped at 55 m/s. The constants live in `web/src/sim.ts` and `web/src/traverse.ts` (D-37, D-38).
- **Momentum.** The horizontal velocity closes on the wanted one by a steady part plus a share of what is missing. It moves on the step a key goes down, walks within 0.2 s, runs within 0.6 s, and stops from a run within 0.35 s and 1.1 m. The velocity kept is the one the world allowed, so none builds up against a wall. A climb costs up to 55 % of the pace per metre risen per metre forward, a descent 20 %.
- **Jump.** Take-off at 3.4 m/s: held to the top the feet rise 0.59 m, a tap gives about half. A press up to 0.12 s before landing or 0.1 s after walking off an edge still counts. In the air the player can lean (5 m/s²), not turn about, and not jump again. Landing faster than 6 m/s staggers for up to 0.5 s.
- **Crouch.** The capsule shrinks to 0.64 of its height from the top; it stands up only where the full capsule fits.
- **Vault and climb.** A jump pressed in front of an obstacle whose top is 0.36–1.30 m over the feet looks for a way over in the collision mesh: a face turned at most 50° away, a top, room for the capsule above it, and ground behind (vault: at most 0.85 m deep and 1.15 m high, a drop of at most 1.6 m) or on it (climb: at least 0.35 m to stand on). The way over goes through the same `move` as walking, so it cannot pass through anything, and it stops if something is in the way. Without a way over it is a plain jump. In the runtime collider the construction fence reaches from the bottom to the top of the world, so no climb or roof leads over it.
- **Controls.** WASD or arrows walk, Shift runs, R switches between walking and jogging, Space jumps, vaults or climbs, X switches the crouch, V or the wheel changes the view, C opens the creator, Escape returns to orbit.
- Mouse look via Pointer Lock. Escape pauses.
- No physics engine. The reference studied in research shipped without one, and three-mesh-bvh `shapecast` already gives capsule–triangle contacts. Revisit only if rigid-body props become a requirement ([DECISIONS.md](DECISIONS.md) D-04).

### Avatar and third person (D-35, D-36)
- `sim.ts` stays the only owner of movement. `jump`, `hold`, `jog` and `crouch` are optional fields of an input frame, so a recording without them is still valid.
- `State.lag` is what a stair or kerb moved the feet by in one step; it wears off in tenths of a second and only the drawn eye uses it.
- `web/src/avatar/`: `appearance.ts` (the catalogue of choices, its code and storage), `sdf.ts` (fields and meshing), `body.ts`, `head.ts` (the baked head in `contracts/avatar/head.json`, from `pipeline/avatar_head.py`, fitted to the sculpted body), `wardrobe.ts`, `paint.ts` (what is sculpted, worn and drawn), `pieces.ts` (meshes, colours, weights), `worker.ts`, its helpers `sampler.ts`, `kept.ts` (the last meshes, between visits) and `build.ts` (from an appearance to a skinned mesh), `animate.ts` (motion from feet, yaw and `grounded`), `figure.ts` (the avatar in the world), `creator.ts` (the panel). Nothing in it writes to the simulation.
- `web/src/follow.ts` turns the third-person view behind the player who walks with the keys alone (D-43). It sits between the input and `step`, in the fixed step: it adds the view's own turn to the input's look and turns the held keys back by as much, so `step` stays pure, the way does not bend, and recordings are not touched. `FOLLOW` holds all its tuning. A visitor who prefers reduced motion, and the eye's own view, turn only by hand.
- `web/src/camera.ts` places the view: at the eye, or over the shoulder with every ray against `collision.glb`. What is no wider than a post does not pull it in, but it does not stay inside one. The unseen walls over the fences stop only the player: the camera and clicks use `World.seen`, a second BVH without them. Tree crowns do not collide, so the plant shader opens them around the line from the camera to the player. While the view turns by itself, the camera also looks 0.28 s ahead of the turn and comes in before a wall's edge, not at it.
- `?profile=1` (`profile.ts`) records every frame of an ordinary visit and saves it as a file on the visitor's computer: what the frame did, never which key. Without it a frame pays one check a part.
- The world is playable before the avatar is built. If the build fails the page says so and stays in first person. `?replay=` without `?perf`, and `?stop=`, draw no avatar; `?perf&replay=` waits for it. `?view=first` starts in first person.
- Another player would be a `Motion` (feet, yaw, pitch, grounded, crouch, the vault or climb under way) and an appearance code. Neither is sent anywhere now.

## 7. Collision, slopes, stairs, passages, fences
- **Collision mesh.** A separate, merged, simplified GLB: terrain, building prisms, fence walls and passage roofs. Nothing decorative collides.
- **Resolution.** Each step's move is split into sub-moves of at most half the radius, so a 55 m/s fall cannot pass a zero-thickness roof. After each sub-move, `shapecast` collects the triangles within the radius, and the capsule is pushed out of the deepest first, re-measured after each push, in up to 4 passes (the three-mesh-bvh character-controller pattern). Deepest first stops the shared edge of two coplanar triangles from pushing sideways. A sub-move that still overlaps by more than 1 mm is refused, so the capsule cannot squeeze between opposite walls.
- **Slopes.** A surface is ground if its normal y ≥ cos 40°; a ground contact pushes straight up, so the player does not creep down a walkable slope. A steeper contact pushes only horizontally, so it acts as a wall and the player slides down it.
- **Steps.** When a grounded move is blocked or leaves the ground, climb ≤ 0.35 m by moving the capsule up by the step height, forward by the move plus one radius, then down; the rise must land on ground. OSM `steps` are baked as ramps in collision, while their visuals stay stepped. The slice route is step-free (measured).
- **Ground snap.** Down to 0.4 m while walking, so slopes and kerbs don't cause floating.
- **Passages.** Geometry decides, not code:
  - a tagged passage (`tunnel=building_passage`, `covered=yes`, `indoor=yes`) is carved from the footprint as a corridor (width from `width`, else 3.0 m);
  - its roof slab sits at clearance 3.0 m above the highest ground inside it;
  - inferred passages are carved only if listed in `pipeline/passages.json` with a decision (survey or owner).
- **Fence.** The HWC `landuse=construction` polygon becomes a 2.5 m collision wall plus visual hoarding. No walkable surface exists inside it.

## 8. Navigation and future AI
- Milestone 1 ships **no runtime navmesh**. Recast runs offline in CI to prove the baked collision mesh is traversable from spawn to goal (`navcheck`).
- Navmesh units derive from `agent.json`: cs 0.2, ch 0.05, erosion 0.4 m ≥ the player's 0.30 m, climb 0.35 m, height 1.75 m.
- Every check requires:
  - a complete path;
  - endpoint error ≤ 1 m;
  - 0 m inside construction;
  - 0 m inside solid buildings.
- **Future monster AI.** Ship the Detour navmesh from the same bake (`exportNavMesh`) and run `@recast-navigation/core` in a Web Worker: path queries, plus Crowd if there are several agents. AI gets its own agent profile and navmesh; the player stays on the capsule.

## 9. Lighting, shadows, vegetation, environment
- Light from the sky plus one sun at azimuth 231°, elevation 28° (16:00 in early October, D-31). `web/src/sun.ts` is the only place that names the angle; the sun's direction, the shadow boxes, the sky and the far trees derive from it.
- Sun shadows (D-33), `PCFShadowMap`, both maps a red byte beside 16-bit depth: a **near** 2048² map over a 48 × 48 m box around the view (2.3 cm a texel), moved in steps of 160 texels (3.75 m) and re-rendered only after a step, and a **far** 4096 × 2048 map over the whole slice (`manifest.bounds` on the light's axes), rendered once at load. They are two `DirectionalLight`s; `web/src/chunks.ts` patches one three shader chunk so the first is shaded with the near map, blending into the far one over the outer 10 % of the near box, and the second adds no light. Past the far box the shadow fades out over its outer 5 %.
- Sky (D-34): three's `Sky` addon (Preetham, with clouds), drawn once at load into a 512² half-float cube map that is the scene background, dimmed with `backgroundIntensity`; its shader is too costly to run per pixel each frame. ACES tone mapping. Day only.
- Light from the sky (D-34): a second, 256² capture without the sun disc, above a treeline and the ground, is prefiltered into `scene.environment`. It lights every lit material, plants included, and is what metal and glass mirror; `environmentIntensity` is its one strength. There is no hemisphere light and no per-material `envMap`.
- Fog (D-34): 300–1,000 m by distance to the eye, mixed in linear light before tone mapping, toward a colour that depends on the compass direction: the sky 3° above the horizon towards the sun on one side, away from it on the other, both read once at load from the drawn sky. `web/src/chunks.ts` patches three's fog chunks before the first draw.
- Buildings: `facades.glb`, drawn at bake time from one spec per building in `pipeline/exteriors/` (D-24), is what the runtime draws. The flat-roof prisms of `buildings.glb` stay a bake product (heights, checks) and are not in the manifest. Its PBR textures are generated.
- Ground: over the whole slice `ground.glb` lies on the lidar terrain (D-25): generated concrete, paver, asphalt, lawn and mulch textures, filtered 8× anisotropically. It hides the terrain there; the player walks on the terrain plus the layout's curbs, walls and stair ramps in `collision.glb`. `web/src/wear.ts` breaks up the repeating textures with noise fixed in the world.
- Surroundings: `context.glb` and `context_trees.bin` (D-27) draw what is seen past the slice, out to about 700 m: ground with the City orthophoto, OSM buildings, bridges and lane lines, lidar trees. Nothing there can be reached, and an unseen wall at the slice edge in `collision.glb` keeps the player in.
- Plants (D-28): ten tree and nine bed species are grown at load by `web/src/plants.ts` (stems, limbs, clumps of leaf cards), their leaf sheet is painted by `plantart.ts` and `plantatlas.ts`, and `vegetation.ts` draws them instanced in three levels (near, mid, a pictured quad) that dissolve into one another card by card. `groundcover.ts` puts lawn blades, meadow grass and fallen leaves around the eye, nearest first, so the tuft limit cuts only the far edge. A slow wind moves them, unless the visitor prefers reduced motion. Positions are marked estimated in the manifest; only the slice's trunks are in `collision.glb`.
- Campus objects: `props.glb` (D-29), one node per model and material, instanced; `collision.glb` has a plain solid for each one a person cannot walk through.
- Construction: `hoarding.glb`, the fence wall drawn as blue hoarding along the OSM site boundary. The "construction site" sign decal is not drawn yet.

## 10. Performance
Budgets and the profiling method are in [PERFORMANCE_BUDGET.md](PERFORMANCE_BUDGET.md).

## 11. Testing
See [TEST_STRATEGY.md](TEST_STRATEGY.md). The rule: every measured claim and every bug fix leaves a check.

## 12. Provenance and licensing
- Every manifest asset lists its `sources` ids; the manifest copies each id's licence, URL and pinned sha256 from `pipeline/sources.json` (retrieval dates stay in `data/raw/provenance.json`).
- The attribution screen is generated from the manifest, not hand-written.
- Shipped data is limited to OGL-Canada, ODbL and OGL-Toronto sources whose licence was verified.
- Toronto's sidewalk, parking and tree layers and the City orthophoto are OGL-Toronto. The ground layout, the tree survey and the campus objects are traced from the orthophoto (D-25, D-26, D-29), and a 0.4 m copy of it, recoloured for October, is the texture of the surroundings (D-27); the tree layer is still used for validation only.
- The Seneca map PDF, the Seneca virtual tour and 3D Massing are never shipped.
- ODbL: the derived database (footprints and paths) is offered under ODbL, with credit to OpenStreetMap contributors.

## 13. Extension to the full campus
- Same origin. The campus is cut into 250 m tiles in EPSG:2952, each with its own GLBs and a `tiles[]` entry in the manifest.
- Distance-based loading arrives only when one load exceeds the budget, at about 3× the slice (I).
- The navmesh becomes tiled Recast when AI arrives.
- The HWC opens when its footprint is published or surveyed.

## 14. Accounts (optional)
[AUTH.md](AUTH.md) has the flows, the settings and what is kept.

```
playseneca.online (static) ── fetch, cookie ──► api.playseneca.online (Express) ──► MongoDB
        └── /signin/ ── leaves for ──► Google ── redirect with a code ──┘
```

- **The game does not know of accounts.** `main.ts` hands a finished look to `keep`, lends the wardrobe once the character is there, and says when the player rests; with accounts off these are the old local save and nothing. No account code runs in a frame or in `step`.
- `web/src/account/sync.ts` holds the rules as a class without DOM or network of its own; `panel.ts` draws it. The server is asked only after a click, when a browser that was signed in opens the page, or on return to such a page.
- **One owner of each fact.** The server derives the account from the session alone; the page never names one. Each write is one atomic update filtered on account and revision.
- Sign-in from the title leaves in the same tab when the guest's look is safely stored; from the pause menu, or with a look only in memory, it opens a second tab, and the game asks the server once on return.

## Critical review
What was removed or deferred, and why:
- **ECS, state libraries, scene frameworks:** one player, static world. Plain modules suffice.
- **A physics engine (Rapier, cannon):** no dynamic bodies are needed. BVH capsule collision is proven in three-mesh-bvh examples and in the research reference.
- **Runtime Recast:** nothing uses a navmesh at runtime until AI. Recast stays as an offline check, which saves the WASM download.
- **Streaming and tiling:** the slice is a single load. The contract reserves `tiles[]`; no loader code until needed.
- **KTX2/Basis textures:** textures are small PNGs generated at bake or load time, plus the surroundings' photo. Add KTX2 when texture memory passes 50 % of budget.
- **Codegen for contracts:** a hand-written TS type plus a JSON Schema are tested against the same fixture.
- **A separate Node bake service:** the pipeline writes GLB from Python, and packing them (`experiments/pack.mjs`, glTF-Transform) is the only Node step that changes a shipped file.

Unsupported assumptions to watch:
- Passage clearance is 3.0 m (E): lidar can't see under roofs.
- Flat roofs at lidar p90: pitched roofs are approximated.
- 60 fps on an M1 Air has never been measured; the owner waived the check for `v0.1.0`.
- The HWC fence follows the OSM construction polygon, not the real hoarding line (survey).
- Entrance accessibility (ramps, doors) is untagged in OSM. The step-free route equals the walking route (223.07 m) only because no steps lie on it.
