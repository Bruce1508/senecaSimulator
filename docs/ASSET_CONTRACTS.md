# Asset contracts (schema 1.0.0)

The browser loads exactly one entry point: `world/<hash>/manifest.json`. A JSON Schema at `contracts/manifest.schema.json` and a hand-written TS type at `web/src/contracts.ts` are both tested against `contracts/fixtures/manifest.example.json`, by pytest and by Vitest.

```jsonc
{
  "schema": "1.0.0",                         // semver; loader refuses another major
  "world_version": "2027-01-15+a1b2c3d",    // bake date + git sha
  "frame": { "crs": "EPSG:2952", "vertical": "CGVD2013", "origin": [317000, 4850700, 160], "axes": "x=E,y=up,z=-N" },
  "agent": { "radius_m": 0.30, "height_m": 1.75, "eye_height_m": 1.62, "step_height_m": 0.35, "max_slope_deg": 40 },
  "bounds": { "min": [-250, -20, -200], "max": [250, 60, 200] },
  "assets": [
    { "id": "terrain",   "role": "render",    "uri": "terrain.3f9a1c.glb",   "bytes": 812345, "sha256": "…", "sources": ["hrdem_trca_gta_2023"], "estimated": false },
    { "id": "buildings", "role": "render",    "uri": "buildings.77ab02.glb", "bytes": 412000, "sha256": "…", "sources": ["osm", "hrdem_trca_gta_2023"] },
    { "id": "collision", "role": "collision", "uri": "collision.c01d9e.glb", "bytes": 300000, "sha256": "…", "sources": ["osm", "hrdem_trca_gta_2023"] },
    { "id": "trees",     "role": "instances", "uri": "trees.5e6f.bin",       "bytes": 30480,  "sha256": "…", "sources": ["hrdem_trca_gta_2023"], "estimated": true }
  ],
  "gameplay": { "spawn": [x, y, z, yaw], "goal": { "label": "CITE (Building K)", "position": [x, y, z], "radius_m": 2.0 } },
  "fences": [ { "id": "hwc_site", "polyline": [[x, z], …], "height_m": 2.5, "label": "Construction site" } ],
  "tiles": [],                                // reserved for the full campus; empty in schema 1
  "attribution": [ { "source": "osm", "text": "© OpenStreetMap contributors", "licence": "ODbL-1.0", "url": "…" } ]
}
```

## Files

| Asset | Format | Content rules |
|---|---|---|
| Render GLB | glTF 2.0 binary, `EXT_meshopt_compression`, KHR_mesh_quantization | Node names are `bld:<osm id>` and `terrain`; `extras` carry `{osm_id, height_m, height_source, estimated}`. Materials are PBR colour only in v1. |
| Collision GLB | glTF 2.0, one mesh, positions + indices only, no materials | Triangles face outward; no decorative geometry |
| Trees | Little-endian float32 records `(x, y, z, height)`, 16 B each | World frame |
| Manifest | UTF-8 JSON | Validated in pipeline (pytest) and at load (a type guard on `schema`, `frame`, `agent`, `assets`) |

## Versioning rules
- **Patch:** data refresh, same shapes. **Minor:** new optional fields or assets. **Major:** a renamed or removed field, or a changed frame or units.
- Asset file names contain a content hash, so the CDN caches forever and a new bake never mixes with an old one.
- The runtime reads `agent` from the manifest, never from its own constants, so navcheck and player always agree.
