# Blockers, limits and risks

> **Phase 2.5 update (2026-12-21).** R-02: Massing downloaded; it is unsuitable for campus heights (+6.4 m median, one height per building). R-04 resolved: CGVD2013, EPSG:3979. R-11 resolved: both approved downloads are done and pinned. See [VALIDATION_REPORT.md](VALIDATION_REPORT.md).

IDs used elsewhere:
- `B-##` are limits of this investigation;
- `R-##` are risks for the Seneca project.

Evidence IDs point to [EVIDENCE.md](EVIDENCE.md).

## 1. Investigation limits (reference)

| ID | Limit | What stays unknown | Way forward |
|---|---|---|---|
| B-01 | **Multiplayer not observed live.** All runs used `?mp=0`. No `/api/*` request was sent, because robots.txt disallows `/api/` (E02). No account was used. | Server runtime (Workers, Durable Objects or other), authority model, auth, rate limits, persistence, moderation back end. The protocol is known only from client code (E28). | Not needed for Seneca: design our own server (SENECA_ADAPTATION §5). Do not probe `/api/`. |
| B-02 | REA `recover_javascript_sources` needs Linux x64, Wakaru and `prlimit`; the host is macOS. | No de-minified sources. Analysis relied on reading minified code and on string and AST evidence. | Run on a Linux x64 host if de-minification ever matters. It does not for this project. |
| B-03 | REA's CDP-attach tools (`inspect_web_page`, `analyze_web_bundle`, `observe_web_session`) need an existing CDP endpoint; launch-mode capture was used instead. | No REA-side inspection of the live heap or scene graph. Partly covered by the browser-pane probe (E09). | Optional: start Chromium with a debugging port and attach. |
| B-04 | REA semantic analysis covered 6 chunks; the other 1,393 were structure-only (16,788 semantic unknowns, E05). | Request sites outside those 6 are confirmed by regex only. That includes the multiplayer URL builder in `late`. | Re-run semantic analysis on `late-PKB5IAY5.js` if needed. |
| B-05 | Some binary semantics are not decoded. | `roofs.bin` section meanings (layout known, E16); LMP1 vertex encodings (normal, UV, colour, `iz`; E20); `.lt` light files; gameplay `pat` records; one u8 in each snapshot record (E28). | Not needed: Seneca uses standard glTF and KTX2. |
| B-06 | The meshopt decoder and KTX2 loader ship in the bundle (E11), but no use was observed. | Whether textures or meshes are compressed with them at runtime. | Hook the decoder through CDP, or look for `.ktx2` requests in a longer, in-game capture. |
| B-07 | The first-party analytics endpoint is set at runtime (E31). | Its destination and payload. | Not needed. |
| B-08 | One capture on one machine: Chromium 159, DPR 1, 1024 × 768, 25 s, title screen. Play was never pressed (E08, E09). | In-game frame time, GPU memory, the LOD churn pattern, and when the `"bare"` mode triggers. | A longer capture with Play pressed is read-only and allowed. Do it only if tuning numbers are needed. |
| B-09 | Some conclusions are inferred from names and constants. | The adaptive interpolation formula, NPC navigation, occlusion culling (none seen), and what exactly the 70 ms and 15 ms constants mean. | Treat as I. Do not copy as fact. |
| B-10 | File names are content-hashed. | The paths in EVIDENCE break after the next deploy. | Re-derive them from the current `index.html` (EVIDENCE §4). |

## 2. Data risks (Seneca)

| ID | Risk | Evidence | Mitigation |
|---|---|---|---|
| R-01 | OSM has no `height`, `roof:shape` or `min_height` for any campus building; only 3 have `building:levels`. | S02 | Heights from HRDEM nDSM, cross-checked against 3D Massing and OSM levels. |
| R-02 | 3D Massing carries an "information and illustration only" disclaimer, and its 166 MB file is not downloaded yet. | S03 | Use it as a cross-check, never as the only source. The download needs approval (R-11). |
| R-03 | **Vintage.** The newest lidar is TRCA-GTA_2023; GTA2015 predates CITE (2019). OSM shows a `construction` area inside the polygon. | S02, S04, S06 | Use TRCA 2023 as the baseline. Check on site, and diff with the 2019 and 2015 epochs to flag what changed. |
| R-04 | **CRS and vertical datum** of the TRCA GeoTIFF not read: only the TIFF structure was checked. | S04 | Run `gdalinfo` or read the GeoKeys before ingesting (HANDOFF step 2). |
| R-05 | Season of the TRCA 2023 flight (leaf-on or leaf-off) unknown. It drives canopy heights and crown sizes. | — | Check the project's coverage and extent metadata. |
| R-06 | No public interior floor plans. | S06 | Ask Seneca facilities for permission and survey on site, or use deliberately fictional interiors. |
| R-07 | **Brand.** Seneca's trademark and logo use needs permission, and nothing may imply endorsement. Real business names on campus are also marks. | S06 (I, from a search summary) | Use unofficial naming with a non-endorsement notice and no logos. Contact the service hub before any public release. Use generic shop names. |
| R-08 | **ODbL share-alike.** A database derived from OSM must stay under ODbL with attribution. | S02 | Keep OSM-derived packs under ODbL in their own files, separate from the code licence. Show "© OpenStreetMap contributors". |
| R-09 | Street Tree Data has no licence. | S03 | Do not use it. |
| R-10 | Overpass returned 502s on two instances. | S01 | Use an OSM API bbox or a Geofabrik extract. Cache and hash the raw inputs. |
| R-11 | In this workflow any download needs explicit approval: the 3D Massing SHP (166 MB) and the campus map PDF were skipped. | — | The user approves each download (HANDOFF steps 1 and 3). |
| R-12 | No geo toolchain on this machine: no GDAL, PDAL, numpy, rasterio, pyproj or shapely. Node 24 is present. | Checked 2026-12-20 | Choose one (HANDOFF step 2) before writing pipeline code. |

## 3. Project risks

| ID | Risk | Mitigation |
|---|---|---|
| R-13 | **Sensitive framing.** A survival or combat game set in a real, named campus, with accurate interiors, can raise safety, reputational and institutional concerns. This is especially true of violence against people or of security-relevant layouts such as locks, offices and exits. | Pick non-human or environmental threats. Keep security-relevant interior detail fictional. Get Seneca's view before publishing. Decide this before content work starts (HANDOFF question 3). |
| R-14 | **Asset licences.** Nothing may come from the reference. Every model, texture, sound and animation needs a clear licence. | Keep an asset ledger: source URL, licence, author, sha256. Prefer CC0, and check each licence at its own source (E32 is a pointer, not a grant). |
| R-15 | **Low-end devices.** The reference already uses about 295 MB of heap on its title screen (E09). | Size budgets enforced in CI; quality tiers; the spike exit criteria (SENECA_ADAPTATION §8). |
| R-16 | **Scope.** Survival, interiors and multiplayer is a lot for one person. | Build the vertical slice first (SENECA_ADAPTATION §7). Defer multiplayer. |
| R-17 | **Early stack lock-in.** | Choose only after the spike. |
