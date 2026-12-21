# Seneca Newnham — data audit (Phase 2)

> **Phase 2.5 update (2026-12-21).** 3D Massing 2026, the vertical datum and the campus map are now measured in [VALIDATION_REPORT.md](VALIDATION_REPORT.md): §2 frames and datum, §3 heights, §4 missing or stale geometry. The numbers below are unchanged by a clean re-fetch.

Measured coverage of the open data for the campus polygon, OSM way 703666033. All queries ran on 2026-12-20/21. Each finding is labelled V (verified by running a query or reading a primary source), I (inferred) or U (unknown). Evidence IDs `D##` resolve in §9.

**Units.**
- All areas and distances are ground metres.
- The lidar grid (EPSG:3979) has a point scale of **k = 1.02344** at the campus, and true north lies **14.10° counter-clockwise** of grid north (D03).
- Raw grid areas are therefore 4.7 % too large. `analyze.py` divides areas by k² and lengths by k before reporting. Heights are unaffected.
- Check: the corrected campus area is 290,582 m², which matches Phase 1's independent 0.29 km² (S02).

## 1. Corrections to Phase 1

| Phase 1 claim | Status now | Evidence |
|---|---|---|
| R-04: the HRDEM CRS, datum and nodata are unknown | **Resolved.** EPSG:3979 (NAD83(CSRS) / Canada Atlas Lambert), float32, nodata −32767, LZW, 512² tiles, overviews ×2 to ×256. The vertical datum is **not** in the file tags (U). | D01 |
| R-05: the flight season is unknown | **Partly resolved.** `TIFFTAG_DATETIME` = 2023-05-11. Under the TIFF spec this is the file's creation time, not necessarily the flight date (I). The StingDome is inflated in the DSM, which points to a flight in the cold season or spring (I). | D01, D07 |
| R-03: "GTA2015 predates CITE (2019)" | **Unsourced, withdrawn.** No source for 2019 was recorded in Phase 1 or found in Phase 2; CITE's opening year is U. Moot: TRCA 2023 shows CITE at 28–32 m. | D04 |
| R-03: "TRCA 2023 is the baseline" | **Qualified.** The 2023 lidar shows buildings F/G/H, which closed in 2024-03 and were later demolished. It does not show the Health & Wellness Centre now under construction. About 23,000 m² of campus is stale in every dataset. | D06, D12 |
| SENECA_ADAPTATION §2 and §4: heights "cross-checked against 3D Massing" | **Downgraded.** The Toronto outlines (2021) lack CITE and the 4-storey north building, and their roof levels differ from the lidar by p90 12 m. Use lidar for heights. 3D Massing is optional (I: it likely shares the topographic outlines). | D04, D08 |
| HANDOFF steps 1 and 3: the downloads are required | **Not required.** The Toronto outlines were queried by bbox without downloading the 3D Massing file. The campus map text was read remotely. | D02, D11 |
| R-12: no geo toolchain | **Resolved for research.** `uv run --with rasterio pyproj shapely scipy` works without a system install (the uv cache has to live in a writable directory). | D01 |
| R-09: Toronto street tree data has no licence | **Still holds, and extends** to the ArcGIS `Tree`, `Sidewalk` and `Parking Lot` layers. No open-data package matched them: the CKAN ids I tried returned 404. Use them for validation only. | D02 |
| SENECA_ADAPTATION §1: "about 50× smaller" | 14.1 km² / 0.2906 km² ≈ **49×**. | D03 |

## 2. Sources queried

| Dataset | How it was queried | Records in or near the campus | Licence | Vintage | Ev. |
|---|---|---|---|---|---|
| NRCan HRDEM `TRCA-GTA_2023` 1 m DTM and DSM | COG byte ranges over `/vsicurl/`. Window 1,984 × 1,790 px around bbox −79.3600, 43.7905, −79.3395, 43.8030. | 304,372 grid cells in the campus, 100 % valid | OGL-Canada | TIFF tag 2023-05-11 | D01 |
| OpenStreetMap | Cached bbox extract `campus_bbox.osm` (5.86 MB, from the OSM API in Phase 1) | 12 buildings, 1 construction area, 0 tree nodes; paths and parking in §6 | ODbL 1.0 | Edits 2019-01-11 to 2025-09-16 | D05 |
| Toronto Topographic Mapping, Building Outlines | ArcGIS REST `gis.toronto.ca/…/cot_geospatial3/MapServer/2/query`, envelope bbox, `f=geojson`. Same fields as the CKAN datastore resource `8c8cf295…`. | 1,296 in the bbox, 60 pieces in the campus | OGL-Toronto (CKAN package `topographic-mapping-building-outlines`) | Geometry maintained 2021-10-04 to 2021-10-06 | D02, D04 |
| Toronto Sidewalk, Treed Area, Tree, Parking Lot | Same service, layers 6, 9, 10 and 13. Trees paged as 3 × 2,000 records, ordered by OBJECTID. The merged total of 4,344 equals the server's `returnCountOnly`. | 59 / 848 / 4,344 / 44 in the bbox | Treed Area is OGL-Toronto (CKAN). **The others are U.** | 2019–2021 | D02 |
| Toronto Pedestrian Network | CKAN datastore, 87,105 records. `datastore_search_sql` returned HTTP 403, and full-text `q` cannot filter by coordinates. | **Not queried** | OGL-Toronto | 2026-11-24 refresh | D02 |
| Toronto 3D Massing | CKAN metadata only. The 2026 SHP is 166 MB and the multipatch 254 MB. | Not downloaded | OGL-Toronto, "illustrative only" | 2026 edition listed | D02 |
| Seneca NH campus map (PDF, 2025-03) | Text read remotely, not saved | Letters A+B, C, D, E, K | Seneca copyright: reference only | 2025-03 | D11 |

## 3. Buildings inside the campus

Heights are lidar nDSM (DSM − DTM) inside the footprint eroded by 1 m. `p90` approximates the main roof and `max` includes rooftop plant. "Toronto" gives the number of 2021 outline pieces and the highest `DERIVED_HEIGHT` among them.

| OSM way | Label | Footprint m² | OSM levels | Lidar p50 / p90 / max m | Toronto pieces / max h | Note |
|---|---|---|---|---|---|---|
| 703666022 | A | 8,129 | – | 8.9 / 15.3 / 18.1 | 4 / 16.0 | Toronto covers 38 % of the footprint |
| 662498842 | B | 6,421 | – | 13.3 / 19.0 / 23.3 | 4 / 19.3 | Mapped as "A+B" on the campus map |
| 703666021 | C | 1,946 | – | 13.9 / 17.6 / 19.5 | 0 | |
| 703666023 | D | 4,846 | – | 15.1 / 20.1 / 23.4 | 3 / 22.6 | 765 m² of OSM has no Toronto outline |
| 703666026 | E | 1,704 | – | 8.7 / 9.4 / 12.9 | 0 | Partly retained, absorbed into the HWC (D12) |
| 703666020 | K, CITE | 5,597 | 5 | 28.5 / 32.3 / 33.3 | **0** | No Toronto outline at all |
| 27647897 | Seneca College Residence | 4,522 | – | 29.6 / 41.6 / 49.8 | 40 / 50.0 | Stepped tower; 40 roof pieces |
| 1424670821 | unnamed, `building=yes` | 6,055 | 4 | 12.8 / 14.1 / 20.7 | **0** | Edited 2025-09-16. Standing in 2023. I: the parking garage on the 2025 map. **Confirmed in Phase 2.5** by georeferencing the map labels. |
| 160435144 | unnamed, `university` | 859 | – | 6.4 / 6.8 / 7.5 | 1 / 7.3 | |
| 160435143 | unnamed, `university` | 378 | – | 4.1 / 7.3 / 9.7 | 1 / 4.5 | |
| 1068689376 | unnamed | 181 | 2 | 8.4 / 8.8 / 21.1 | 0 | |
| 703666025 | unnamed, `college` | 68 | – | 8.4 / 9.0 / 19.7 | 0 | Footprint too small for reliable statistics |

Totals (D04):

| Measure | Value |
|---|---|
| OSM `height` tags | 0 of 12 |
| OSM `building:levels` tags | 3 |
| OSM names | 2 |
| OSM footprint area | 40,709 m² |
| Toronto footprint area | 36,834 m² |

## 4. Coverage gaps, quantified

| Gap | Size | What it is | Label |
|---|---|---|---|
| In Toronto 2021 but not OSM, next to building E | 5,884 + 1,028 m² | 95 % and 90 % inside the OSM construction polygon. Lidar 2023 p50 is 8.6 and 5.4 m, so the buildings were standing then. These are the demolished F/G/H (closed 2024-03, demolition permits 2024-12). | V geometry, I identity (D06, D12) |
| In Toronto but not OSM, near the residence | 781 m² | 82 % inside the construction polygon; lidar p50 4.0 m. Same demolition. | I |
| In Toronto but not OSM, near way 1068689376 | 192 + 598 m² | Lidar p50 0.5 and 0.2 m: **no structure in 2023**. Possibly removed before 2023, or a canopy. | U |
| In OSM but not Toronto | 5,603 m² (K), 6,055 m² (north building), 765 m² (D wing), 29 m² | Toronto's outlines are incomplete on this private campus | V |
| In neither map: a 2,022 m² flat crest, 22.5 m high | Part of a connected structure over 2.5 m, on the OSM pitch "Seneca Fields" (way 31804369) | An east–west profile rises 9 → 22.5 → 9 m over about 90 m, an air-supported arch. I: the **StingDome**, a seasonal structure on the 2025 map. | V shape, I identity (D07) |
| In neither map: 3 small flat objects | 61, 52 and 43 m², 4.8–6.8 m high | U: kiosks, sheds or vehicles | U |
| OSM `landuse=construction`, way 1426764663 | 22,974 m², edited 2025-09-03 | The Health & Wellness Centre site. Inside it, lidar 2023 p50 is 0.45 m and max 16.9 m, the pre-demolition state. **No dataset has the new building.** | V area, I use (D06, D12) |

## 5. Height sources compared

There are 11 Toronto roof levels with at least 25 m² of their own area after higher overlapping pieces are removed (D08).

**The `ELEVATION` field is the base, not the roof.**
- Toronto base minus lidar DTM has a median of −1.46 m (p90 deviation 1.94 m).
- Treating `ELEVATION` as the roof gave a −18.6 m median, which is wrong.
- The −1.46 m offset is either a vertical datum difference or a different definition of the base (U). **Phase 2.5:** HRDEM is CGVD2013, and the CGVD28 shift (−0.383 m) cannot explain the offset. With the own-tier DTM p10 statistic the offset is −0.50 m, and 3D Massing's base agrees with the DTM to −0.07 m ([VALIDATION_REPORT §2](VALIDATION_REPORT.md)).

**Roof elevation** (base + `DERIVED_HEIGHT`) minus the lidar DSM:

| Statistic | Value |
|---|---|
| Median bias | +1.73 m |
| Absolute error, p50 | 1.62 m |
| Absolute error, p90 | 12.16 m |
| Levels within 1 m after removing the bias | 27 % |

**Conclusion.** The lidar is the only complete, current-to-2023 height source. The Toronto pieces are useful as **roof-level footprints** where they exist (A, B, D and the residence), not for their heights. Storey counts conflict: OSM tags K with 5 levels, while EllisDon's project page says 4 storeys (search snippet). At 28–32 m, either count implies tall floors or rooftop plant (I). Check on site.

## 6. Paths, parking, vegetation, terrain

| Layer | OSM | Toronto | Lidar | Verdict |
|---|---|---|---|---|
| Walkable paths | 5,833 m of footway, path, steps, cycleway and pedestrian ways. 20 steps ways. 1,053 m tagged `footway=sidewalk`. | 8 sidewalk polygons, 3,412 m², along the perimeter streets only (I from the preview) | – | **OSM is the only source for paths inside the campus.** Widths are U, so they need imagery or a site visit. |
| Service roads | 6,929 m | – | – | OSM |
| Parking | 80,465 m² (27.7 % of the campus) | 101,473 m² in 10 polygons (34.9 %) | – | OSM is 21 % smaller: the lots are mapped more tightly. Use OSM and compare with orthoimagery. |
| Trees | 0 nodes | 189 points (median height 8.2 m, licence U); treed areas 6,891 m² | Canopy 56,367 m² (19.4 %); 1,905 local maxima (5 m window, over 4 m) | Use lidar. The 1,905 count is an **upper bound**: crown segmentation needs tuning (D09). |
| Terrain | – | – | DTM 168.1–186.3 m inside the campus, 18 m of relief | Lidar, sampled at 1 m |

Phase 1 counts that still stand (S02): 34 lamps, 15 entrances, 31 crossings in OSM.

## 7. Reference material: what may be used

| Item | Can be shipped? | Notes | Ev. |
|---|---|---|---|
| Seneca NH campus map 2025-03 | **No**, reference only | Labels A+B, C, D, E, K (CITE); Residence; Parking Garage; SenecaFields & StingDome; Fire Training Centre; Maintenance Shop; Shipping/Receiving; "Future home of the Health & Wellness Centre" beside E. No floors and no routes. | D11 |
| Health & Wellness Centre facts | Facts only | 3 storeys, 15 m, GFA 11,588 m² with a 7,587 m² ground floor. Circular plan with three wings, retaining part of E. Mass timber. DIALOG + Two Row Architect. Site Plan application about 2025-03-31; status "Construction"; completion date U. | D12 |
| Architect photos and renderings (DIALOG, Taylor Smyth/ArchDaily) | **No** | Copyrighted. Use for proportions only. | D12 |
| Google Photorealistic 3D Tiles | **No** | The Map Tiles API policies forbid caching, offline use, extraction and derived models. | D13 |
| Sketchfab "Newnham Overview Low Res" (about 2017) | **No** | Licence U and predates current buildings | D13 |
| Toronto orthoimagery 2025 | Probably yes, if obtained under OGL | 8 cm, flown 2025-04-09 to 2025-07-12, after the F/G/H closure. The WMS dataset is OGL-Toronto but marked "Retired". Raster download terms are U. | D14 |
| Overture buildings | Yes (ODbL) | Heights at Newnham U; likely OSM-derived, so it adds nothing (I) | D13 |
| Photos of people on campus | Consent needed | Seneca's Social Media Policy requires written consent | D11 |

## 8. Limits of this audit

- **Not measured:**
  - interiors;
  - path widths and surface types;
  - roof shapes (only height percentiles);
  - façade materials;
  - the lidar's vertical datum (resolved in Phase 2.5: CGVD2013);
  - the true flight date;
  - the Toronto Pedestrian Network (blocked).
- **Method limits:**
  - holes in footprints were ignored (Phase 2.5's `osmgeom.py` keeps holes and relations; the campus has none);
  - eroding footprints by 1 m drops slivers;
  - the "flat roof" test (3×3 DSM std < 0.25 m) misses pitched roofs;
  - local-maximum tree counting over-segments large crowns.
- **Time gap:** everything is at least 2 years older than the construction site (lidar 2023, Toronto 2021, OSM 2025-09). A site visit or 2025 orthoimagery is the only way to close it.

## 9. Evidence

| ID | Claim | Reproduce (scripts in [validation/](validation/), run from the scratchpad with `uv run --no-project --with rasterio --with pyproj --with numpy --with scipy --with shapely --with defusedxml python -I …`) |
|---|---|---|
| D01 | HRDEM metadata and window | `hrdem_window.py <out_dir> TRCA-GTA_2023` reads `https://canelevation-dem.s3.ca-central-1.amazonaws.com/hrdem-lidar/TRCA-GTA_2023-1m-{dtm,dsm}.tif` over `/vsicurl/` (set `GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR`). It prints the CRS, nodata, tiles and `TIFFTAG_DATETIME`. |
| D02 | Toronto endpoints and licences | CKAN `package_show?id=topographic-mapping-building-outlines` / `3d-massing` / `pedestrian-network` / `forest-and-land-cover` / `topographic-mapping-treed-area`. ArcGIS `https://gis.toronto.ca/arcgis/rest/services/cot_geospatial3/MapServer/{2,6,9,10,13}/query?geometry=-79.3600,43.7905,-79.3395,43.8030&geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326&outFields=*&f=geojson`. `datastore_search_sql` returns 403. |
| D03 | Frame scale and convergence | `analyze.py` derives k and θ from a 0.002° meridian step, with an assert. Cross-checked with `pyproj` `get_factors` at the campus centroid, which gave the same k (1.02344) and a convergence of about 14.1°. |
| D04 | Building table, totals, OSM-vs-Toronto areas | `analyze.py <campus_bbox.osm> <toronto_dir> <lidar_dir> <out_dir>` produces [validation/audit.json](validation/audit.json) (`summary.buildings`, `buildings[]`) |
| D05 | OSM tags and edit timestamps | `audit.json` `summary.buildings.mismatch.osm_building_timestamps` |
| D06 | Construction polygon and Toronto-only parts | `audit.json` `summary.construction` and `summary.buildings.mismatch.toronto_not_in_osm` (`in_construction_frac`, lidar stats) |
| D07 | StingDome profile | `blob_check.py <osm> <lidar_dir> 1276330.4 -426951.5`: connected region, E–W profile and intersecting OSM ways (lon/lat −79.346612, 43.797194) |
| D08 | Height comparison | `audit.json` `summary.buildings.height_toronto_vs_lidar_per_tier` |
| D09 | Paths, parking, vegetation, terrain | `audit.json` `summary.paths`, `.parking`, `.vegetation`, `.lidar` |
| D10 | Visual check | [CAMPUS_PREVIEW.html](CAMPUS_PREVIEW.html), built by `build_preview.py`. Opened in the app browser: 10 layers, 0 console errors; hovering K shows 32.28 m. |
| D11 | Seneca map and policy | `https://www.senecapolytechnic.ca/content/dam/projects/seneca/campus-photos/documents/NH-Campus-Map-2025.pdf` (text read remotely); `https://www.senecapolytechnic.ca/about/policies/copyright-policy.html`; `…/social-media-policy.html` |
| D12 | HWC and demolition | `https://urbantoronto.ca/news/2025/04/seneca-advances-indigenous-inspired-health-wellness-centre-newnham-campus.58492` (2025-04-30); `https://www.blogto.com/real-estate-toronto/2025/06/1750-finch-avenue-east-toronto/` (2025-06-17) |
| D13 | Third-party 3D data terms | `https://developers.google.com/maps/documentation/tile/policies`; `https://docs.overturemaps.org/guides/buildings/`; `https://sketchfab.com/3d-models/newnham-overview-low-res-simplified-3d-mesh-8b467ffdbda848948898d89c63a29655` |
| D14 | Orthoimagery | `https://www.toronto.ca/city-government/data-research-maps/maps/purchase-maps-data/orthoimagery-specifications/`; `https://open.toronto.ca/dataset/web-map-services/` |

D11–D14 were gathered by a research subagent from page text and search excerpts. Its notes label each item VERIFIED, INFERRED or UNVERIFIED, and they are summarised here at that level. D01–D10 were run directly in this session.
