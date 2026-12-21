"""Detect geometry conflicts between OSM paths, buildings, entrances and construction areas.

Run: python -I conflicts.py <campus.osm> <hrdem_dir> <out.json>
Geometry is compared in EPSG:2952 (MTM zone 10, scale 0.9999 at the campus), so lengths are ground metres.
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
from shapely.geometry import Point
from shapely.ops import transform as stransform
from shapely.ops import unary_union

import frame
import osmgeom

CAMPUS_WAY = "703666033"
PATH_KINDS = {"footway", "path", "pedestrian", "steps", "cycleway", "corridor", "living_street", "track", "service"}
PASSAGE_KEYS = ("tunnel", "covered", "indoor", "location", "layer", "level", "footway", "access")
ROOF_BUILDINGS = {"roof", "canopy", "carport"}
TOL_M = 1.0
ENTRANCE_NEAR_M = 3.0
ROOF_M = 2.5
ACTIONS = {
    "tagged_passage": "Keep: tagged as a passage, corridor or another level.",
    "under_roof_structure": "Keep: the building is a roof or canopy, so walking under it is expected.",
    "entrance_approach_overdrawn": "Keep the data; in the bake, end the walkable path at the entrance on the wall.",
    "terminates_inside_untagged": "Survey: the path ends inside the footprint with no entrance nearby (missing entrance or over-drawn path).",
    "no_roof_in_lidar": "Check imagery: no roof over the overlap in the 2023 lidar (footprint over-drawn, open walkway, or structure gone).",
    "untagged_pass_through_under_roof": "Survey: the path crosses under a roof with no passage tag (covered passage, indoor route or misplaced path).",
    "path_in_construction_area": "Exclude from the default walkable network until the site reopens.",
    "building_in_construction_area": "Check whether it still stands: the lidar predates the demolition.",
    "entrance_off_wall": "Snap to the wall in the bake if within 3 m; otherwise survey.",
    "entrance_in_construction": "Stale or temporary; exclude in the default state.",
    "building_overlap": "Mapping error; resolve before extrusion.",
}


def is_passage(t):
    return (
        t.get("tunnel") in {"building_passage", "yes"}
        or t.get("covered") == "yes"
        or t.get("indoor") == "yes"
        or t.get("location") == "indoor"
        or t.get("highway") == "corridor"
        or t.get("layer", "0") not in {"0", ""}
        or "level" in t
    )


def classify_path_building(path_tags, building_tags, terminates_inside, entrance_near, roof_frac):
    if building_tags.get("building") in ROOF_BUILDINGS:
        return "under_roof_structure"
    if is_passage(path_tags):
        return "tagged_passage"
    if terminates_inside:
        return "entrance_approach_overdrawn" if entrance_near else "terminates_inside_untagged"
    if roof_frac is not None and roof_frac < 0.5:
        return "no_roof_in_lidar"
    return "untagged_pass_through_under_roof"


def _samples(geom):
    segs = [s for s in getattr(geom, "geoms", [geom]) if s.geom_type == "LineString"]
    pts = [s.interpolate(d) for s in segs for d in np.arange(0.5, s.length, 1.0)]
    return pts or [geom.representative_point()]


def detect(buildings, paths, entrances, constructions, roof_sampler=None):
    """Return conflict dicts. Inputs are (id, metric geometry, tags) tuples; roof_sampler maps points to height above ground."""
    out = []
    for pid, line, pt in paths:
        for bid, poly, bt in buildings:
            if not line.intersects(poly):
                continue
            inter = line.intersection(poly)
            if inter.length <= TOL_M:
                continue
            inside = [e for e in (Point(line.coords[0]), Point(line.coords[-1])) if poly.contains(e)]
            crossings = line.intersection(poly.boundary)
            ent_near = not crossings.is_empty and any(e.distance(crossings) <= ENTRANCE_NEAR_M for _, e, _ in entrances)
            vals = np.asarray(roof_sampler(_samples(inter)), dtype=float) if roof_sampler else None
            roof_frac = float(np.mean(vals > ROOF_M)) if vals is not None and vals.size else None
            cls = classify_path_building(pt, bt, bool(inside), ent_near, roof_frac)
            at = inter.representative_point()
            out.append(
                {
                    "type": "path_building",
                    "class": cls,
                    "path_id": pid,
                    "highway": pt.get("highway"),
                    "path_tags": {k: pt[k] for k in PASSAGE_KEYS if k in pt},
                    "building_id": bid,
                    "building": bt.get("ref") or bt.get("name") or bt.get("building"),
                    "building_tag": bt.get("building"),
                    "overlap_m": round(inter.length, 2),
                    "terminates_inside": bool(inside),
                    "depth_m": round(max((e.distance(poly.boundary) for e in inside), default=0.0), 2),
                    "entrance_within_3m": bool(ent_near),
                    "roof_frac": None if roof_frac is None else round(roof_frac, 2),
                    "ndsm_p50": None if vals is None else round(float(np.median(vals)), 2),
                    "at": (at.x, at.y),
                }
            )
    walls = unary_union([p.boundary for _, p, _ in buildings]) if buildings else None
    sites = unary_union([g for _, g, _ in constructions]) if constructions else None
    for eid, e, _et in entrances:
        if sites is not None and sites.contains(e):
            out.append({"type": "entrance", "class": "entrance_in_construction", "node_id": eid, "at": (e.x, e.y)})
            continue
        d = e.distance(walls) if walls is not None else None
        if d is None or d > TOL_M:
            out.append({"type": "entrance", "class": "entrance_off_wall", "node_id": eid, "dist_m": None if d is None else round(d, 2), "at": (e.x, e.y)})
    for pid, line, pt in paths:
        for cid, g, _ in constructions:
            inter = line.intersection(g)
            if inter.length > TOL_M:
                at = inter.representative_point()
                out.append(
                    {
                        "type": "construction",
                        "class": "path_in_construction_area",
                        "path_id": pid,
                        "highway": pt.get("highway"),
                        "site_id": cid,
                        "length_m": round(inter.length, 2),
                        "at": (at.x, at.y),
                    }
                )
    for bid, poly, bt in buildings:
        for _, g, _ in constructions:
            a = poly.intersection(g).area
            if a > 1.0:
                at = poly.intersection(g).representative_point()
                out.append(
                    {
                        "type": "construction",
                        "class": "building_in_construction_area",
                        "building_id": bid,
                        "building": bt.get("ref") or bt.get("name"),
                        "area_m2": round(a, 1),
                        "frac": round(a / poly.area, 3),
                        "at": (at.x, at.y),
                    }
                )
    for i, (aid, a, at_) in enumerate(buildings):
        for bid, b, bt in buildings[i + 1 :]:
            ov = a.intersection(b)
            if ov.area > 1.0 and "building:part" not in at_ and "building:part" not in bt:
                p = ov.representative_point()
                out.append(
                    {"type": "building_overlap", "class": "building_overlap", "building_ids": [aid, bid], "area_m2": round(ov.area, 1), "at": (p.x, p.y)}
                )
    for c in out:
        c["action"] = ACTIONS[c["class"]]
    return out


def main(osm_path, lid_dir, out_path):
    from pyproj import Transformer
    from rasterio.transform import Affine, rowcol

    osm = osmgeom.load(osm_path)
    to_m, to_ll = frame.lonlat_to_bake, frame.bake_to_lonlat
    m = lambda g: stransform(to_m, g)
    campus = m(osmgeom.way_geom(osm, CAMPUS_WAY)[0])
    near = campus.buffer(60)
    buildings = [(i, m(g), t) for i, g, t in osmgeom.areas(osm, lambda t: "building" in t)]
    buildings = [b for b in buildings if b[1].intersects(near)]
    constructions = [(i, m(g), t) for i, g, t in osmgeom.areas(osm, lambda t: t.get("landuse") == "construction")]
    constructions = [c for c in constructions if c[1].intersects(campus)]
    paths = []
    for wid in osm.ways:
        g, t = osmgeom.way_geom(osm, wid)
        if t.get("highway") in PATH_KINDS and g is not None and g.geom_type == "LineString":
            gm = m(g)
            if gm.intersects(near):
                paths.append((wid, gm, t))
    entrances = [(nid, m(Point(lon, lat)), t) for nid, (lon, lat, t) in osm.nodes.items() if "entrance" in t or "door" in t]
    entrances = [e for e in entrances if campus.buffer(5).contains(e[1])]

    meta = json.load(open(f"{lid_dir}/TRCA-GTA_2023_meta.json"))
    ndsm = np.load(f"{lid_dir}/TRCA-GTA_2023_dsm.npy") - np.load(f"{lid_dir}/TRCA-GTA_2023_dtm.npy")
    T = Affine(*meta["dtm"]["window_transform"])
    to_grid = Transformer.from_crs(2952, 3979, always_xy=True).transform

    def roof(pts):
        xs, ys = to_grid(np.array([p.x for p in pts]), np.array([p.y for p in pts]))
        r, c = rowcol(T, xs, ys)
        return ndsm[np.asarray(r), np.asarray(c)]

    found = detect(buildings, paths, entrances, constructions, roof)
    for c in found:
        lon, lat = to_ll(*c.pop("at"))
        c["lonlat"] = [round(lon, 7), round(lat, 7)]
    counts = {}
    for c in found:
        counts[c["class"]] = counts.get(c["class"], 0) + 1
    result = {
        "tolerance_m": TOL_M,
        "frame": "EPSG:2952",
        "inputs": {"buildings": len(buildings), "paths": len(paths), "entrances": len(entrances), "construction_areas": len(constructions)},
        "counts": counts,
        "conflicts": found,
    }
    json.dump(result, open(out_path, "w"), indent=1)
    print(json.dumps({"inputs": result["inputs"], "counts": counts}))
    for c in sorted((c for c in found if c["type"] == "path_building"), key=lambda c: -c["overlap_m"]):
        print(
            c["overlap_m"],
            c["class"],
            c["path_id"],
            c["highway"],
            c["building_id"],
            c["building"],
            c["path_tags"],
            "roof",
            c["roof_frac"],
            "ndsm",
            c["ndsm_p50"],
            "depth",
            c["depth_m"],
            "ent",
            c["entrance_within_3m"],
        )


if __name__ == "__main__":
    main(*sys.argv[1:4])
