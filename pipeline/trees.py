"""Stage 9, vegetation: lidar canopy peaks in the slice, written as trees.bin and checked against the footprints, the site and the terrain.

python -I trees.py <campus.osm> <crossval.json> <agent.json> <hrdem_dir> <out_dir>

The detector starts from the audit's (analyze.py): canopy pixels have DSM - DTM above CANOPY_M, a rough DSM (3 x 3 std of at least ROUGH_M, which
tells crowns from flat roofs) and lie at least BUILT_BUFFER_M from an OSM footprint; a tree is a canopy pixel that is the highest lidar pixel, roofs
included, of its PEAK_PX x PEAK_PX neighbourhood and taller than PEAK_M. The audit also masked validation-only Toronto outlines, which a bake may not
read; instead, a peak within ROOF_GAP_M of a flat raised surface of ROOF_PX pixels or more (buildings.py's roof test, the audit's lidar-only structure
size) and within ROOF_DH_M of that roof's height is a roof edge, not a crown. Peaks outside the slice envelope or inside the construction site are
dropped too, and so is one less than RISE_M above the highest ground around it: the smeared top of a retaining wall. One crown can hold several
peaks, so the count is an upper bound and the manifest marks the asset estimated (FEASIBILITY_MATRIX F6).
A peak is the top of a crown, not its trunk: where ground.json puts it over paving, the trunk stands on the nearest lawn or bed within SNAP_M, and a peak
with none that near is a canopy or a lamp, not a tree.
The crown radius is where the mean canopy height around the peak falls under CROWN_FRAC of the tree's height.
trees.bin is little-endian float32 (x, y, z, height, crown radius) per tree in the world frame: the trunk base on terrain.glb, and the canopy height at
the peak. The checks read it back: every tree in the slice and outside every footprint and the site, no trunk on paving, no trunk within ENTRANCE_M of a
mapped entrance, and every base on terrain.glb (read from out_dir; it must record this run's inputs). The result is merged into
<out_dir>/bake_report.json; a failed check exits 1.
"""

import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely
from scipy import ndimage

import buildings
import frame
import glb
import ground
import instances
import osmgeom
import terrain

CANOPY_M, ROUGH_M, BUILT_BUFFER_M, PEAK_PX, PEAK_M = 3.0, 0.25, 2.0, 5, 4.0
ROOF_PX, ROOF_GAP_M, ROOF_DH_M = 40, 3.0, 1.5
# Pixels of lidar around the slice, so the 3 x 3 roughness and the peak window see full neighbourhoods at its edge.
PAD_PX = 5
# The crown must rise this far above the highest ground within WALL_PX: at a retaining wall the DTM slopes where the DSM steps.
WALL_PX, RISE_M = 9, 2.0
CROWN_FRAC = 0.4
CROWN_RATIO = (0.15, 0.5)
# The most a crown top leans from its trunk before the lidar and the ground layout disagree; the trunk stays TRUNK_M inside the planted ground.
SNAP_M, TRUNK_M = 2.5, 0.1
ENTRANCE_M = 2.0
GROUND_TOL_M = 0.01


def detect(dtm, dsm, T, area, footprints, site):
    """Peaks in area (EPSG:2952) off footprints and site: EPSG:2952 easting and northing, canopy height and crown radius."""
    (rows, cols), Tw = buildings.window(area, T, dtm.shape, PAD_PX)
    dtm, dsm = dtm[rows, cols], dsm[rows, cols]
    ndsm = dsm - dtm
    rough = ndimage.generic_filter(dsm, np.std, size=3)
    built = buildings.raster(footprints.buffer(BUILT_BUFFER_M), Tw, dtm.shape)
    canopy = (ndsm > CANOPY_M) & (rough >= ROUGH_M) & ~built
    # Over the whole nDSM: masking the roofs first would make every ramp up to one peak at the edge of the mask.
    peaks = canopy & (ndsm == ndimage.maximum_filter(ndsm, size=PEAK_PX)) & (ndsm > PEAK_M)
    peaks &= dsm - ndimage.maximum_filter(dtm, size=WALL_PX) >= RISE_M
    flat = (ndsm > buildings.ROOF_NDSM_M) & (rough < buildings.ROOF_ROUGH_M)
    lab, count = ndimage.label(flat)
    roofs = np.isin(lab, 1 + np.flatnonzero(ndimage.sum(flat, lab, range(1, count + 1)) >= ROOF_PX))
    if roofs.any():
        gap, (ir, ic) = ndimage.distance_transform_edt(~roofs, sampling=(-Tw.e, Tw.a), return_indices=True)
        peaks &= (gap >= ROOF_GAP_M) | (np.abs(ndsm - ndsm[ir, ic]) >= ROOF_DH_M)
    r, c = np.nonzero(peaks)
    e, n = terrain.dtm_to_bake(Tw.c + (c + 0.5) * Tw.a, Tw.f + (r + 0.5) * Tw.e)
    keep = shapely.contains_xy(area, e, n) & ~shapely.contains_xy(site, e, n) & ~shapely.contains_xy(footprints, e, n)
    r, c = r[keep], c[keep]
    return e[keep], n[keep], ndsm[r, c], crowns(ndsm, r, c)


def crowns(ndsm, r, c):
    """Crown radius in metres (1 m pixels) of the peaks at (r, c), interpolated between the pixel rings around them and kept within CROWN_RATIO."""
    k = np.arange(-PAD_PX, PAD_PX + 1)
    ring = np.rint(np.hypot(*np.meshgrid(k, k))).astype(int)
    around = np.pad(ndsm, PAD_PX, mode="edge")[r[:, None, None] + PAD_PX + k[:, None], c[:, None, None] + PAD_PX + k]
    top = ndsm[r, c]
    mean = np.stack([around[:, ring == i].mean(1) for i in range(PAD_PX + 1)], 1) / np.maximum(top, 1e-6)[:, None]
    low = mean < CROWN_FRAC
    i = np.where(low.any(1), low.argmax(1), PAD_PX)
    j = np.arange(len(r))
    before, at = mean[j, i - 1], mean[j, i]
    radius = np.where(low.any(1), i - 1 + (before - CROWN_FRAC) / np.maximum(before - at, 1e-6), PAD_PX)
    return np.clip(radius, CROWN_RATIO[0] * top, CROWN_RATIO[1] * top)


def plant(x, z, paved, soft):
    """World plan points of the trunks: a point over paving moves to the nearest soft ground, TRUNK_M in from its edge. Returns x, z, which points to keep
    (one over paving with no soft ground within SNAP_M is not a tree) and how many moved."""
    p = shapely.points(x, z)
    inner = soft.buffer(-TRUNK_M)
    over = shapely.intersects(paved, p)
    near = shapely.distance(inner, p) <= SNAP_M
    move = over & near
    if move.any():
        p[move] = shapely.get_point(shapely.shortest_line(inner, p[move]), 0)
    return shapely.get_x(p), shapely.get_y(p), near | ~over, int(move.sum())


def check(trees, area, footprints, site, tpos, ttri, paved=ground.NOWHERE, entrances=ground.NOWHERE):
    """paved (a polygon) and entrances (points) are in world (x, z), the rest in EPSG:2952."""
    x, z = trees[:, 0].astype("float64"), trees[:, 2].astype("float64")
    e, n, _ = frame.from_world(x, 0.0, z)
    covered, y = terrain.surface(tpos, ttri, x, z)
    off = np.abs(y - trees[covered, 1])
    placement = {
        "outside_slice": int((~shapely.contains_xy(area, e, n)).sum()),
        "in_footprints": int(shapely.contains_xy(footprints, e, n).sum()),
        "in_construction": int(shapely.contains_xy(site, e, n).sum()),
    }
    trunks = shapely.points(x, z)
    near = shapely.distance(entrances, trunks) if not entrances.is_empty else np.full(len(trees), np.inf)
    access = {"on_paving": int(shapely.contains(paved, trunks).sum()), "at_entrance": int((near < ENTRANCE_M).sum())}
    clear = {"entrances": len(shapely.get_parts(entrances)), "nearest_m": round(float(near.min()), 2) if np.isfinite(near).any() else None}
    terrain_fit = {"uncovered": len(trees) - len(covered), "max_off_terrain_m": round(float(off.max()), 6) if len(off) else None, "threshold_m": GROUND_TOL_M}
    return {
        "placement": placement | {"pass": len(trees) > 0 and not any(placement.values())},
        "access": access | clear | {"entrance_m": ENTRANCE_M, "pass": not any(access.values())},
        "ground": terrain_fit | {"pass": len(off) > 0 and terrain_fit["uncovered"] == 0 and float(off.max()) <= GROUND_TOL_M},
    }


def main(osm_path, crossval_path, agent_path, hrdem_dir, out_dir):
    area = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    inputs = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path)
    _, tpos, ttri, textras = glb.read(f"{out_dir}/terrain.glb")[0]
    if not terrain.same_inputs(textras, inputs):
        raise ValueError(f"stale {out_dir}/terrain.glb: baked from other inputs than this run; re-run make bake")
    dtm, dsm, T = buildings.load_lidar(hrdem_dir)
    osm = osmgeom.load(osm_path)
    footprints = shapely.union_all([g for _, g, _ in buildings.outlines(osm)])
    site = buildings.construction(osm)
    e, n, height, radius = detect(dtm, dsm, T, area, footprints, site)
    x, _, z = frame.to_world(e, n, 0.0)
    paved, soft = ground.surfaces(json.load(open(ground.LAYOUT)), ground.to_plan(area), ground.to_plan(footprints))
    x, z, rooted, moved = plant(x, z, paved, soft)
    x, z, height, radius = x[rooted], z[rooted], height[rooted], radius[rooted]
    path = f"{out_dir}/trees.bin"
    instances.write(path, x, terrain.surface(tpos, ttri, x, z)[1], z, height, radius)
    trees = instances.read(path)
    doors = [frame.lonlat_to_bake(*osm.nodes[i][:2]) for i in osm.nodes if osm.nodes[i][2].get("entrance", "no") != "no"]
    entrances = ground.to_plan(shapely.intersection(shapely.MultiPoint(doors), area))
    checks = check(trees, area, footprints, site, tpos, ttri, paved, entrances)
    with open(path, "rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    h = trees[:, 3].astype("float64")
    report_path = f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    report["trees"] = {
        "sources": [terrain.SOURCE, "osm"],
        "inputs": inputs,
        "estimated": True,
        "count": len(trees),
        "count_is": "an upper bound: one crown can hold several lidar peaks (F6)",
        "trunks_moved_off_paving": moved,
        "peaks_over_paving_dropped": int((~rooted).sum()),
        "detector": {
            "canopy_m": CANOPY_M,
            "rough_m": ROUGH_M,
            "built_buffer_m": BUILT_BUFFER_M,
            "peak_px": PEAK_PX,
            "peak_m": PEAK_M,
            "roof_px": ROOF_PX,
            "roof_gap_m": ROOF_GAP_M,
            "roof_dh_m": ROOF_DH_M,
            "crown_frac": CROWN_FRAC,
            "snap_m": SNAP_M,
        },
        "height_m": {"min": round(float(h.min()), 2), "p50": round(float(np.median(h)), 2), "max": round(float(h.max()), 2)} if len(h) else None,
        "record": "little-endian float32 x, y, z, height, crown radius (world frame; y is the trunk base on terrain.glb)",
        "bin": {"file": "trees.bin", "bytes": os.path.getsize(path), "sha256": sha},
        "checks": checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("trees", len(trees), "moved", moved, report["trees"]["height_m"], {k: c["pass"] for k, c in checks.items()})
    return 0 if all(c["pass"] for c in checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
