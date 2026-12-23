"""Stage 2, terrain: the HRDEM DTM (1 m) over the slice, as a mesh in the world frame, written as terrain.glb and checked by G4.

python -I terrain.py <campus.osm> <crossval.json> <hrdem_dir> <out_dir>

G4 reads terrain.glb back and compares the mesh surface with the DTM at every DTM pixel centre inside the slice envelope and outside
OSM building footprints. The result is merged into <out_dir>/bake_report.json; a failed check exits 1.
"""

import glob
import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely
from pyproj import Transformer
from rasterio.transform import Affine

import fetch
import frame
import glb
import osmgeom

DTM_CRS = "EPSG:3979"
SOURCE = "hrdem_trca_gta_2023"
G4 = {"rmse_m": 0.3, "max_m": 1.0}
HRDEM = ("TRCA-GTA_2023_dtm.npy", "TRCA-GTA_2023_dsm.npy", "TRCA-GTA_2023_meta.json")
GROUND = ("ground", [0.36, 0.42, 0.30, 1.0])

bake_to_dtm = Transformer.from_crs(frame.BAKE_CRS, DTM_CRS, always_xy=True).transform
dtm_to_bake = Transformer.from_crs(DTM_CRS, frame.BAKE_CRS, always_xy=True).transform


FACADES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "facades.json")
EXTERIORS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "exteriors")
GROUND_PLAN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ground.json")
TREE_SURVEY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "trees.json")
PROPS_PLAN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "props.json")


def bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path=None):
    """sha256 of the inputs a bake stage reads; terrain, buildings and collision record them in their node extras, and later stages refuse a mismatch.
    A stage that reads agent.json also reads facades.json (the CITE massing) with exteriors/*.json (the building exteriors), or the
    layouts of solid things (ground.json, with its steps, curbs and walls, and trees.json, with its trunks), so their hashes are recorded with the agent's."""
    out = {"osm": fetch.sha256([osm_path]), "crossval": fetch.sha256([crossval_path]), "hrdem_window": fetch.sha256([f"{hrdem_dir}/{f}" for f in HRDEM])}
    if agent_path is None:
        return out
    looks = [FACADES, *glob.glob(f"{EXTERIORS}/*.json")]
    return {**out, "agent": fetch.sha256([agent_path]), "facades": fetch.sha256(looks), "ground": fetch.sha256([GROUND_PLAN, TREE_SURVEY, PROPS_PLAN])}


def same_inputs(extras, inputs):
    """True if a GLB node's extras record these bake inputs; terrain records all of them but agent."""
    recorded = extras.get("inputs")
    return recorded is not None and recorded == {k: inputs.get(k) for k in recorded}


def load_dtm(hrdem_dir):
    meta = json.load(open(f"{hrdem_dir}/TRCA-GTA_2023_meta.json"))["dtm"]
    T = Affine(*meta["window_transform"])
    if meta["crs"] != DTM_CRS or T.b or T.d or T.a <= 0 or T.e >= 0:
        raise ValueError(f"DTM must be a north-up {DTM_CRS} raster, got {meta['crs']} {T}")
    return np.load(f"{hrdem_dir}/TRCA-GTA_2023_dtm.npy").astype("float64"), T, meta["nodata"]


def lattice_mesh(dtm, T, nodata, area):
    """A vertex at every DTM pixel centre near area (an EPSG:2952 polygon), placed through EPSG:2952 into the world frame.

    Heights are the DTM's own samples, never resampled: a grid aligned to EPSG:2952 sits 14.1 degrees off the lidar lattice and
    smears sharp steps such as the slice's 3-6 m walls (G4 max 1.48 m measured). Returns world positions (float32) and upward-facing triangles (uint32).
    """
    ce, cn = np.array(area.buffer(3.0).exterior.coords).T
    gx, gy = bake_to_dtm(ce, cn)
    c0, c1 = int(np.floor((gx.min() - T.c) / T.a)), int(np.ceil((gx.max() - T.c) / T.a))
    r0, r1 = int(np.floor((gy.max() - T.f) / T.e)), int(np.ceil((gy.min() - T.f) / T.e))
    if c0 < 0 or r0 < 0 or c1 > dtm.shape[1] or r1 > dtm.shape[0]:
        raise ValueError("terrain area outside the DTM window: widen the hrdem window")
    C, R = np.meshgrid(np.arange(c0, c1), np.arange(r0, r1))
    h = dtm[R, C].ravel()
    if (nodata is not None and (h == nodata).any()) or not np.isfinite(h).all():
        raise ValueError("terrain area touches DTM nodata")
    e, n = dtm_to_bake(T.c + (C.ravel() + 0.5) * T.a, T.f + (R.ravel() + 0.5) * T.e)
    w = c1 - c0
    a = ((np.arange(r1 - r0 - 1)[:, None]) * w + np.arange(w - 1)[None, :]).ravel()
    # North-up raster: a+1 lies east of a and a+w south of it, so (a, a+w, a+1) is counter-clockwise seen from above: faces point +Y.
    tri = np.concatenate([np.stack([a, a + w, a + 1], 1), np.stack([a + 1, a + w, a + w + 1], 1)])
    tri = tri[shapely.contains_xy(area.buffer(2.0), e[tri].mean(1), n[tri].mean(1))]
    used, tri = np.unique(tri, return_inverse=True)
    x, y, z = frame.to_world(e[used], n[used], h[used])
    return np.stack([x, y, z], 1).astype("<f4"), tri.reshape(-1, 3).astype("<u4")


def surface(pos, tri, x, z):
    """Height of the mesh under world points (x, z): the indices of the points it covers, and the world y there."""
    v = pos[tri].astype("float64")
    tree = shapely.STRtree(shapely.polygons(v[:, :, [0, 2]]))
    pi, ti = tree.query(shapely.points(x, z), predicate="intersects")
    first = np.unique(pi, return_index=True)[1]
    pi, ti = pi[first], ti[first]
    a, b, c = v[ti, 0], v[ti, 1], v[ti, 2]
    d = (b[:, 2] - c[:, 2]) * (a[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (a[:, 2] - c[:, 2])
    wa = ((b[:, 2] - c[:, 2]) * (x[pi] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (z[pi] - c[:, 2])) / d
    wb = ((c[:, 2] - a[:, 2]) * (x[pi] - c[:, 0]) + (a[:, 0] - c[:, 0]) * (z[pi] - c[:, 2])) / d
    return pi, wa * a[:, 1] + wb * b[:, 1] + (1 - wa - wb) * c[:, 1]


def g4(pos, tri, dtm, T, nodata, envelope, footprints):
    """Mesh height minus DTM at DTM pixel centres inside envelope and outside footprints (EPSG:2952 polygons)."""
    ce, cn = np.array(envelope.exterior.coords).T
    gx, gy = bake_to_dtm(ce, cn)
    c0, c1 = int(np.floor((gx.min() - T.c) / T.a)), int(np.ceil((gx.max() - T.c) / T.a))
    r0, r1 = int(np.floor((gy.max() - T.f) / T.e)), int(np.ceil((gy.min() - T.f) / T.e))
    C, R = np.meshgrid(np.arange(max(c0, 0), min(c1, dtm.shape[1])), np.arange(max(r0, 0), min(r1, dtm.shape[0])))
    e, n = dtm_to_bake(T.c + (C.ravel() + 0.5) * T.a, T.f + (R.ravel() + 0.5) * T.e)
    inside = shapely.contains_xy(envelope, e, n)
    keep = inside & ~shapely.contains_xy(footprints, e, n) if footprints is not None else inside
    h_dtm = dtm[R.ravel(), C.ravel()][keep]
    if nodata is not None and (h_dtm == nodata).any():
        raise ValueError("G4 sample touches DTM nodata")
    x, _, z = frame.to_world(e[keep], n[keep], 0.0)
    pi, y = surface(pos, tri, x, z)
    err = frame.from_world(x[pi], y, z[pi])[2] - h_dtm[pi]
    uncovered = int(keep.sum() - len(pi))
    if len(err) == 0:
        return {"samples": 0, "uncovered": uncovered, "threshold": G4, "pass": False}
    rmse, worst = float(np.sqrt(np.mean(err**2))), float(np.abs(err).max())
    return {
        "rmse_m": round(rmse, 6),
        "max_m": round(worst, 6),
        "p95_m": round(float(np.percentile(np.abs(err), 95)), 6),
        "samples": len(err),
        "excluded_in_footprints": int(inside.sum() - keep.sum()),
        "uncovered": uncovered,
        "threshold": G4,
        "pass": uncovered == 0 and rmse <= G4["rmse_m"] and worst <= G4["max_m"],
    }


def footprints_2952(osm_path):
    to_bake = lambda c: np.column_stack(frame.lonlat_to_bake(c[:, 0], c[:, 1]))
    return shapely.union_all([shapely.transform(g, to_bake) for _, g, _ in osmgeom.areas(osmgeom.load(osm_path), lambda t: "building" in t)])


def main(osm_path, crossval_path, hrdem_dir, out_dir):
    envelope = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    dtm, T, nodata = load_dtm(hrdem_dir)
    pos, tri = lattice_mesh(dtm, T, nodata, envelope)
    os.makedirs(out_dir, exist_ok=True)
    path = f"{out_dir}/terrain.glb"
    origin = [frame.ORIGIN_E, frame.ORIGIN_N, frame.ORIGIN_H]
    extras = {"height_source": SOURCE, "estimated": False, "crs": frame.BAKE_CRS, "vertical": "CGVD2013", "origin": origin}
    extras["inputs"] = bake_inputs(osm_path, crossval_path, hrdem_dir)
    glb.write(path, [("terrain", pos, tri, extras, GROUND)], "seneca-simulator pipeline/terrain.py")
    _, pos, tri, _ = glb.read(path)[0]
    check = g4(pos, tri, dtm, T, nodata, envelope, footprints_2952(osm_path))
    with open(path, "rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    h = pos[:, 1].astype("float64") + frame.ORIGIN_H
    report_path = f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    report["terrain"] = {
        "sources": [SOURCE, "osm"],
        "frame": {"crs": frame.BAKE_CRS, "vertical": "CGVD2013", "origin": origin, "axes": "x=E,y=up,z=-N"},
        "slice_envelope_2952": [round(v, 2) for v in envelope.bounds],
        "mesh": {"vertices": "DTM pixel centres (1 m EPSG:3979 lattice) via EPSG:2952", "vertex_count": len(pos), "triangles": len(tri)},
        "height_cgvd2013_m": {"min": round(float(h.min()), 3), "max": round(float(h.max()), 3)},
        "glb": {"file": "terrain.glb", "bytes": os.path.getsize(path), "sha256": sha},
        "checks": {"G4": check},
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("terrain", report["terrain"]["mesh"], "G4", check)
    return 0 if check["pass"] else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
