"""Stage 9, vegetation: lidar canopy peaks in the slice, written as trees.bin and checked against the footprints, the site and the terrain.

python -I trees.py <campus.osm> <crossval.json> <hrdem_dir> <out_dir>

The detector starts from the audit's (analyze.py): canopy pixels have DSM - DTM above CANOPY_M, a rough DSM (3 x 3 std of at least ROUGH_M, which
tells crowns from flat roofs) and lie at least BUILT_BUFFER_M from an OSM footprint; a tree is a canopy pixel that is the maximum of its
PEAK_PX x PEAK_PX neighbourhood and taller than PEAK_M. The audit also masked validation-only Toronto outlines, which a bake may not read; instead,
a peak within ROOF_GAP_M of a flat raised surface of ROOF_PX pixels or more (buildings.py's roof test, the audit's lidar-only structure size) and
within ROOF_DH_M of that roof's height is a roof edge, not a crown: on the slice, 31 of the 34 peaks within 2 m of such a roof match its height,
against 3 of 22 between 2 and 3 m. Peaks outside the slice envelope or inside the construction site are dropped too. One crown can hold several
peaks, so the count is an upper bound and the manifest marks the asset estimated (FEASIBILITY_MATRIX F6).
trees.bin is little-endian float32 (x, y, z, height) per tree in the world frame: the trunk base on the DTM at the peak pixel centre, and the
canopy height there. The checks read it back: every tree in the slice and outside every footprint and the site, and every base on terrain.glb
(read from out_dir; it must record this run's inputs). The result is merged into <out_dir>/bake_report.json; a failed check exits 1.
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
import osmgeom
import terrain

CANOPY_M, ROUGH_M, BUILT_BUFFER_M, PEAK_PX, PEAK_M = 3.0, 0.25, 2.0, 5, 4.0
ROOF_PX, ROOF_GAP_M, ROOF_DH_M = 40, 3.0, 1.5
# Pixels of lidar around the slice, so the 3 x 3 roughness and the peak window see full neighbourhoods at its edge.
PAD_PX = 5
GROUND_TOL_M = 0.01
RECORD = np.dtype("<f4")


def detect(dtm, dsm, T, area, footprints, site):
    """Peaks in area (EPSG:2952) off footprints and site: EPSG:2952 easting and northing, CGVD2013 base height and canopy height."""
    (rows, cols), Tw = buildings.window(area, T, dtm.shape, PAD_PX)
    dtm, dsm = dtm[rows, cols], dsm[rows, cols]
    ndsm = dsm - dtm
    rough = ndimage.generic_filter(dsm, np.std, size=3)
    built = buildings.raster(footprints.buffer(BUILT_BUFFER_M), Tw, dtm.shape)
    canopy = (ndsm > CANOPY_M) & (rough >= ROUGH_M) & ~built
    peaks = canopy & (ndsm == ndimage.maximum_filter(np.where(canopy, ndsm, 0), size=PEAK_PX)) & (ndsm > PEAK_M)
    flat = (ndsm > buildings.ROOF_NDSM_M) & (rough < buildings.ROOF_ROUGH_M)
    lab, count = ndimage.label(flat)
    roofs = np.isin(lab, 1 + np.flatnonzero(ndimage.sum(flat, lab, range(1, count + 1)) >= ROOF_PX))
    if roofs.any():
        gap, (ir, ic) = ndimage.distance_transform_edt(~roofs, sampling=(-Tw.e, Tw.a), return_indices=True)
        peaks &= (gap >= ROOF_GAP_M) | (np.abs(ndsm - ndsm[ir, ic]) >= ROOF_DH_M)
    r, c = np.nonzero(peaks)
    e, n = terrain.dtm_to_bake(Tw.c + (c + 0.5) * Tw.a, Tw.f + (r + 0.5) * Tw.e)
    keep = shapely.contains_xy(area, e, n) & ~shapely.contains_xy(site, e, n) & ~shapely.contains_xy(footprints, e, n)
    return e[keep], n[keep], dtm[r, c][keep], ndsm[r, c][keep]


def write(path, e, n, base, height):
    x, y, z = frame.to_world(e, n, base)
    np.stack([x, y, z, height], 1).astype(RECORD).tofile(path)


def read(path):
    """trees.bin as an (n, 4) float32 array of world x, y, z and height."""
    return np.fromfile(path, RECORD).reshape(-1, 4)


def check(trees, area, footprints, site, tpos, ttri):
    x, z = trees[:, 0].astype("float64"), trees[:, 2].astype("float64")
    e, n, _ = frame.from_world(x, 0.0, z)
    covered, y = terrain.surface(tpos, ttri, x, z)
    off = np.abs(y - trees[covered, 1])
    placement = {
        "outside_slice": int((~shapely.contains_xy(area, e, n)).sum()),
        "in_footprints": int(shapely.contains_xy(footprints, e, n).sum()),
        "in_construction": int(shapely.contains_xy(site, e, n).sum()),
    }
    ground = {"uncovered": len(trees) - len(covered), "max_off_terrain_m": round(float(off.max()), 6) if len(off) else None, "threshold_m": GROUND_TOL_M}
    return {
        "placement": placement | {"pass": len(trees) > 0 and not any(placement.values())},
        "ground": ground | {"pass": len(off) > 0 and ground["uncovered"] == 0 and float(off.max()) <= GROUND_TOL_M},
    }


def main(osm_path, crossval_path, hrdem_dir, out_dir):
    area = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    inputs = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir)
    _, tpos, ttri, textras = glb.read(f"{out_dir}/terrain.glb")[0]
    if not terrain.same_inputs(textras, inputs):
        raise ValueError(f"stale {out_dir}/terrain.glb: baked from other inputs than this run; re-run make bake")
    dtm, dsm, T = buildings.load_lidar(hrdem_dir)
    footprints = terrain.footprints_2952(osm_path)
    site = buildings.construction(osmgeom.load(osm_path))
    path = f"{out_dir}/trees.bin"
    write(path, *detect(dtm, dsm, T, area, footprints, site))
    trees = read(path)
    checks = check(trees, area, footprints, site, tpos, ttri)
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
        "detector": {
            "canopy_m": CANOPY_M,
            "rough_m": ROUGH_M,
            "built_buffer_m": BUILT_BUFFER_M,
            "peak_px": PEAK_PX,
            "peak_m": PEAK_M,
            "roof_px": ROOF_PX,
            "roof_gap_m": ROOF_GAP_M,
            "roof_dh_m": ROOF_DH_M,
        },
        "height_m": {"min": round(float(h.min()), 2), "p50": round(float(np.median(h)), 2), "max": round(float(h.max()), 2)} if len(h) else None,
        "record": "little-endian float32 x, y, z, height (world frame; y is the trunk base on the DTM)",
        "bin": {"file": "trees.bin", "bytes": os.path.getsize(path), "sha256": sha},
        "checks": checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("trees", len(trees), report["trees"]["height_m"], {k: c["pass"] for k, c in checks.items()})
    return 0 if all(c["pass"] for c in checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
