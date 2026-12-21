# Feasibility matrix: Newnham campus world

> **Phase 2.5 update (2026-12-21).** The smallest playable prototype is now specified as the **K/CITE vertical slice** (7.5 ha, verified lot 231384816, 223 m route), with separate geometric (G1–G8) and visual (V1–V5) acceptance criteria: [VALIDATION_REPORT §8 and §10](VALIDATION_REPORT.md).

**Basis.**
- Rows are the pieces of [WORLD_GENERATION_PLAN.md](WORLD_GENERATION_PLAN.md). Data facts come from [SENECA_DATA_AUDIT.md](SENECA_DATA_AUDIT.md) and tools from [OPEN_SOURCE_SOLUTIONS.md](OPEN_SOURCE_SOLUTIONS.md).
- **Effort is an estimate (I):** focused working days for one developer working with coding agents, for a first usable version rather than a polished one. Calendar time for a part-time student is roughly 2–3× this.
- Costs are in CAD.

## 1. Matrix

| ID | Piece | Automated? | Manual or photo work | Data quality now | Effort (days) | Cost | Main risk |
|---|---|---|---|---|---|---|---|
| F1 | Terrain | **Fully** | None | V: 1 m lidar, 100 % valid, 18 m relief | 1–2 | 0 | Vertical datum V: CGVD2013 (Phase 2.5) |
| F2 | Footprints | **Fully** | Spot-check 12 outlines on site | V: OSM current to 2025-09; covers K and the north building that Toronto lacks | 0.5 | 0 | Outlines simplified by mappers |
| F3 | Heights and roof tiers | **Mostly** | Check the floor counts of 9 buildings without levels tags | V: lidar per footprint; Toronto tiers for 4 buildings | 3–5 | 0 | Tier extraction on complex roofs (residence: 40 pieces) |
| F4 | Generic shells | **Fully** | None | Built from F2 and F3 | 2 | 0 | Looks generic until F7 |
| F5 | Paths, roads, parking | **Mostly** | Measure path widths; check routes against 2025 orthoimagery or a walk | V geometry (5.8 km of paths, 6.9 km of service roads); widths U | 2–3 | 0 | Missing shortcuts and desire paths |
| F6 | Trees | **Mostly** | Walk a sample to calibrate the count | V canopy; the count is an upper bound | 2 | 0 | Over-segmentation; leaf season |
| F7 | Hero façades (K, A+B, residence, D, C, E) | **No** | Photograph each façade (straight on + corners), measure 2–3 bays, model in Blender | None in open data | 3–6 per building | 0 (phone camera, Blender) | Photographing people needs consent (audit §7). Brand use (R-07). |
| F8 | Construction site / HWC | **Partly** | The site state needs 2025 imagery or a visit. The HWC is modelled from published facts only. | **Stale in all datasets** (D06) | 1 (hoarding) + 5–8 (HWC later) | 0, or the price of orthoimagery if it is not free (U) | The building changes again on completion |
| F9 | StingDome | **Partly** | Confirm the season it is up | V shape from lidar; seasonality I | 0.5 | 0 | — |
| F10 | Props (lamps, entrances, crossings) | **Mostly** | Add benches, bins and signs from photos | V for 80 OSM points | 1–2 | 0 | — |
| F11 | Collision + navmesh | **Fully** | Play-test | Derived | 2–3 | 0 | Steps and kerbs catch the capsule |
| F12 | Asset pipeline + packing | **Fully** | None | — | 2 | 0 | — |
| F13 | Interiors | **No** | A floor-by-floor survey needs permission (R-06). Otherwise fictional greybox interiors. | None public | 5–15 per building | 0 + permission time | Security sensitivity (R-13); scope |
| F14 | Survival gameplay | Design work, not data | Rules, threats, items, UI | — | 10–30 for a first loop | 0 | Framing on a real campus (R-13) |
| F15 | Multiplayer | Library (Colyseus) | — | — | 10+ | Server hosting: free tiers exist, but a sustained server is a monthly cost (U) | Deferred |

**What the data covers:**
- **Fully automated:** F1, F2, F4, F11 and F12, about 8–10 days. This turns open data into a walkable, accurately sized campus.
- **Needs a site visit or photos:** F5 widths, F6 calibration, F7 and F10 extras, F8 state. One survey day of about 4–6 hours covers the exteriors.
- **Data contributes nothing** to F13–F15. These are design and modelling work.

## 2. Costs and dependencies

| Item | Cost | Licence / status |
|---|---|---|
| Lidar, OSM, Toronto outlines | 0 | OGL-Canada, ODbL, OGL-Toronto (V) |
| Toronto 2025 orthoimagery | U: free WMS or a purchase | OGL-Toronto for the WMS dataset; raster terms U (D14) |
| Tools (GDAL/rasterio, Blender, glTF-Transform, three.js or Babylon.js, recast) | 0 | MIT/BSD/Apache in the bundle; GPL tools offline only |
| Generic assets (trees, props, textures) | 0 if CC0 | Ledger every asset (R-14) |
| Survey kit | Phone camera; optional laser distance meter (I: about $30–60) | — |
| Static hosting for a browser build | 0 on free static tiers (the owner already uses Cloudflare Pages and Vercel for other projects) | Terms of each host |
| Python env | `uv` + pip packages; no system GDAL needed (V in this audit) | — |

**Hard dependencies:**
- The frame decision (EPSG:2952) comes before any baked geometry.
- The survival framing decision (R-13) comes before F13 and F14.
- Seneca permission is needed before branded or interior content (R-06, R-07).

## 3. Smallest playable prototype

**Recommendation: an exterior walk with one objective.** Ultra-lazy scope: anything that does not prove "the real campus is walkable in a browser and feels right" is cut.

| In | Out (deferred) |
|---|---|
| Lidar terrain (F1), 12 generic shells from lidar tiers (F2–F4) | Hero façades (F7) |
| OSM paths and parking as ground decals (F5, default widths) | Interiors (F13) |
| Lidar trees as 2–3 instanced models (F6) | HWC model (F8 beyond hoarding) |
| Construction hoarding box over way 1426764663 (F8) | Dome toggle, props beyond lamps |
| First-person capsule with BVH collision (F11) | Navmesh and NPCs |
| One goal: "reach the K (CITE) entrance from parking lot X before dusk", using a timer and a sun angle | Inventory, combat, survival systems |
| Attribution screen (ODbL, OGL-Canada, OGL-Toronto) | Multiplayer, accounts, saves |

**Effort:** about **12–16 focused days**. That is F1–F6, F8 (hoarding), F11 and F12, plus 2–3 days for the player controller, the objective and the attribution screen, plus 1 day for the spike measurement.

**Exit criteria.** These double as the engine-choice spike (SENECA_ADAPTATION §8):
1. First load ≤ 10 MB.
2. 60 fps on a mid-range laptop's integrated GPU, measured.
3. An automated walk covers every OSM footway with no stuck capsule.
4. Each building's height is within 1 m of the audit p90.
5. A person who knows the campus recognises three landmarks unprompted.

**Why not start with interiors or survival:** both depend on decisions the data cannot make (permission, framing). The exterior prototype tests the riskiest technical unknowns (accuracy of the data, performance and controller feel) with zero manual modelling.
