import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
from pyproj import Geod, Transformer
from rasterio.features import rasterize
from rasterio.transform import Affine
from scipy import ndimage
from shapely.geometry import LineString, Point, Polygon, mapping, shape
from shapely.ops import transform as stransform
from shapely.ops import unary_union

import osmgeom

osm_path, to_dir, lid_dir, out_dir = sys.argv[1:5]
CAMPUS_WAY = "703666033"

meta = json.load(open(f"{lid_dir}/TRCA-GTA_2023_meta.json"))
dtm = np.load(f"{lid_dir}/TRCA-GTA_2023_dtm.npy")
dsm = np.load(f"{lid_dir}/TRCA-GTA_2023_dsm.npy")
T = Affine(*meta["dtm"]["window_transform"])
assert meta["dtm"]["window_transform"] == meta["dsm"]["window_transform"]
ndsm = dsm - dtm
to3979 = Transformer.from_crs("EPSG:4326", "EPSG:3979", always_xy=True).transform
proj = lambda g: stransform(to3979, g)

osm = osmgeom.load(osm_path)
nodes, ways = osm.nodes, osm.ways


def way_geom(wid):
    return osmgeom.way_geom(osm, wid)


campus_ll, ctags = way_geom(CAMPUS_WAY)
campus = proj(campus_ll)
lon0, lat0 = campus_ll.centroid.x, campus_ll.centroid.y
gx0_, gy0_ = to3979(lon0, lat0)
gx1_, gy1_ = to3979(lon0, lat0 + 0.002)
ground = Geod(ellps="GRS80").inv(lon0, lat0, lon0, lat0 + 0.002)[2]
K = float(np.hypot(gx1_ - gx0_, gy1_ - gy0_) / ground)
THETA = float(np.degrees(np.arctan2(gx1_ - gx0_, gy1_ - gy0_)))
assert 1.0 < K < 1.05 and 10 < abs(THETA) < 20, (K, THETA)
LEN_KEYS = {"osm_footway_path_m", "osm_service_m", "osm_sidewalk_tagged_m", "dist_m", "dist_osm_m"}


def to_ground(o, key=""):
    if isinstance(o, dict):
        return {k: to_ground(v, k) for k, v in o.items()}
    if isinstance(o, list):
        return [to_ground(v, key) for v in o]
    if isinstance(o, (int, float)) and not isinstance(o, bool):
        if "m2" in key:
            return round(o / K**2)
        if key in LEN_KEYS:
            return round(o / K, 1)
    return o


near = campus.buffer(60)

osm_b, osm_lines, osm_parking, osm_constr = [], [], [], []
for wid in ways:
    g, tags = way_geom(wid)
    if isinstance(g, LineString) and tags.get("highway"):
        gp = proj(g)
        if gp.intersects(near):
            osm_lines.append({"id": wid, "g": gp, "hw": tags["highway"], "tags": tags})
for fid, g, tags in osmgeom.areas(osm, lambda t: "building" in t or t.get("amenity") == "parking" or t.get("landuse") == "construction"):
    gp = proj(g)
    if not gp.intersects(near):
        continue
    if "building" in tags:
        osm_b.append({"id": fid, "g": gp, "tags": tags})
    if tags.get("amenity") == "parking":
        osm_parking.append(gp)
    if tags.get("landuse") == "construction":
        osm_constr.append({"id": fid, "g": gp, "tags": tags})
osm_trees = [p for p in (proj(Point(lon, lat)) for lon, lat, t in nodes.values() if t.get("natural") == "tree") if campus.contains(p)]


def load_to(name):
    try:
        feats = json.load(open(f"{to_dir}/{name}.geojson")).get("features", [])
    except FileNotFoundError:
        return []
    return [(proj(shape(f["geometry"])), f["properties"]) for f in feats if f.get("geometry")]


to_b = [(g, p) for g, p in load_to("buildings") if g.intersects(near)]
to_sw = [(g, p) for g, p in load_to("sidewalks") if g.intersects(campus)]
to_tree = [(g, p) for g, p in load_to("trees") if campus.contains(g)]
to_treed = [(g, p) for g, p in load_to("treed") if g.intersects(campus)]
to_park = [(g, p) for g, p in load_to("parking") if g.intersects(campus)]


def raster_mask(geom, erode=0.0):
    g = geom.buffer(-erode) if erode else geom
    if g.is_empty:
        g = geom
    return rasterize([(mapping(g), 1)], out_shape=dtm.shape, transform=T, dtype="uint8").astype(bool)


def stats(mask):
    v = ndsm[mask]
    if v.size == 0:
        return None
    return {
        "px": int(v.size),
        "p50": round(float(np.median(v)), 2),
        "p90": round(float(np.percentile(v, 90)), 2),
        "max": round(float(v.max()), 2),
        "base_dtm": round(float(np.percentile(dtm[mask], 10)), 2),
    }


campus_mask = raster_mask(campus)
osm_in = [b for b in osm_b if b["g"].intersection(campus).area > 0.5 * b["g"].area]
to_in = [(g, p) for g, p in to_b if g.area > 0 and g.intersection(campus).area > 0.5 * g.area]
osm_u = unary_union([b["g"] for b in osm_in]) if osm_in else Polygon()
to_u = unary_union([g for g, _ in to_in]) if to_in else Polygon()

buildings_out = []
for b in osm_in:
    t = b["tags"]
    tov = [(g, p) for g, p in to_in if g.intersection(b["g"]).area > 0.5 * g.area]
    to_h = [p["DERIVED_HEIGHT"] for _, p in tov if p.get("DERIVED_HEIGHT") is not None]
    buildings_out.append(
        {
            "osm_id": b["id"],
            "name": t.get("name"),
            "ref": t.get("ref"),
            "building": t.get("building"),
            "osm_height": t.get("height"),
            "osm_levels": t.get("building:levels"),
            "area_m2": round(b["g"].area),
            "lidar": stats(raster_mask(b["g"], 1.0)),
            "toronto_pieces": len(tov),
            "toronto_hmax": round(max(to_h), 2) if to_h else None,
            "toronto_area_cover": round(unary_union([g for g, _ in tov]).intersection(b["g"]).area / b["g"].area, 3) if tov else 0.0,
        }
    )

parts = lambda g: [p for p in (list(g.geoms) if hasattr(g, "geoms") else [g]) if isinstance(p, Polygon) and not p.is_empty]
miss_parts = [g for g in parts(to_u.difference(osm_u.buffer(1.0))) if g.area >= 20]
extra_parts = [g for g in parts(osm_u.difference(to_u.buffer(1.0))) if g.area >= 20]

pairs = []
for g, p in to_in:
    h = p.get("DERIVED_HEIGHT")
    if h is None or g.area < 25:
        continue
    s = stats(raster_mask(g, 1.0))
    if s:
        pairs.append((h, s["p50"]))
pa = np.array(pairs) if pairs else np.zeros((0, 2))
tall = pa[pa[:, 0] >= 2.5] if len(pa) else pa
err = np.abs(tall[:, 0] - tall[:, 1]) if len(tall) else np.zeros(0)
height_cmp = {
    "n_outlines_ge25m2": int(len(pa)),
    "n_ge2_5m": int(len(tall)),
    "median_abs_err_m": round(float(np.median(err)), 2) if err.size else None,
    "p90_abs_err_m": round(float(np.percentile(err, 90)), 2) if err.size else None,
    "within_1m_frac": round(float((err <= 1).mean()), 3) if err.size else None,
    "bias_toronto_minus_lidar_m": round(float(np.median(tall[:, 0] - tall[:, 1])), 2) if err.size else None,
}

tiers = []
for g, p in to_in:
    if p.get("ELEVATION") is None or p.get("DERIVED_HEIGHT") is None:
        continue
    e = p["ELEVATION"] + p["DERIVED_HEIGHT"]
    higher = [
        h
        for h, q in to_in
        if q.get("ELEVATION") is not None and q.get("DERIVED_HEIGHT") is not None and q["ELEVATION"] + q["DERIVED_HEIGHT"] > e + 0.5 and h.intersects(g)
    ]
    ex = g.difference(unary_union(higher)) if higher else g
    ex = ex.buffer(-1.0)
    if ex.is_empty or ex.area < 25:
        continue
    m = raster_mask(ex)
    if m.sum() < 25:
        continue
    tiers.append((e, float(np.median(dsm[m])), p["DERIVED_HEIGHT"], float(np.median(ndsm[m])), p["ELEVATION"] - float(np.median(dtm[m]))))
ta = np.array(tiers) if tiers else np.zeros((0, 5))
d_roof = ta[:, 0] - ta[:, 1]
d_h = ta[:, 2] - ta[:, 3]
height_tiers = {
    "n_tiers": int(len(ta)),
    "roof_elev_toronto_minus_dsm_median_m": round(float(np.median(d_roof)), 2),
    "roof_elev_abs_err_p50_m": round(float(np.median(np.abs(d_roof - np.median(d_roof)))), 2),
    "roof_elev_abs_err_p90_m": round(float(np.percentile(np.abs(d_roof - np.median(d_roof)), 90)), 2),
    "height_abs_err_p50_m": round(float(np.median(np.abs(d_h))), 2),
    "height_abs_err_p90_m": round(float(np.percentile(np.abs(d_h), 90)), 2),
    "within_1m_after_bias_frac": round(float((np.abs(d_roof - np.median(d_roof)) <= 1).mean()), 3),
    "base_elev_toronto_minus_dtm_median_m": round(float(np.median(ta[:, 4])), 2),
    "base_elev_abs_dev_p90_m": round(float(np.percentile(np.abs(ta[:, 4] - np.median(ta[:, 4])), 90)), 2),
}

way_ts = osm.way_ts
constr_u = unary_union([c["g"] for c in osm_constr]) if osm_constr else Polygon()


def locate(g):
    near_b = min(osm_in, key=lambda b: b["g"].distance(g)) if osm_in else None
    return {
        "area_m2": round(g.area),
        "nearest_osm": (near_b["tags"].get("ref") or near_b["tags"].get("name") or near_b["id"]) if near_b else None,
        "dist_m": round(near_b["g"].distance(g), 1) if near_b else None,
        "in_construction_frac": round(g.intersection(constr_u).area / g.area, 2),
        "lidar": stats(raster_mask(g, 1.0) if g.buffer(-1.0).area > 10 else raster_mask(g)),
    }


mismatch = {
    "toronto_not_in_osm": [locate(g) for g in miss_parts],
    "osm_not_in_toronto": [locate(g) for g in extra_parts],
    "osm_building_timestamps": {b["id"]: way_ts.get(b["id"]) for b in osm_in},
    "construction_timestamps": {c["id"]: way_ts.get(c["id"]) for c in osm_constr},
}

rough = ndimage.generic_filter(dsm, np.std, size=3)
known = to_u.union(osm_u)
built_mask = raster_mask(known.buffer(2.0)) if not known.is_empty else np.zeros_like(campus_mask)
cand = (ndsm > 2.5) & (rough < 0.25) & campus_mask & ~built_mask
lab, n = ndimage.label(cand)
sizes = ndimage.sum(cand, lab, range(1, n + 1)) if n else []
lidar_only = []
for i, sz in enumerate(sizes, 1):
    if sz >= 40:
        ys, xs = np.nonzero(lab == i)
        cx, cy = T * (xs.mean() + 0.5, ys.mean() + 0.5)
        pt = Point(cx, cy)
        lidar_only.append(
            {
                "area_m2": int(sz),
                "x": round(cx, 1),
                "y": round(cy, 1),
                "ndsm_p50": round(float(np.median(ndsm[lab == i])), 2),
                "in_construction": bool(constr_u.contains(pt)),
                "dist_osm_m": round(osm_u.distance(pt), 1),
            }
        )

veg = (ndsm > 3) & (rough >= 0.25) & campus_mask & ~built_mask
mx = ndimage.maximum_filter(np.where(veg, ndsm, 0), size=5)
peaks = veg & (ndsm == mx) & (ndsm > 4)
ys, xs = np.nonzero(peaks)
lidar_trees = [(*(T * (x + 0.5, y + 0.5)), float(ndsm[y, x])) for y, x in zip(ys, xs, strict=False)]

LEN = lambda kinds: round(sum(l["g"].intersection(campus).length for l in osm_lines if l["hw"] in kinds))
summary = {
    "campus": {"osm_way": CAMPUS_WAY, "tags": ctags, "area_m2": round(campus.area), "bounds_3979": [round(v, 1) for v in campus.bounds]},
    "lidar": {
        "project": "TRCA-GTA_2023",
        "date": meta["dtm"]["tags"].get("TIFFTAG_DATETIME"),
        "crs": meta["dtm"]["crs"],
        "res_m": meta["dtm"]["res"],
        "campus_px": int(campus_mask.sum()),
        "campus_valid_frac": float((dtm[campus_mask] > -1000).mean()),
        "campus_dtm_min": round(float(dtm[campus_mask].min()), 2),
        "campus_dtm_max": round(float(dtm[campus_mask].max()), 2),
    },
    "buildings": {
        "osm_count": len(osm_in),
        "osm_with_height": sum(1 for b in osm_in if "height" in b["tags"]),
        "osm_with_levels": sum(1 for b in osm_in if "building:levels" in b["tags"]),
        "osm_named": sum(1 for b in osm_in if "name" in b["tags"]),
        "osm_area_m2": round(osm_u.area),
        "toronto_outline_pieces": len(to_in),
        "toronto_area_m2": round(to_u.area),
        "toronto_area_not_in_osm_m2": round(sum(g.area for g in miss_parts)),
        "toronto_parts_not_in_osm_m2": [round(g.area) for g in miss_parts],
        "osm_area_not_in_toronto_m2": round(sum(g.area for g in extra_parts)),
        "osm_parts_not_in_toronto_m2": [round(g.area) for g in extra_parts],
        "toronto_last_geom_maint_ms": [min(p["LAST_GEOMETRY_MAINT"] for _, p in to_in), max(p["LAST_GEOMETRY_MAINT"] for _, p in to_in)] if to_in else None,
        "toronto_height_dist": [
            round(float(v), 2) for v in np.percentile([p["DERIVED_HEIGHT"] for _, p in to_in if p.get("DERIVED_HEIGHT") is not None], [0, 25, 50, 75, 100])
        ]
        if to_in
        else None,
        "lidar_only_flat_structures": lidar_only,
        "height_toronto_vs_lidar_naive": height_cmp,
        "height_toronto_vs_lidar_per_tier": height_tiers,
        "mismatch": mismatch,
    },
    "paths": {
        "osm_highway_kinds": sorted({l["hw"] for l in osm_lines if l["g"].intersects(campus)}),
        "osm_footway_path_m": LEN({"footway", "path", "pedestrian", "steps", "cycleway"}),
        "osm_service_m": LEN({"service"}),
        "osm_steps_ways": sum(1 for l in osm_lines if l["hw"] == "steps" and l["g"].intersects(campus)),
        "osm_sidewalk_tagged_m": round(sum(l["g"].intersection(campus).length for l in osm_lines if l["tags"].get("footway") == "sidewalk")),
        "toronto_sidewalk_polys": len(to_sw),
        "toronto_sidewalk_area_in_campus_m2": round(sum(g.intersection(campus).area for g, _ in to_sw)),
    },
    "parking": {
        "osm_area_m2": round(unary_union(osm_parking).intersection(campus).area) if osm_parking else 0,
        "toronto_area_m2": round(unary_union([g for g, _ in to_park]).intersection(campus).area) if to_park else 0,
        "toronto_polys": len(to_park),
    },
    "vegetation": {
        "osm_tree_nodes": len(osm_trees),
        "toronto_tree_points": len(to_tree),
        "toronto_tree_height_p50": round(float(np.median([p["DERIVED_HEIGHT"] for _, p in to_tree if p.get("DERIVED_HEIGHT")])), 2) if to_tree else None,
        "toronto_treed_area_m2": round(unary_union([g for g, _ in to_treed]).intersection(campus).area) if to_treed else 0,
        "lidar_canopy_m2": int(veg.sum()),
        "lidar_tree_peaks": len(lidar_trees),
    },
    "construction": [
        {"osm_id": c["id"], "tags": c["tags"], "area_m2": round(c["g"].intersection(campus).area), "lidar": stats(raster_mask(c["g"].intersection(campus)))}
        for c in osm_constr
        if c["g"].intersects(campus)
    ],
}
rings_of = lambda g: [p for p in getattr(g, "geoms", [g]) if p.geom_type == "Polygon"]
summary["buildings"]["osm_multipolygon_relations"] = sum(1 for b in osm_in if str(b["id"]).startswith("r"))
summary["buildings"]["osm_inner_rings"] = sum(len(p.interiors) for b in osm_in for p in rings_of(b["g"]))
summary["buildings"]["toronto_inner_rings"] = sum(len(p.interiors) for g, _ in to_in for p in rings_of(g))
summary = to_ground(summary)
summary["frame"] = {
    "grid": "EPSG:3979",
    "scale_k": round(K, 5),
    "true_north_from_grid_north_deg_cw_positive": round(THETA, 3),
    "note": "Areas (keys with m2) divided by k^2 and path lengths/distances by k to give ground metres; heights unaffected; px are 1 m grid cells.",
}
json.dump({"summary": summary, "buildings": to_ground(buildings_out)}, open(f"{out_dir}/audit.json", "w"), indent=1, default=str)

ox, oy = campus.centroid.x, campus.centroid.y
loc = lambda g: [[round(x - ox, 2), round(y - oy, 2)] for x, y in (g.exterior.coords if isinstance(g, Polygon) else g.coords)]
lines = lambda g: [s for s in (list(g.geoms) if hasattr(g, "geoms") else [g]) if isinstance(s, LineString) and not s.is_empty]
pad, step = 80, 3
minx, miny, maxx, maxy = campus.bounds
c0, r0 = [int(v) for v in ~T * (minx - pad, maxy + pad)]
c1, r1 = [int(v) for v in ~T * (maxx + pad, miny - pad)]
sub = dtm[r0:r1:step, c0:c1:step]
gx0, gy0 = T * (c0 + 0.5, r0 + 0.5)
bmap = {b["osm_id"]: b for b in buildings_out}
preview = {
    "origin_3979": [round(ox, 2), round(oy, 2)],
    "k": K,
    "theta_deg": THETA,
    "z0": round(float(np.percentile(dtm[campus_mask], 5)), 2),
    "dem": {
        "x0": round(gx0 - ox, 2),
        "y0": round(gy0 - oy, 2),
        "step": step,
        "w": int(sub.shape[1]),
        "h": int(sub.shape[0]),
        "z": [round(float(v), 2) for v in sub.ravel()],
    },
    "campus": loc(campus),
    "osm_buildings": [
        {
            "ring": loc(p),
            "holes": [[[round(x - ox, 2), round(y - oy, 2)] for x, y in r.coords] for r in p.interiors],
            "name": b["tags"].get("name"),
            "id": b["id"],
            "h": (bmap[b["id"]]["lidar"] or {}).get("p90"),
            "base": (bmap[b["id"]]["lidar"] or {}).get("base_dtm"),
            "toronto_h": bmap[b["id"]]["toronto_hmax"],
        }
        for b in osm_in
        for p in parts(b["g"])
    ],
    "toronto_buildings": [{"ring": loc(p), "h": pr.get("DERIVED_HEIGHT"), "base": pr.get("ELEVATION")} for g, pr in to_in for p in parts(g)],
    "toronto_missing_in_osm": [loc(p) for p in miss_parts],
    "lidar_only": [{**o, "x": round(o["x"] - ox, 1), "y": round(o["y"] - oy, 1)} for o in lidar_only],
    "paths": [{"kind": l["hw"], "pts": loc(s)} for l in osm_lines for s in lines(l["g"].intersection(near))],
    "sidewalks": [loc(p) for g, _ in to_sw for p in parts(g.intersection(near))],
    "parking": [loc(p) for g in osm_parking for p in parts(g.intersection(near))],
    "trees_lidar": [[round(x - ox, 1), round(y - oy, 1), round(h, 1)] for x, y, h in lidar_trees],
    "trees_osm": [[round(p.x - ox, 1), round(p.y - oy, 1)] for p in osm_trees],
}
json.dump(preview, open(f"{out_dir}/preview.json", "w"), separators=(",", ":"))
assert summary["lidar"]["campus_valid_frac"] == 1.0
assert len(sub) and sub.min() > 100, "DEM window must lie inside the lidar read"
print(json.dumps(summary, indent=1, default=str))
for b in buildings_out:
    print(json.dumps(b))
