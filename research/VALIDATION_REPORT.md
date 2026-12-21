# Validation report (Phase 2.5)

Date: 2026-12-21. Every number below is **measured** by the scripts in [validation/](validation/) unless it is marked **(E)** for estimate or **(U)** for unverified. Raw results: `validation/results/{audit,conflicts,crossval,navmesh_experiment}.json`.

**Verdict.** The data is ready for a **K/CITE vertical-slice bake**, exterior geometry only, with four conditions (§8). It is **not** ready for a full-campus bake: the Health & Wellness Centre (HWC) footprint exists in no dataset, and the City's 3D Massing is stale or coarse on campus.

## 1. Inputs and provenance

`make fetch` downloads every input into `data/raw/<source>/`, which is outside Git. It checks sha256 and writes `validation/provenance.json`.

| Source | Pinned sha256 | Clean re-fetch vs Phase 2 copy |
|---|---|---|
| HRDEM TRCA-GTA_2023 DTM/DSM window | 70f81c48… | **Byte-identical** |
| Toronto trees (layer 10) | 06cd581a… | Byte-identical |
| Toronto building outlines (layer 2) | d18909d1… | Differs (live layer). The server counts 1,295 features; the query returns 1,296 unique OBJECTIDs. Recorded in `note`. |
| Toronto parking (layer 13) | 30ba8f75… | Differs (live layer) |
| OSM bbox | d5a3d1a6… | 49 bytes larger than the Phase 2 copy (live edits) |
| 3D Massing 2026 SHP zip (166,226,781 B) | 051d6131… | New this phase |
| Seneca NH-Campus-Map-2025.pdf (73,231 B) | c0ea6309… | New this phase. Reference only, never redistributed. |

**Reproduction.** The Phase 2 audit was re-run from the clean fetch. Every Phase 2 value is unchanged; the only differences are 3 new hole and relation counters. The live-layer drift does not touch the campus statistics.

## 2. Frames, datums, dates and alignment

| Item | Result |
|---|---|
| HRDEM horizontal frame | EPSG:3979. Scale k = 1.02344 and grid convergence −14.098° at the campus; both are removed in the bake. |
| HRDEM vertical datum | **CGVD2013** (NRCan HRDEM Product Specification ed. 1.7, 2026-05-19). The files carry no vertical CRS tag. |
| CGVD2013 − CGVD28 at the campus | **−0.383 m** (PROJ with NRCan grids) |
| 3D Massing CRS | **EPSG:3857**, despite the `_WGS84` file name. Polygon Z, 3,221,737 features. |
| Massing base − lidar DTM (per tier) | **−0.07 m** median, p90 absolute deviation 1.74 m. Consistent with CGVD2013; a CGVD28 base would show about −0.45 m. |
| Toronto 2021 base − lidar DTM (per tier) | −0.50 m median, p90 0.37 m. Phase 2's −1.46 m used a different statistic: whole-piece median instead of the own-tier p10. |
| Lidar flight date | **(U)** Only the TIFF tag (2023-05-11) exists. The extent GeoJSON and coverage GPKG carry no dates. |
| Horizontal alignment vs lidar flat roofs | Searched ±5 m in 1 m steps. Best shifts: OSM 1.38 m (IoU 0.568 → 0.575), Toronto 2021 0.98 m (0.421 → 0.421), Massing 0.98 m (0.493 → 0.494). The IoU gains are ≤ 0.007, so there is **no systematic offset**; residuals are within 1 lidar cell and outline generalisation. |

## 3. Building geometry cross-validation

### Coverage of the 12 OSM campus buildings

`cover` is the fraction of the OSM footprint covered.

| OSM | Ref | Lidar p90 (m) | Massing cover | Massing h (m) | Massing − lidar p90 | Toronto 2021 cover |
|---|---|---|---|---|---|---|
| 703666020 | **K / CITE** | 32.28 | **0.00** | — | — | **0.00** |
| 1424670821 | **Parking Garage** (map label falls inside it) | 14.10 | 0.98 | 21.4 | +7.30 | **0.00** |
| 27647897 | Residence | 41.56 | 0.96 | 53.1 | +11.54 | 0.97 |
| 703666022 | A | 15.30 | 0.99 | 26.3 | +11.00 | 0.99 |
| 662498842 | B | 19.02 | 0.99 | 24.5 | +5.48 | 0.99 |
| 703666023 | D | 20.14 | 0.82 | 24.5 | +4.36 | 0.82 |
| 703666026 | E | 9.41 | 0.96 | 12.6 | +3.19 | 0.96 |
| 703666021 | C | 17.62 | 0.97 | (n/a: no piece mostly inside) | — | 0.97 |
| 703666025 | 68 m² link | 8.95 | 0.85 | (n/a) | — | 0.77 |
| 1068689376 | 181 m², 2 levels | 8.79 | **0.00** | — | — | 0.75 |
| 160435143 / 160435144 | small | 7.31 / 6.75 | 0.92 / 0.98 | 4.1 / 7.3 | −3.21 / +0.55 | 0.92 / 0.98 |

### Height accuracy per roof tier

A tier is the part of a piece not covered by a higher piece. The reference is the lidar DSM p50 over the tier, eroded 1 m.

| Dataset | Tiers | Roof − DSM median | \|err\| p90 | Within 2 m after removing bias |
|---|---|---|---|---|
| Toronto 2021 outlines | 9 | +1.63 m | 15.11 m | 55.6 % |
| 3D Massing 2026 | 13 | **+6.38 m** | **49.65 m** | **23.1 %** |

**Why Massing fails on campus.** The "City Planning" source assigns **one height per building ID to every piece**. The Residence (ID 2072) has 87 pieces, all 53.1 m, including its roughly 6 m podium; the lidar tower p90 is 43.1 m. The whole A–E complex is one ID (25576) with a 30,703 m² main piece. Massing keeps no roof tiers on campus, and its heights are the building maximum.

**Footprints.** Massing vs OSM: IoU 0.600. Massing vs Toronto 2021: IoU 0.693, symmetric difference 15,496 m². No dataset has an inner ring on campus: OSM 0 relations and 0 holes, Toronto 0, Massing 0. The parser now keeps holes and multipolygon relations, which unit tests cover.

## 4. Missing, outdated or wrong geometry

| Finding | Evidence | Status |
|---|---|---|
| **K/CITE is absent from both City datasets** | Massing and Toronto cover 0.00. Present in OSM and lidar (p90 32.3 m). | Measured |
| **The "4-storey north building" is the Parking Garage** | The map-label georeference puts "Parking Garage" inside OSM 1424670821. Absent from Toronto 2021, present in Massing and the 2023 lidar, so it was built between those captures. Three service roads end 9.9–16.7 m inside it: they are ramps. | Measured; date range (E) |
| **Massing 2026 is stale on the HWC site** | Massing building 2022 (12.6 m, 5,934 + 1,041 m², 90–95 % inside `landuse=construction`) and lidar p50 8.6 m there in 2023 match the old F/G/H block, closed in 2024 (Phase 2). | Measured |
| **HWC footprint is unknown** | The "Future Health & Wellness" label projects into the construction area (distance 0 m; nearest building E at 6 m). No dataset has a footprint. Published 3 storeys / 15 m. | Footprint (U); height (E) |
| **Unidentified structure, 7,273 m²** | In Massing only, at −79.34663, 43.79719, 11 m from the garage. Lidar p50 16.1 m, so it stood in 2023. Not in OSM. | Measured; identity (U), check imagery |
| 1068689376 missing from Massing | Cover 0.00; Toronto 0.75 | Measured |
| StingDome | The map label falls on pitch 31804369 (0 m). There is no building polygon anywhere. The lidar blob is 2,022 m² at nDSM 20.8 m (Phase 2). | Footprint from lidar (E); season (U) |

**Map georeference.** A similarity fit of the 7 building labels to OSM centroids gives RMS 22.6 m and a leave-one-out maximum of 54.6 m (Residence). The Seneca map is **schematic**: use it for names and identities, never for positions.

## 5. Path–building conflicts (review item 1)

`conflicts.py` works in EPSG:2952 and reports overlaps longer than 1 m. Each overlap is classified from tags, the entrance position and lidar roof cover along it. Nothing is deleted or rerouted. Lengths can differ from the independent review's because of method; ours are line ∩ polygon in ground metres.

| Building (review figure) | Path | Our overlap | Tags | Lidar along the overlap | Class → decision |
|---|---|---|---|---|---|
| 1068689376 (≈10.31 m) | footway 1424670898 | 5.49 m | none | roof 100 %, nDSM 8.4 m | untagged pass-through under a roof → **covered passage below an elevated 2-level link** (I). Keep it walkable and survey the tagging. |
| | footway 1424670899 | 5.29 m | none | roof 100 %, 8.6 m | same; the two untagged paths total 10.78 m ≈ the review's figure |
| | footway 1228588848 | 5.34 m | `covered=yes` | roof 100 % | tagged passage → keep |
| 27647897 Residence (≈4.47 m) | footway 1424670807 (sidewalk) | 6.51 m | `footway=sidewalk` | roof 100 %, nDSM 6.0 m (podium or canopy, not the tower) | untagged pass-through → **covered entry along the podium** (I). Keep and survey. |
| | service 1227539715 | 8.49 m | `covered=yes`, `access=private` | roof 100 % | tagged passage (drop-off) → keep, vehicles only |
| 703666025 (≈1.45 m) | footway 1227543906 | 3.37 m | `tunnel=building_passage` | roof 100 %, 19.8 m | tagged passage with an entrance within 3 m → **correct mapping**; the navmesh must carve it |
| 1424670821 garage | 3 service ways | 79.98–139.3 m in total; depth 9.9–16.7 m | none | roof 100 % | terminates inside, no entrance node → garage ramps; add an entrance tag, don't delete |
| 31619840 (off campus) | footway 1424907369 | 5.39 m | none | **no roof** (nDSM 0.19) | footprint over-drawn or an open passage; outside the slice |

Other conflicts:
- 27 path segments inside the construction area (exclude from the default network);
- 3 entrances inside it (stale);
- 0 entrances more than 1 m off a wall;
- 0 building–building overlaps over 1 m².

## 6. Pedestrian network sufficiency

| Network | Length | Components | Largest share | Boundary crossings |
|---|---|---|---|---|
| Walk-only | 8,203 m | 5 | 93.6 % | 19 |
| Walk + service | 18,410 m | 5 | 96.8 % | 27 |

Rule: download the citywide network only if the largest share is under 80 % or there are fewer than 2 boundary links. It is **not needed**, and it was **not downloaded**.

## 7. Authoritative source per geometry category

| Category | Authority | Cross-check | Do not use for |
|---|---|---|---|
| Terrain | HRDEM DTM 2023, CGVD2013 | Massing base (−0.07 m) | — |
| Building heights and roof tiers | **Lidar DSM − DTM** | OSM `building:levels` | Massing heights (+6.4 m bias, one height per building) |
| Building footprints | **OSM** (the only source with K, the garage and 1068689376) | Toronto 2021, Massing, lidar roof mask | Seneca map positions (±23 m) |
| Building base elevation | Lidar DTM under the footprint | Massing `baseelev` | — |
| Walkable network | OSM walk + service, with §5 decisions | Toronto sidewalks (perimeter only) | — |
| Parking (surface) | OSM, where IoU with Toronto ≥ 0.5 and lidar nDSM p50 < 0.5 m | Toronto parking | — |
| Names and identities | Seneca campus map 2025 | OSM `ref`/`name` | Geometry |
| Construction state | OSM `landuse=construction` and Seneca announcements | — | Massing 2026 (stale), lidar 2023 (pre-demolition) |
| Trees | Lidar peaks **(E)** | Toronto trees (partial) | — |

## 8. Vertical slice recommendation (review item 5)

| Item | Value |
|---|---|
| Anchor | K/CITE, OSM 703666020. 2 entrance nodes. |
| Arrival | Surface lot **OSM 231384816**: 1,652 m², IoU 0.709 with Toronto parking, lidar nDSM p50 0.03 m. The closest of 8 verified lots. |
| Route | **223.1 m** through 11 OSM ways, including building passage 1227543906 |
| Envelope (K ∪ lot ∪ route, buffered 30 m) | 247 × 303 m = **7.5 ha**, 24 % of the campus |
| Contents | Fully inside: K, C, D, E, 703666025, 1068689376. Partly: B 67 %, Residence 20 %. 11 entrances, 3,183 m of walkable lines, DTM 169.4–181.1 m. |
| Conflicts inside | 2 tagged passages, 2 untagged pass-throughs, 2 entrances in construction, 12 path segments in construction |
| Construction overlap | **12,581 m²**. Show it as a fenced site with the estimated HWC volume. |

**Conditions for readiness:**
1. Carve tagged passages into the navmesh.
2. Decide the 2 untagged pass-throughs under 1068689376 and the Residence podium, by survey or by treating them as covered.
3. Fence the HWC site.
4. Accept that K exists only in OSM and lidar.

## 9. Tool shortlist and experiment

Registry metadata was read on 2026-12-21; all are MIT.

| Subsystem | Choice | Latest release |
|---|---|---|
| Renderer | three | 0.188.0, 2026-12-21 |
| Collision and ground queries | three-mesh-bvh | 0.10.1, 2026-12-09 |
| Navmesh and paths | recast-navigation-js (`@recast-navigation/core` + `generators`) | 0.44.0, 2026-10-30; repo pushed 2026-10-30 |
| glTF processing | glTF-Transform | 4.5.1, 2026-09-28 |
| Mesh compression | meshoptimizer | 1.3.0, 2026-09-25 |
| Offline OSM→3D reference | OSM2World | No release tags; repo pushed 2026-12-14. GitHub's licence field says MIT; confirm before use. Reference only. |

**Experiment, superseded in Phase 3** (the original script was replaced by `navcheck`; see [docs/DECISIONS.md](../docs/DECISIONS.md) D-06 to D-08 and `results/navcheck.json`). The input is the slice envelope's bbox: 3 m lidar terrain plus 9 extruded OSM buildings, **27,348 triangles**, 313 × 354 m.

| Measure | Result |
|---|---|
| BVH build | 11 ms |
| 10,000 downward ground raycasts | 16 ms, 100 % hits |
| Recast init / solo navmesh build | 18 ms / 1,159 ms (cs 0.3 m, ch 0.2 m, radius 0.6 m, climb 0.4 m) → **success, 648 polygons** |
| Lot → K path | Found in 0.66 ms: 6 points, **266.6 m**, which is **+19.5 %** over the OSM route |
| Cause of the excess | The navmesh treats every building as solid, so passage 1227543906 is blocked (§8 condition 1) |

The timings are from one run on the owner's Mac. Device performance is not measured **(U)**.

## 10. Acceptance criteria: geometric accuracy vs visual fidelity

Geometric criteria are automated and fail the bake.

| ID | Criterion | Threshold | Current |
|---|---|---|---|
| G1 | Global footprint shift vs lidar roofs | ≤ 1.5 m | 1.38 m ✓ |
| G2 | Baked roof vs lidar DSM p50, per flat tier | ≤ 1.0 m | By construction (lidar-sourced); re-check after simplification |
| G3 | Baked base vs DTM p10 under the footprint | ≤ 0.5 m | By construction |
| G4 | Terrain mesh vs DTM outside footprints | RMSE ≤ 0.3 m, max ≤ 1.0 m | Not baked yet |
| G5 | Distances in ground metres (scale and convergence removed) | ≤ 0.1 % | Frame EPSG:2952 (k 0.9999) |
| G6 | Navmesh path, lot → K: complete, endpoint ≤ 1 m, 0 m in construction, 0 m in solids | All | Phase 3: 193.80 m, endpoint 0.59 m, 0 / 0 m ✓. The old 1.195 ratio crossed 80 m of the construction site, so the ratio rule was dropped. |
| G7 | Conflicts | 0 unclassified; each untagged pass-through has a recorded decision | 0 unclassified; 2 decisions open |
| G8 | Holes and relations | Inner rings kept in output count = input count | Tested; 0 on campus |

Visual criteria are judged by people and never block the geometry bake.

| ID | Criterion | Threshold |
|---|---|---|
| V1 | Landmark recognition from 6 fixed stills (K, Residence, garage, StingDome, A, arrival lot) | ≥ 8/10 Seneca students name ≥ 5 |
| V2 | Façade materials and colours | From the owner's own photos; no copyrighted textures |
| V3 | Window and storey rhythm | Storey count matches OSM `building:levels` or lidar ÷ 4 m (±1) |
| V4 | Frame time on the slice | ≤ 16.7 ms p95 on the target laptop (device (U)) |
| V5 | Estimated geometry is marked | Every estimated object carries `estimated: true` and a source note |

## 11. Unresolved limitations

- Lidar flight date (U); the HWC footprint (U); the identity of the 7,273 m² Massing-only structure (U).
- The StingDome season (U).
- Untagged pass-through semantics: inferred (I), not surveyed.
- Live OSM and City layers drift. Pinned hashes catch it, but drift is not resolved automatically; refresh with `fetch.py --refresh`.
- The Massing 2025 edition and multipatch were not downloaded; the 2026 SHP answered the question.
- Timings come from one machine and one run.
