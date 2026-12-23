# Asset contracts (schema 1.3.0)

The browser loads exactly one entry point: `manifest.json`, written by `pipeline/manifest.py` as the last step of `make navcheck`, next to the GLBs in `data/processed/k_cite/`. The JSON Schema [`contracts/manifest.schema.json`](../contracts/manifest.schema.json) is the full contract; the hand-written type and guard `isManifest` in [`web/src/contracts.ts`](../web/src/contracts.ts) cover the fields the runtime reads. Both are tested against [`contracts/fixtures/manifest.example.json`](../contracts/fixtures/manifest.example.json), by pytest and by Vitest. The example is the manifest of a real bake of 2026-12-22, still on schema 1.2.0; no test compares it with a newer bake.

```jsonc
{
  "schema": "1.2.0",                         // semver; the schema and isManifest refuse another major
  "frame": { "crs": "EPSG:2952", "vertical": "CGVD2013", "origin": [317000, 4850700, 160], "axes": "x=E,y=up,z=-N" },
  "agent": { "radius_m": 0.30, "height_m": 1.75, "eye_height_m": 1.62, "step_height_m": 0.35, "max_slope_deg": 40 },  // agent.json "player"
  "bounds": { "min": [-130.92, 9.419, -91.234], "max": [120.949, 53.878, 217.301] },  // all asset vertices, world frame
  "assets": [
    { "id": "terrain",   "role": "render",    "uri": "terrain.glb",   "bytes": 2914148, "sha256": "d5d3f9cf…", "sources": ["hrdem_trca_gta_2023", "osm"], "estimated": false },
    { "id": "facades",   "role": "render",    "uri": "facades.glb",   "bytes": 2672804, "sha256": "f75f81cc…", "sources": ["osm", "hrdem_trca_gta_2023"], "estimated": true },
    { "id": "collision", "role": "collision", "uri": "collision.glb", "bytes": 3389460, "sha256": "140991bb…", "sources": ["osm", "hrdem_trca_gta_2023"], "estimated": false }
  ],
  "fences": [ { "id": "construction_0", "polyline": [[x, z], …], "height_m": 2.5, "label": "Construction site" } ],
  "inputs": { "osm": "d5a3d1a6…", "crossval": "d9cc3181…", "hrdem_window": "14793da3…", "agent": "fc6ca4ea…" },
  "sources": [ { "id": "osm", "licence": "ODbL 1.0, (c) OpenStreetMap contributors", "url": "https://…", "sha256": "d5a3d1a6…" }, … ],  // the attribution screen
  "gameplay": {                              // optional, schema 1.1 (M9); only a world whose route passed has one
    "spawn": { "osm_node": "13095098020", "position": [-62.373, 10.573, -18.936] },   // navcheck's start, world frame
    "goal":  { "osm_node": "10223122908", "position": [75.861, 12.064, 111.77] },     // the K/CITE entrance, one radius off the wall
    "passages": [ { "osm_way": "1227543906", "building": "bld:703666025", "centreline": [[x, z], …], "width_m": 3.0 }, … ],
    "acceptance": { "start_error_m": 1.0, "endpoint_error_m": 1.0, "construction_m": 0.0, "building_m": 0.0, "clearance_tol_m": 0.01 },
    "arrival_m": 2.0                         // optional, schema 1.2 (M10): the objective's arrival radius around the goal
  },
  "world_version": "c1b6444dacad3c25"       // first 16 hex of the sha256 of the rest of the manifest
}
```

- `gameplay` (schema 1.1, `manifest.py` from `navcheck.json`): spawn and goal are the points navcheck routed between (the slice's OSM nodes, moved one player radius off any wall, heights from the DTM), rounded to 1 mm; `passages` are the carved passages (`collision.walls`), each centreline the way inside its footprint in world (x, z), with the corridor width; `acceptance` is `agent.json`'s plus `navscene.CLEARANCE_TOL_M`, so the browser scores a walk as `check_path` scores a navcheck path. `arrival_m` (schema 1.2, `manifest.ARRIVAL_M`, 2 m) is the objective's trigger: the player arrives on the first fixed step whose feet are within it of the goal, in 3D (`web/src/objective.ts`); a schema 1.1 block without it has no arrival. The synthetic fixture has no gameplay block, and the page then starts in orbit with no objective.
- `assets[].sources` are the ids each bake stage records in `bake_report.json`; `sources[]` holds the licence, URL and pinned sha256 of each cited id from `pipeline/sources.json`, from which the attribution screen (M10) lists every source with its licence, URL and pin. Each licence string carries the attribution the licence asks for (OGL-Canada's "Contains information licensed under the Open Government Licence – Canada"). `isManifest` checks `sources` (non-empty, `url` https only, since the screen links it), not `inputs`.
- `inputs` are the sha256 of the files the GLBs were baked from (`terrain.bake_inputs`, also in each GLB node's extras). They can differ from the source pins: the HRDEM window is hashed as the three files the bake reads, and a fixture bake reads an extract.
- `uri` is a file name in the manifest's directory (no `/`, no leading `.`). Content-hashed names come with stage 11 (pack).
- `manifest.py` refuses a GLB node that records other inputs than the run, a `bake_report.json` entry whose size or sha256 is not the GLB's, a failed bake check (glTF validator included), a `navcheck.json` that failed or was computed on other inputs or another `collision.glb`, a source id missing from `sources.json`, and anything the schema rejects.
- `make bake` and `make navcheck` delete the old `manifest.json` before their first step, and `make navcheck` writes the new one only after both navcheck paths (walkway route and shortest) passed on these GLBs. A manifest therefore means every bake check and the route passed.
- `fields` and `kinds` (schema 1.3, instances assets only): the float32 values of one record, always starting `x, y, z, height, radius`, and the species names that its `kind` value indexes. An asset without `fields` has 5-value records. A `kind` field without `kinds`, or `kinds` without that field, is refused on both sides.
- Trees (M11) needed no new field: `trees.bin` is an asset with role `instances` and `estimated: true`, and `hoarding.glb` one with role `render` and `estimated: true`, both allowed since schema 1.0. The page loads every `render` GLB and the `instances` assets with ids `trees`, `shrubs` and `context_trees`, checking size and sha256 as for the GLBs.
- Not in schema 1: `tiles` (full campus). It arrives as an optional field, a minor version, as `gameplay.arrival_m` did in 1.2 and `fields` in 1.3.

## Files

| Asset | Format | Content rules |
|---|---|---|
| Render GLB | glTF 2.0 binary; `EXT_meshopt_compression` and KHR_mesh_quantization from stage 11 (pack), plain until then (D-17) | Node names are `bld:<osm id>` and `terrain`; `extras` carry `{osm_id, height_m, height_source, estimated}`. Materials are PBR colour only (`buildings.glb`, `terrain.glb`). |
| Facades GLB | glTF 2.0, KHR_mesh_quantization, render-only: the exterior of every building of the slice, drawn instead of `buildings.glb`, which the manifest no longer lists (D-24). One node per material (`exterior/<material>`), at most 16, with vertex colours for the building's own hues. Every vertex has a normal and a `TEXCOORD_0`; materials are PBR (`metallicFactor`, `roughnessFactor`) with at most one embedded PNG base-colour texture (generated at bake time, never a photograph or a crop of one) | `extras` carry `{estimated: true, material, shadow, inputs}`; `shadow: false` marks a node that casts no shadow. Never in `collision.glb`. Stage 7b fails on a building without an exterior, a drawn surface more than 0.35 m in front of the collision wall 0.6 m or 1.0 m above the ground, a collision wall with nothing drawn from there to 0.6 m behind it, a wall with over 25 m² missing, or blank without a stated reason, a flat roof more than 1.0 m off the lidar median (a curved one: off the lidar p90), anything more than 4 m outside every footprint, or more than 16 nodes, 120,000 triangles or 4,500,000 bytes. |
| Ground GLB | glTF 2.0 with KHR_mesh_quantization (positions uint16 on a 5 × 1 × 5 mm grid shared by all nodes, normals int8, texture coordinates int16) and KHR_texture_transform: the ground of `pipeline/ground.json`, one node per material (`ground/<material>`). Every vertex has a normal; a textured material also has one embedded PNG generated at bake time (≤ 512²). `COLOR_0` tells the kinds of one material apart (old and new asphalt, red and grey pavers) | `extras` carry `{estimated: true, height_source, shadow, inputs}`; no node casts a shadow. Drawn only: its curbs, walls, seating tiers and stair ramps are repeated in `collision.glb`. `bake_report.json` (`ground.features`) says per feature whether its outline is verified or estimated, and from which sources |
| Collision GLB | glTF 2.0, one mesh, positions + indices only, no materials | Triangles face outward; no decorative geometry. Includes tree trunks, the solids of `props.json` and the unseen wall at the slice edge |
| Hoarding GLB | glTF 2.0, one node `hoarding`, the fence wall of `collision.glb` with a PBR colour; `extras` carry `{height_source, estimated: true, inputs}` | Exactly the collision fence's triangles (stage 6 check) |
| Props GLB | glTF 2.0 with KHR_mesh_quantization and EXT_mesh_gpu_instancing where a model repeats: the objects of `pipeline/props.json`, nodes `props/<model>/<material>`, or `props/<material>` for models drawn once | `extras` carry `{estimated: true, shadow, inputs}`. At most 32 nodes, 700,000 bytes and 14 shadow casters. Each object stands within 1 cm of the drawn ground, off buildings, entrances, trunks and the walk |
| Context GLB | glTF 2.0: the surroundings, at most 6 nodes; `context_ground_near` carries its class mask (`context_kinds`: red asphalt, green other paving, blue photo only) as an occlusion texture of strength 0, which `web/src/wear.ts` reads | Render only; overlaps the slice by 0 m² and joins its edge vertex for vertex. With `context_trees.bin` at most 2,200,000 bytes. Absent from the CI fixture, which has no campus orthophoto |
| Trees, shrubs, context trees | `trees.bin`, `shrubs.bin`, `context_trees.bin`: little-endian float32 records `(x, y, z, height, radius, kind)`, 24 B each (`pipeline/instances.py`; layout in the manifest's `fields` and `kinds`); `y` is the plant's base on the terrain (trees) or on `ground.glb` (shrubs) | World frame; `estimated: true`. Trees: none in a footprint, the construction site, on modelled paving or within 2 m of a mapped entrance. Shrubs: whole radius on planted ground, and the player's radius clear of every mapped walkway |
| Manifest | UTF-8 JSON | Validated by the schema when written (`manifest.py`) and in pytest, and at load by `isManifest` (`schema`, `world_version`, `frame`, `agent`, `bounds`, `assets`, `fences`, `sources`, and `gameplay` when present); `loadWorld` also refuses a GLB whose size or sha256 differs |
| Recording | UTF-8 JSON array of input frames `{forward, right, run, yaw, pitch}`, one per 60 Hz step | Checked by `isRecording` before a `?replay=` runs; `web/e2e/route.json` is the slice route (M9) |

## Versioning rules
- **Patch:** data refresh, same shapes. **Minor:** new optional fields or assets. **Major:** a renamed or removed field, or a changed frame or units.
- From stage 11 (pack), asset file names contain a content hash, so the CDN caches forever and a new bake never mixes with an old one. Until then `world_version` changes with any asset hash.
- The runtime reads `agent` from the manifest, never from its own constants, so navcheck and player always agree.
