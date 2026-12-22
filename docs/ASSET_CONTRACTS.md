# Asset contracts (schema 1.0.0)

The browser loads exactly one entry point: `manifest.json`, written by `pipeline/manifest.py` as the last step of `make navcheck`, next to the GLBs in `data/processed/k_cite/`. The JSON Schema [`contracts/manifest.schema.json`](../contracts/manifest.schema.json) is the full contract; the hand-written type and guard `isManifest` in [`web/src/contracts.ts`](../web/src/contracts.ts) cover the fields the runtime reads. Both are tested against [`contracts/fixtures/manifest.example.json`](../contracts/fixtures/manifest.example.json), by pytest and by Vitest. The example is the manifest of the real bake of 2026-12-22; no test compares it with a newer bake.

```jsonc
{
  "schema": "1.0.0",                         // semver; the schema and isManifest refuse another major
  "frame": { "crs": "EPSG:2952", "vertical": "CGVD2013", "origin": [317000, 4850700, 160], "axes": "x=E,y=up,z=-N" },
  "agent": { "radius_m": 0.30, "height_m": 1.75, "eye_height_m": 1.62, "step_height_m": 0.35, "max_slope_deg": 40 },  // agent.json "player"
  "bounds": { "min": [-130.92, 9.419, -91.234], "max": [120.949, 53.878, 217.301] },  // all asset vertices, world frame
  "assets": [
    { "id": "terrain",   "role": "render",    "uri": "terrain.glb",   "bytes": 2914148, "sha256": "d5d3f9cf…", "sources": ["hrdem_trca_gta_2023", "osm"], "estimated": false },
    { "id": "buildings", "role": "render",    "uri": "buildings.glb", "bytes": 249816,  "sha256": "7bf8af6d…", "sources": ["osm", "hrdem_trca_gta_2023"], "estimated": false },
    { "id": "collision", "role": "collision", "uri": "collision.glb", "bytes": 3389460, "sha256": "140991bb…", "sources": ["osm", "hrdem_trca_gta_2023"], "estimated": false }
  ],
  "fences": [ { "id": "construction_0", "polyline": [[x, z], …], "height_m": 2.5, "label": "Construction site" } ],
  "inputs": { "osm": "d5a3d1a6…", "crossval": "d9cc3181…", "hrdem_window": "14793da3…", "agent": "fc6ca4ea…" },
  "sources": [ { "id": "osm", "licence": "ODbL 1.0, (c) OpenStreetMap contributors", "url": "https://…", "sha256": "d5a3d1a6…" }, … ],
  "world_version": "2f85847e0c8c7f7e"       // first 16 hex of the sha256 of the rest of the manifest
}
```

- `assets[].sources` are the ids each bake stage records in `bake_report.json`; `sources[]` holds the licence, URL and pinned sha256 of each cited id from `pipeline/sources.json`, for the attribution screen to be generated from (`isManifest` does not check `sources`, `fences` or `inputs` yet).
- `inputs` are the sha256 of the files the GLBs were baked from (`terrain.bake_inputs`, also in each GLB node's extras). They can differ from the source pins: the HRDEM window is hashed as the three files the bake reads, and a fixture bake reads an extract.
- `uri` is a file name in the manifest's directory (no `/`, no leading `.`). Content-hashed names come with stage 11 (pack).
- `manifest.py` refuses a GLB node that records other inputs than the run, a `bake_report.json` entry whose size or sha256 is not the GLB's, a failed bake check (glTF validator included), a `navcheck.json` that failed or was computed on other inputs or another `collision.glb`, a source id missing from `sources.json`, and anything the schema rejects.
- `make bake` and `make navcheck` delete the old `manifest.json` before their first step, and `make navcheck` writes the new one only after the K/CITE route passed on these GLBs. A manifest therefore means every bake check and the route passed.
- Not in schema 1: `gameplay` (spawn, goal; stage 10, M9), `trees` (M11) and `tiles` (full campus). Each arrives as an optional field, a minor version.

## Files

| Asset | Format | Content rules |
|---|---|---|
| Render GLB | glTF 2.0 binary; `EXT_meshopt_compression` and KHR_mesh_quantization from stage 11 (pack), plain until then (D-17) | Node names are `bld:<osm id>` and `terrain`; `extras` carry `{osm_id, height_m, height_source, estimated}`. Materials are PBR colour only in v1. |
| Collision GLB | glTF 2.0, one mesh, positions + indices only, no materials | Triangles face outward; no decorative geometry |
| Trees | Little-endian float32 records `(x, y, z, height)`, 16 B each | World frame |
| Manifest | UTF-8 JSON | Validated by the schema when written (`manifest.py`) and in pytest, and at load by `isManifest` (`schema`, `world_version`, `frame`, `agent`, `bounds`, `assets`); `loadWorld` also refuses a GLB whose size or sha256 differs |

## Versioning rules
- **Patch:** data refresh, same shapes. **Minor:** new optional fields or assets. **Major:** a renamed or removed field, or a changed frame or units.
- From stage 11 (pack), asset file names contain a content hash, so the CDN caches forever and a new bake never mixes with an old one. Until then `world_version` changes with any asset hash.
- The runtime reads `agent` from the manifest, never from its own constants, so navcheck and player always agree.
