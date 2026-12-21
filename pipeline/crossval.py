"""Phase 2.5 cross-validation of 3D Massing, lidar, OSM, Toronto outlines and the official campus map.

Run: python -I crossval.py <campus.osm> <toronto_dir> <hrdem_dir> <massing.geojson> <campus_map.pdf> <conflicts.json> <preview.json> <out_dir>
Areas and distances are ground metres in EPSG:2952; lidar statistics are sampled on the EPSG:3979 lidar grid.
"""

import heapq
import json
import os
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import pymupdf
import pyproj
from pyproj import Transformer
from rasterio.features import rasterize
from rasterio.transform import Affine
from scipy import ndimage
from shapely import force_2d
from shapely.geometry import LineString, Point, mapping, shape
from shapely.ops import transform as stransform
from shapely.ops import unary_union

import frame
import osmgeom

osm_path, to_dir, lid_dir, massing_path, pdf_path, conflicts_path, preview_path, out_dir = sys.argv[1:9]
CAMPUS_WAY = "703666033"
WALK = {"footway", "path", "pedestrian", "steps", "cycleway", "corridor", "living_street"}
SHARED = {"service", "track", "unclassified", "residential"}
r2 = lambda v: None if v is None else round(float(v), 2)
r3 = lambda v: None if v is None else round(float(v), 3)
tf = lambda a, b: Transformer.from_crs(a, b, always_xy=True).transform
ll_g, ll_m, m_g, g_m, m_ll, wm_ll = tf(4326, 3979), frame.lonlat_to_bake, tf(2952, 3979), tf(3979, 2952), frame.bake_to_lonlat, tf(3857, 4326)
M = lambda g: stransform(ll_m, g)
MG = lambda g: stransform(m_g, g)

meta = json.load(open(f"{lid_dir}/TRCA-GTA_2023_meta.json"))
dtm = np.load(f"{lid_dir}/TRCA-GTA_2023_dtm.npy").astype("float64")
dsm = np.load(f"{lid_dir}/TRCA-GTA_2023_dsm.npy").astype("float64")
ndsm = dsm - dtm
T = Affine(*meta["dtm"]["window_transform"])
mu1 = ndimage.uniform_filter(dsm, 3)
rough = np.sqrt(np.maximum(ndimage.uniform_filter(dsm * dsm, 3) - mu1 * mu1, 0))


def mask(gm, erode=0.0):
    g = MG(gm)
    h = g.buffer(-erode) if erode else g
    h = g if h.is_empty else h
    if h.is_empty:
        return np.zeros(dtm.shape, bool)
    return rasterize([(mapping(h), 1)], out_shape=dtm.shape, transform=T, dtype="uint8").astype(bool)


def lstats(gm, erode=1.0):
    mk = mask(gm, erode)
    v = ndsm[mk]
    if v.size < 5:
        return None
    return {
        "px": int(v.size),
        "p50": r2(np.median(v)),
        "p90": r2(np.percentile(v, 90)),
        "dsm_p50": r2(np.median(dsm[mk])),
        "dtm_p10": r2(np.percentile(dtm[mk], 10)),
    }


polys = lambda g: [p for p in getattr(g, "geoms", [g]) if p.geom_type == "Polygon" and not p.is_empty]
iou = lambda a, b: a.intersection(b).area / a.union(b).area if a.union(b).area else None

osm = osmgeom.load(osm_path)
campus_ll = osmgeom.way_geom(osm, CAMPUS_WAY)[0]
campus = M(campus_ll)
inside = lambda gm: gm.area > 0 and gm.intersection(campus).area > 0.5 * gm.area
bld = [{"id": i, "m": M(g), "tags": t} for i, g, t in osmgeom.areas(osm, lambda t: "building" in t)]
bld = [b for b in bld if inside(b["m"])]
label = lambda b: b["tags"].get("ref") or b["tags"].get("name") or b["id"]
sites = unary_union([M(g) for _, g, t in osmgeom.areas(osm, lambda t: t.get("landuse") == "construction") if M(g).intersects(campus)])
campus_mask, site_mask = mask(campus), mask(sites)
ou = unary_union([b["m"] for b in bld])

mass = []
for f in json.load(open(massing_path))["features"]:
    gm = M(stransform(wm_ll, force_2d(shape(f["geometry"]))))
    if inside(gm):
        mass.append({"m": gm, "p": f["properties"]})
tor = [(M(shape(f["geometry"])), f["properties"]) for f in json.load(open(f"{to_dir}/buildings.geojson"))["features"] if f.get("geometry")]
tor = [(g, p) for g, p in tor if inside(g)]
mu = unary_union([x["m"] for x in mass])
tu = unary_union([g for g, _ in tor])


def diff_parts(a, b):
    return [p for p in polys(a.difference(b.buffer(1.0))) if p.area >= 20]


def nearest(g):
    b = min(bld, key=lambda b: b["m"].distance(g))
    c = g.representative_point()
    return label(b), r2(b["m"].distance(g)), [round(v, 6) for v in m_ll(c.x, c.y)]


def tier_compare(pieces):
    rows, higher = [], None
    for gm, base, h in sorted([p for p in pieces if p[1] is not None and p[2] is not None], key=lambda p: -(p[1] + p[2])):
        own = gm if higher is None else gm.difference(higher)
        higher = gm if higher is None else higher.union(gm)
        if own.area < 25:
            continue
        s = lstats(own, 1.0)
        if not s or s["px"] < 10:
            continue
        rows.append({"roof_err": base + h - s["dsm_p50"], "h_err": h - s["p50"], "base_err": base - s["dtm_p10"], "own": own})
    return rows


def summarize(rows):
    if not rows:
        return None
    re_, he, be = (np.array([r[k] for r in rows]) for k in ("roof_err", "h_err", "base_err"))
    bias = np.median(re_)
    return {
        "n_tiers": len(rows),
        "roof_minus_dsm_median_m": r2(bias),
        "roof_abs_err_p50_m": r2(np.median(abs(re_))),
        "roof_abs_err_p90_m": r2(np.percentile(abs(re_), 90)),
        "within_1m_after_bias_frac": r3(np.mean(abs(re_ - bias) <= 1)),
        "within_2m_after_bias_frac": r3(np.mean(abs(re_ - bias) <= 2)),
        "height_abs_err_p50_m": r2(np.median(abs(he))),
        "height_abs_err_p90_m": r2(np.percentile(abs(he), 90)),
        "base_minus_dtm_median_m": r2(np.median(be)),
        "base_abs_dev_p90_m": r2(np.percentile(abs(be - np.median(be)), 90)),
    }


mass_rows = tier_compare([(x["m"], x["p"].get("baseelev"), x["p"].get("bldgheight")) for x in mass])
tor_rows = tier_compare([(g, p.get("ELEVATION"), p.get("DERIVED_HEIGHT")) for g, p in tor])
in_site = [x for x in mass if x["m"].intersection(sites).area > 0.5 * x["m"].area]
per_building = []
for b in bld:
    s = lstats(b["m"], 1.0)
    hs = [x["p"]["bldgheight"] for x in mass if x["m"].intersection(b["m"]).area > 0.5 * x["m"].area and x["p"].get("bldgheight") is not None]
    per_building.append(
        {
            "id": b["id"],
            "label": label(b),
            "massing_cover_frac": r2(b["m"].intersection(mu).area / b["m"].area),
            "toronto_cover_frac": r2(b["m"].intersection(tu).area / b["m"].area),
            "massing_hmax": r2(max(hs)) if hs else None,
            "lidar_p90": s and s["p90"],
            "lidar_base": s and s["dtm_p10"],
            "massing_minus_lidar_p90_m": r2(max(hs) - s["p90"]) if hs and s else None,
            "inner_rings": sum(len(p.interiors) for p in polys(b["m"])),
        }
    )
massing = {
    "pieces_in_campus": len(mass),
    "building_ids": len(Counter(x["p"]["buildingid"] for x in mass)),
    "sources": dict(Counter(x["p"]["source"] for x in mass)),
    "area_m2": round(mu.area),
    "inner_rings": sum(len(p.interiors) for x in mass for p in polys(x["m"])),
    "iou_vs_osm": r3(iou(mu, ou)),
    "iou_vs_toronto_2021_outlines": r3(iou(mu, tu)),
    "sym_diff_vs_toronto_2021_m2": round(mu.symmetric_difference(tu).area),
    "massing_not_in_osm": [
        {"area_m2": round(p.area), "in_construction_frac": r2(p.intersection(sites).area / p.area), "nearest_osm": nearest(p), "lidar_2023": lstats(p)}
        for p in diff_parts(mu, ou)
    ],
    "osm_not_in_massing": [{"area_m2": round(p.area), "nearest_osm": nearest(p), "lidar_2023": lstats(p)} for p in diff_parts(ou, mu)],
    "pieces_mostly_in_construction_area": {
        "count": len(in_site),
        "area_m2": round(unary_union([x["m"] for x in in_site]).area) if in_site else 0,
        "height_range_m": [r2(min(x["p"]["bldgheight"] for x in in_site)), r2(max(x["p"]["bldgheight"] for x in in_site))] if in_site else None,
    },
    "height_vs_lidar_per_tier": summarize(mass_rows),
}
toronto = {
    "pieces_in_campus": len(tor),
    "inner_rings": sum(len(p.interiors) for g, _ in tor for p in polys(g)),
    "height_vs_lidar_per_tier": summarize(tor_rows),
}

pyproj.network.set_network_enabled(True)
c = campus_ll.centroid
d28 = Transformer.from_crs("EPSG:4617+5713", "EPSG:4617+6647", always_xy=True).transform(c.x, c.y, 100.0)[2] - 100.0
if not np.isfinite(d28) or abs(d28) < 1e-6:
    sys.exit(f"CGVD28 -> CGVD2013 returned {d28}: PROJ could not load the NRCan geoid grids (download from cdn.proj.org, cached after the first run)")
tb = toronto["height_vs_lidar_per_tier"]["base_minus_dtm_median_m"] if toronto["height_vs_lidar_per_tier"] else None
mb = massing["height_vs_lidar_per_tier"]["base_minus_dtm_median_m"] if massing["height_vs_lidar_per_tier"] else None
datum = {
    "hrdem_vertical": "CGVD2013 (NRCan HRDEM product specification, ed. 1.7, 2026-05-19)",
    "horizontal": meta["dtm"]["crs"],
    "cgvd2013_minus_cgvd28_at_campus_m": r3(d28),
    "toronto_base_minus_dtm_m": tb,
    "massing_base_minus_dtm_m": mb,
    "toronto_base_minus_dtm_if_toronto_is_cgvd28_m": r2(tb + d28) if tb is not None and d28 is not None else None,
    "massing_base_minus_dtm_if_massing_is_cgvd28_m": r2(mb + d28) if mb is not None and d28 is not None else None,
}

roofs = (ndsm > 2.5) & (rough < 0.25) & campus_mask & ~site_mask
cg = MG(campus).centroid


def align(gm):
    fm = mask(gm) & campus_mask & ~site_mask
    res = {}
    for dr in range(-5, 6):
        for dc in range(-5, 6):
            sh = np.roll(np.roll(fm, dr, 0), dc, 1)
            res[(dr, dc)] = (sh & roofs).sum() / (sh | roofs).sum()
    (dr, dc), j = max(res.items(), key=lambda kv: kv[1])
    e0, n0 = g_m(cg.x, cg.y)
    e1, n1 = g_m(cg.x + dc * T.a, cg.y + dr * T.e)
    return {
        "iou_at_zero": r3(res[(0, 0)]),
        "best_iou": r3(j),
        "best_shift_east_m": r2(e1 - e0),
        "best_shift_north_m": r2(n1 - n0),
        "best_shift_m": r2(np.hypot(e1 - e0, n1 - n0)),
    }


alignment = {
    "reference": "lidar roofs: nDSM > 2.5 m and 3x3 DSM std < 0.25 m, campus minus construction area",
    "search": "integer 1 m grid shifts within +-5 m",
    "osm": align(ou),
    "toronto_2021": align(tu),
    "massing_2026": align(mu),
}

page = pymupdf.open(pdf_path)[0]
words = page.get_text("words")
centre = lambda w: np.array([(w[0] + w[2]) / 2, -(w[1] + w[3]) / 2])
find = lambda t: [w for w in words if w[4] == t]
anchors = {k: centre(find(k)[0]) for k in ["A", "B", "C", "D", "E", "K", "Residence"] if len(find(k)) == 1}
osm_anchor = {
    **{b["tags"]["ref"]: b for b in bld if b["tags"].get("ref") in anchors},
    **{"Residence": b for b in bld if "Residence" in (b["tags"].get("name") or "")},  # noqa: B035 the last match wins, as validated
}
keys = [k for k in anchors if k in osm_anchor]
src = np.array([anchors[k] for k in keys])
dst = np.array([[osm_anchor[k]["m"].centroid.x, osm_anchor[k]["m"].centroid.y] for k in keys])


def fit(s, d):
    ms, md = s.mean(0), d.mean(0)
    U, S, Vt = np.linalg.svd((d - md).T @ (s - ms) / len(s))
    D = np.diag([1, np.sign(np.linalg.det(U @ Vt))])
    R = U @ D @ Vt
    sc = np.trace(np.diag(S) @ D) / ((s - ms) ** 2).sum(1).mean()
    return (lambda p: sc * (R @ np.asarray(p, float).T).T + (md - sc * R @ ms)), sc, float(np.degrees(np.arctan2(R[1, 0], R[0, 0])))


f_all, scale, rot = fit(src, dst)
res_fit = np.linalg.norm(f_all(src) - dst, axis=1)
loo = [float(np.linalg.norm(fit(np.delete(src, i, 0), np.delete(dst, i, 0))[0](src[i : i + 1])[0] - dst[i])) for i in range(len(keys))]


def pair(a, b):
    wa = find(a)[0]
    wb = min(find(b), key=lambda w: np.linalg.norm(centre(w) - centre(wa)))
    return (centre(wa) + centre(wb)) / 2


pitches = [(i, M(g)) for i, g, t in osmgeom.areas(osm, lambda t: t.get("leisure") == "pitch")]
map_labels = {}
for name, pos in {
    "Parking Garage": pair("Garage", "Parking"),
    "Future Health & Wellness Centre": pair("Health", "Wellness"),
    "SenecaFields & StingDome": pair("StingDome", "SenecaFields"),
}.items():
    x, y = f_all(pos[None])[0]
    p = Point(x, y)
    hit = [label(b) for b in bld if b["m"].contains(p)]
    map_labels[name] = {
        "ground_xy_2952": [r2(x), r2(y)],
        "inside_osm_building": hit,
        "nearest_osm_building": nearest(p),
        "dist_to_construction_area_m": r2(p.distance(sites)),
        "nearest_pitch": min(((i, r2(g.distance(p))) for i, g in pitches), key=lambda t: t[1]) if pitches else None,
    }
campus_map = {
    "anchors": keys,
    "scale_m_per_pt": r3(scale),
    "rotation_deg": r2(rot),
    "fit_residual_m": dict(zip(keys, map(r2, res_fit), strict=False)),
    "fit_rms_m": r2(np.sqrt(np.mean(res_fit**2))),
    "leave_one_out_residual_m": dict(zip(keys, map(r2, loo), strict=False)),
    "projected_labels": map_labels,
    "map_buildings_absent_from_osm": [k for k in anchors if k not in osm_anchor],
}

ent_nodes = {n: Point(ll_m(lon, lat)) for n, (lon, lat, t) in osm.nodes.items() if "entrance" in t}


def graph(kinds, routable=False):
    """Walk graph. routable drops ways closed to the public on foot (osmgeom.is_public_pedestrian) and segments crossing a construction site."""
    adj, edges = {}, []
    zone = campus.buffer(30)
    for wid, (refs, tags) in osm.ways.items():
        if tags.get("highway") not in kinds:
            continue
        if routable and not osmgeom.is_public_pedestrian(tags):
            continue
        pts = [(r, ll_m(*osm.nodes[r][:2])) for r in refs if r in osm.nodes]
        for (a, pa), (b, pb) in zip(pts, pts[1:], strict=False):
            seg = LineString([pa, pb])
            if not seg.intersects(zone) or (routable and seg.intersects(sites)):
                continue
            adj.setdefault(a, []).append((b, seg.length, wid))
            adj.setdefault(b, []).append((a, seg.length, wid))
            edges.append((a, b, seg.length, campus.contains(Point(pa)) != campus.contains(Point(pb))))
    return adj, edges


def components(adj, edges):
    parent = {n: n for n in adj}

    def root(n):
        while parent[n] != n:
            parent[n] = parent[parent[n]]
            n = parent[n]
        return n

    for a, b, _, _ in edges:
        parent[root(a)] = root(b)
    lengths = Counter()
    for a, _, w, _ in edges:
        lengths[root(a)] += w
    total = sum(lengths.values())
    return {
        "components": len(lengths),
        "total_m": round(total),
        "largest_share": r3(max(lengths.values()) / total) if total else None,
        "boundary_crossings": sum(1 for e in edges if e[3]),
    }


walk_adj, walk_edges = graph(WALK)
all_adj, all_edges = graph(WALK | SHARED)
network = {"walk_only": components(walk_adj, walk_edges), "walk_plus_service": components(all_adj, all_edges)}
network["pedestrian_network_download_needed"] = not (
    network["walk_plus_service"]["largest_share"] >= 0.8 and network["walk_plus_service"]["boundary_crossings"] >= 2
)

node_m = lambda n: ll_m(*osm.nodes[n][:2])
K = next(b for b in bld if b["tags"].get("ref") == "K")
k_ents = [n for n, p in ent_nodes.items() if p.distance(K["m"].boundary) <= 2.0]
route_adj = graph(WALK | SHARED, routable=True)[0]
step_free_adj = graph((WALK | SHARED) - {"steps"}, routable=True)[0]


def shortest(adj):
    sources = [n for n in k_ents if n in adj] or [min(adj, key=lambda n: Point(node_m(n)).distance(K["m"].boundary))]
    dist, prev = {n: 0.0 for n in sources}, {}
    heap = [(0.0, n) for n in sources]
    while heap:
        d, n = heapq.heappop(heap)
        if d > dist.get(n, np.inf):
            continue
        for nb, w, _ in adj.get(n, []):
            if d + w < dist.get(nb, np.inf):
                dist[nb], prev[nb] = d + w, n
                heapq.heappush(heap, (d + w, nb))
    return dist, prev


dist, prev = shortest(route_adj)
tpark = [M(shape(f["geometry"])) for f in json.load(open(f"{to_dir}/parking.geojson"))["features"] if f.get("geometry")]
tpu = unary_union(tpark)
lots = []
for i, g, t in osmgeom.areas(osm, lambda t: t.get("amenity") == "parking"):
    pm = M(g)
    if not pm.intersects(campus):
        continue
    near_t = tpu.intersection(pm.buffer(10))
    s = lstats(pm, 2.0)
    reach = [n for n in dist if pm.buffer(5).contains(Point(node_m(n)))]
    best = min(reach, key=lambda n: dist[n]) if reach else None
    lots.append(
        {
            "id": i,
            "parking": t.get("parking"),
            "area_m2": round(pm.area),
            "iou_toronto": r3(iou(pm, near_t)),
            "lidar": s,
            "verified": bool(iou(pm, near_t) and iou(pm, near_t) >= 0.5 and s and s["p50"] < 0.5 and t.get("parking") not in ("multi-storey", "underground")),
            "walk_to_K_m": r2(dist[best]) if best else None,
            "_node": best,
            "_m": pm,
        }
    )
cands = [l for l in lots if l["verified"] and l["walk_to_K_m"] is not None]
lot = min(cands, key=lambda l: l["walk_to_K_m"]) if cands else None
route_nodes = [lot["_node"]] if lot else []
while route_nodes and route_nodes[-1] in prev:
    route_nodes.append(prev[route_nodes[-1]])
route = LineString([node_m(n) for n in route_nodes]) if len(route_nodes) > 1 else None
sf_dist = shortest(step_free_adj)[0]
env = unary_union([g for g in (K["m"], lot and lot["_m"], route) if g is not None]).buffer(30).envelope
conf = json.load(open(conflicts_path))["conflicts"]
in_env = Counter(c["class"] for c in conf if env.contains(Point(ll_m(*c["lonlat"]))))
walk_len = sum(LineString([node_m(a), node_m(b)]).intersection(env).length for a, b, _, _ in walk_edges)
emk = mask(env)
xs = [x for x, _ in env.exterior.coords]
ys = [y for _, y in env.exterior.coords]
slice_ = {
    "anchor": "K (CITE), OSM way " + K["id"],
    "k_entrances": len(k_ents),
    "parking": {k: v for k, v in lot.items() if not k.startswith("_")} if lot else None,
    "route_m": r2(route.length) if route else None,
    "route_ways": sorted({w for a, b in zip(route_nodes, route_nodes[1:], strict=False) for nb, _, w in route_adj[a] if nb == b}),
    "routing": {
        "filters": ["osmgeom.is_public_pedestrian (foot, else access, not private or no)", "no segment crossing landuse=construction"],
        "route_construction_m": r2(route.intersection(sites).length) if route else None,
        "step_free_route_m": r2(sf_dist[lot["_node"]]) if lot and lot["_node"] in sf_dist else None,
    },
    "geometry_2952": {
        "envelope": [[r2(x), r2(y)] for x, y in env.exterior.coords],
        "route": [[r2(x), r2(y)] for x, y in route.coords] if route else [],
        "start_node": route_nodes[0] if route_nodes else None,
        "target_node": route_nodes[-1] if route_nodes else None,
    },
    "extent_m": [r2(max(xs) - min(xs)), r2(max(ys) - min(ys))],
    "area_m2": round(env.area),
    "campus_share": r3(env.intersection(campus).area / campus.area),
    "buildings": [{"label": label(b), "inside_frac": r2(b["m"].intersection(env).area / b["m"].area)} for b in bld if b["m"].intersects(env)],
    "walk_m": round(walk_len),
    "entrances": sum(1 for p in ent_nodes.values() if env.contains(p)),
    "construction_overlap_m2": round(env.intersection(sites).area),
    "dtm_range_m": [r2(dtm[emk].min()), r2(dtm[emk].max())],
    "conflicts": dict(in_env),
}

out = {
    "massing_2026": massing,
    "toronto_2021": toronto,
    "datum": datum,
    "alignment": alignment,
    "campus_map": campus_map,
    "network": network,
    "parking_lots": [{k: v for k, v in l.items() if not k.startswith("_")} for l in lots],
    "slice": slice_,
    "per_osm_building": per_building,
}
json.dump(out, open(f"{out_dir}/crossval.json", "w"), indent=1)

O = json.load(open(preview_path))["origin_3979"]
loc = lambda cs: [[round(x - O[0], 2), round(y - O[1], 2)] for x, y in cs]
rings = lambda gm: [{"ring": loc(p.exterior.coords), "holes": [loc(r.coords) for r in p.interiors]} for p in polys(MG(gm))]
gpt = lambda x, y: [round(v - o, 1) for v, o in zip(m_g(x, y), O, strict=False)]
roof_err = {id(r["own"]): r["roof_err"] for r in mass_rows}
extra = {
    "massing": [{**rg, "h": x["p"]["bldgheight"], "base": x["p"]["baseelev"], "id": x["p"]["buildingid"]} for x in mass for rg in rings(x["m"])],
    "massing_tiers": [{**rg, "err": r2(r["roof_err"])} for r in mass_rows for rg in rings(r["own"])],
    "osm_discrepancy": [
        {**rg, "label": pb["label"], "h": pb["lidar_p90"], "base": pb["lidar_base"], "massing_h": pb["massing_hmax"], "diff": pb["massing_minus_lidar_p90_m"]}
        for b, pb in zip(bld, per_building, strict=False)
        for rg in rings(b["m"])
    ],
    "labels": [
        {
            "text": pb["label"] if pb["label"] != b["id"] else "OSM " + b["id"],
            "xy": gpt(b["m"].representative_point().x, b["m"].representative_point().y),
            "z": (pb["lidar_base"] or 0) + (pb["lidar_p90"] or 0),
            "kind": "measured",
        }
        for b, pb in zip(bld, per_building, strict=False)
    ]
    + [{"text": n + " (map label)", "xy": gpt(*v["ground_xy_2952"]), "z": None, "kind": "georeferenced map label"} for n, v in map_labels.items()],
    "conflicts": [
        {
            "xy": gpt(*ll_m(*c["lonlat"])),
            "class": c["class"],
            "type": c["type"],
            "text": f"{c['class']} {c.get('overlap_m') or c.get('length_m') or c.get('dist_m') or ''}",
        }
        for c in conf
    ],
    "slice": {"rings": rings(env), "route": loc(MG(route).coords) if route else []},
    "estimated": [{**rg, "h": 15.0, "text": "HWC site: published 3 storeys / 15 m; footprint unknown, construction area shown"} for rg in rings(sites)],
    "summary": {
        "massing_pieces": len(mass),
        "alignment_osm_m": alignment["osm"]["best_shift_m"],
        "conflicts": len(conf),
        "slice_area_m2": slice_["area_m2"],
        "map_fit_rms_m": campus_map["fit_rms_m"],
    },
}
json.dump(extra, open(f"{out_dir}/preview_extra.json", "w"), separators=(",", ":"))
print(json.dumps({k: v for k, v in out.items() if k != "per_osm_building"}, indent=1, default=str))
for pb in per_building:
    print(json.dumps(pb))
