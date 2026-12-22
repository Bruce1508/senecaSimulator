"""Build navmesh test scenes for the K/CITE slice and check computed paths against the slice acceptance rules.

build: python -I navscene.py build <campus.osm> <crossval.json> <conflicts.json> <hrdem_dir> <agent.json> <scene_dir>
check: python -I navscene.py check <scene_dir> <paths.json> <agent.json> <out.json>
fixture: python -I navscene.py fixture <campus.osm> <crossval.json> <conflicts.json> <hrdem_dir> <out_dir>
Scenes are in a local frame: X = east, Y = up, Z = -north, metres in EPSG:2952 relative to the envelope centroid.
"""

import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely
from shapely import wkt
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import nearest_points, unary_union

import fetch
import frame
import osmgeom

HRDEM = "TRCA-GTA_2023"
CLEARANCE_TOL_M = 0.01  # N-02: the capsule may graze a solid by at most 1 cm (polygon round-off)
PASSAGE_TAGS = (("tunnel", "building_passage"), ("tunnel", "yes"), ("covered", "yes"), ("indoor", "yes"))
WALK = {"footway", "path", "pedestrian", "steps", "cycleway", "corridor", "living_street", "service", "track"}
VARIANTS = {
    "A_baseline": {"passages": "none", "fence": False, "agent": "reviewer"},
    "B_tagged_passage": {"passages": "tagged", "fence": False, "agent": "reviewer"},
    "C_fence_no_passage": {"passages": "none", "fence": True, "agent": "reviewer"},
    "D_slice": {"passages": "tagged", "fence": True, "agent": "player"},
    "E_slice_with_inferred": {"passages": "tagged+inferred", "fence": True, "agent": "player"},
}


def recast_config(agent):
    """Recast cell units derived from the player capsule; erosion rounds up so the navmesh is never narrower than the player needs."""
    p, n = agent["player"], agent["navmesh"]
    cfg = {k: v for k, v in n.items()}
    cfg.update(
        walkableRadius=math.ceil(p["radius_m"] / n["cs"] - 1e-9),
        walkableHeight=math.ceil(p["height_m"] / n["ch"] - 1e-9),
        walkableClimb=math.floor(p["step_height_m"] / n["ch"] + 1e-9),
        walkableSlopeAngle=p["max_slope_deg"],
    )
    return cfg


def is_passage(tags):
    return any(tags.get(k) == v for k, v in PASSAGE_TAGS)


def carves(wid, tags, mode, inferred):
    """Whether a way through a footprint becomes a passage corridor: public on foot, and tagged, or inferred when the variant allows it."""
    if mode == "none" or not osmgeom.is_public_pedestrian(tags):
        return False
    return is_passage(tags) or (mode == "tagged+inferred" and wid in inferred)


def corridors(building, ways, width_default):
    """Walkable corridor polygons through a footprint, one per passage way, extended 1 m past the walls."""
    out = []
    for line, tags in ways:
        inside = line.intersection(building.buffer(1.0))
        if inside.length <= 0:
            continue
        try:
            w = float(str(tags.get("width", "")).split()[0])
        except (ValueError, IndexError):
            w = width_default
        out.append(inside.buffer(w / 2, cap_style="flat"))
    return unary_union(out) if out else None


class Mesh:
    def __init__(self):
        self.pos, self.idx = [], []

    def v(self, x, y, z):
        self.pos.append((x, z, -y))
        return len(self.pos) - 1

    def prism(self, poly, z0, z1):
        for p in getattr(poly, "geoms", [poly]):
            if p.is_empty or p.geom_type != "Polygon":
                continue
            for ring in [p.exterior, *p.interiors]:
                cs = list(ring.coords)[:-1]
                ccw = ring.is_ccw == (ring is p.exterior)
                for (xa, ya), (xb, yb) in zip(cs, cs[1:] + cs[:1], strict=False):
                    a, b, c, d = self.v(xa, ya, z0), self.v(xb, yb, z0), self.v(xb, yb, z1), self.v(xa, ya, z1)
                    self.idx += [a, b, c, a, c, d] if ccw else [a, c, b, a, d, c]
            for t in shapely.constrained_delaunay_triangles(p).geoms:
                (x1, y1), (x2, y2), (x3, y3) = list(t.exterior.coords)[:3]
                ccw = (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1) > 0
                top = [self.v(x1, y1, z1), self.v(x2, y2, z1), self.v(x3, y3, z1)]
                bot = [self.v(x1, y1, z0), self.v(x2, y2, z0), self.v(x3, y3, z0)]
                self.idx += (top if ccw else top[::-1]) + (bot[::-1] if ccw else bot)

    def grid(self, xs, ys, z):
        base = len(self.pos)
        for j, y in enumerate(ys):
            for i, x in enumerate(xs):
                self.v(x, y, z[j, i])
        w = len(xs)
        for j in range(len(ys) - 1):
            for i in range(w - 1):
                a, b, c, d = base + j * w + i, base + j * w + i + 1, base + (j + 1) * w + i, base + (j + 1) * w + i + 1
                self.idx += [a, b, d, a, d, c]


def clear_point(p, solids, radius, max_move):
    """Move a spawn or goal point that lies within one player radius of a solid onto the nearest point that is a full radius outside.
    A point that would move further than max_move is a data error (a node deep inside a footprint), not something to hide."""
    if p.distance(solids) >= radius:
        return p
    q = nearest_points(solids.buffer(radius + CLEARANCE_TOL_M, quad_segs=64).boundary, p)[0]
    if q.distance(p) > max_move:
        raise ValueError(f"point {p} is {q.distance(p):.2f} m from clear ground, more than {max_move} m")
    return q


def input_hashes(osm_path, lid_dir, agent_path):
    """sha256 of the inputs a navcheck result depends on; every scene and navcheck.json records them (N-04)."""
    return {
        "osm": fetch.sha256([osm_path]),
        "hrdem_window": fetch.sha256([f"{lid_dir}/{HRDEM}_dtm.npy", f"{lid_dir}/{HRDEM}_meta.json"]),
        "agent": fetch.sha256([agent_path]),
    }


def slice_frame(cv):
    """The slice geometry, its local frame (EPSG:2952 minus the envelope centroid) and the scene region."""
    g = cv["slice"]["geometry_2952"]
    env = Polygon(g["envelope"])
    ox, oy = env.centroid.x, env.centroid.y
    loc = lambda gm: shapely.transform(gm, lambda c: c - [ox, oy])
    M = lambda gm: loc(shapely.ops.transform(frame.lonlat_to_bake, gm))
    return g, (ox, oy), loc, M, loc(env).buffer(10).envelope


def dtm_window(lid_dir, origin):
    """The HRDEM DTM window and a ground(x, y) lookup in the local frame; a sample outside the window raises instead of wrapping."""
    from pyproj import Transformer
    from rasterio.transform import Affine, rowcol

    meta = json.load(open(f"{lid_dir}/{HRDEM}_meta.json"))
    dtm = np.load(f"{lid_dir}/{HRDEM}_dtm.npy").astype("float64")
    T = Affine(*meta["dtm"]["window_transform"])
    m_g = Transformer.from_crs(2952, 3979, always_xy=True).transform

    def pixels(x, y):
        gx, gy = m_g(np.asarray(x) + origin[0], np.asarray(y) + origin[1])
        r, c = (np.asarray(a) for a in rowcol(T, gx, gy))
        if r.min() < 0 or c.min() < 0 or r.max() >= dtm.shape[0] or c.max() >= dtm.shape[1]:
            raise ValueError(f"ground sample outside the HRDEM window {dtm.shape} in {lid_dir}")
        return r, c

    def ground(x, y):
        return dtm[pixels(x, y)]

    return dtm, T, pixels, ground


def build(osm_path, crossval_path, conflicts_path, lid_dir, agent_path, out_dir):
    agent = json.load(open(agent_path))
    cv = json.load(open(crossval_path))
    g, (ox, oy), loc, M, region = slice_frame(cv)
    osm = osmgeom.load(osm_path)
    ground = dtm_window(lid_dir, (ox, oy))[3]
    inputs = input_hashes(osm_path, lid_dir, agent_path)

    x0, y0, x1, y1 = region.bounds
    xs, ys = np.arange(x0, x1 + 2, 2.0), np.arange(y0, y1 + 2, 2.0)
    gx, gy = np.meshgrid(xs, ys)
    z = ground(gx.ravel(), gy.ravel()).reshape(gx.shape)
    z_ref = math.floor(z.min())
    z -= z_ref

    heights = {b["id"]: b for b in cv["per_osm_building"]}
    blds = [(i, M(gm), t) for i, gm, t in osmgeom.areas(osm, lambda t: "building" in t)]
    blds = [b for b in blds if b[1].intersects(region) and b[0] in heights and heights[b[0]]["lidar_p90"]]
    sites = unary_union([M(gm) for _, gm, t in osmgeom.areas(osm, lambda t: t.get("landuse") == "construction") if M(gm).intersects(region)])
    ways = []
    for wid, (_refs, tags) in osm.ways.items():
        if tags.get("highway") in WALK:
            line, _ = osmgeom.way_geom(osm, wid)
            if line is not None and line.geom_type == "LineString":
                lm = M(line)
                if lm.intersects(region):
                    ways.append((wid, lm, tags))
    inferred = {c["path_id"] for c in json.load(open(conflicts_path))["conflicts"] if c["class"] == "untagged_pass_through_under_roof"}
    start = Point(M(Point(osm.nodes[g["start_node"]][:2])))
    target = Point(M(Point(osm.nodes[g["target_node"]][:2])))
    os.makedirs(out_dir, exist_ok=True)
    pw = agent["passage"]
    for name, v in VARIANTS.items():
        mesh = Mesh()
        mesh.grid(xs - 0, ys, z)
        solids, carved = [], []
        for bid, poly, _ in blds:
            h = heights[bid]
            base, top = h["lidar_base"] - z_ref - 2.0, h["lidar_base"] - z_ref + h["lidar_p90"]
            chosen = [(l, t) for wid, l, t in ways if l.intersects(poly) and carves(wid, t, v["passages"], inferred)]
            cor = corridors(poly, chosen, pw["default_width_m"]) if chosen else None
            solid = poly.difference(cor) if cor is not None else poly
            mesh.prism(solid, base, top)
            if cor is not None:
                slab = cor.intersection(poly)
                sx0, sy0, sx1, sy1 = slab.bounds
                sgx, sgy = np.meshgrid(np.arange(sx0, sx1 + 1, 1.0), np.arange(sy0, sy1 + 1, 1.0))
                under = float(ground(sgx.ravel(), sgy.ravel()).max()) - z_ref
                mesh.prism(slab, under + pw["clearance_m"], max(top, under + pw["clearance_m"] + 0.5))
                carved.append(slab)
            solids.append(solid)
        if v["fence"] and not sites.is_empty:
            zs = ground(*np.array(sites.exterior.coords if sites.geom_type == "Polygon" else [c for p in sites.geoms for c in p.exterior.coords]).T)
            mesh.prism(sites, zs.min() - z_ref - 1.0, zs.max() - z_ref + agent["fence_height_m"])
        cfg = recast_config(agent) if v["agent"] == "player" else agent["reviewer_navmesh"]
        h_at = lambda p: float(ground(p.x, p.y)) - z_ref
        solid_all = unary_union(solids)
        spawn, goal = (clear_point(pt, solid_all, agent["player"]["radius_m"], agent["acceptance"]["endpoint_error_m"]) for pt in (start, target))
        scene = {
            "variant": name,
            "inputs": inputs,
            "spec": v,
            "recast": cfg,
            "z_ref": z_ref,
            "origin_2952": [ox, oy],
            "terrain_bounds": [float(xs[0]), float(ys[0]), float(xs[-1]), float(ys[-1])],
            "start": [spawn.x, h_at(spawn), -spawn.y],
            "target": [goal.x, h_at(goal), -goal.y],
            "check": {
                "construction": sites.wkt,
                "solids": solid_all.wkt,
                "carved": unary_union(carved).wkt if carved else "GEOMETRYCOLLECTION EMPTY",
                "reference_route": loc(LineString(g["route"])).wkt,
            },
            "positions": [round(c, 3) for p in mesh.pos for c in p],
            "indices": mesh.idx,
        }
        json.dump(scene, open(f"{out_dir}/{name}.json", "w"), separators=(",", ":"))
        print(name, "triangles", len(mesh.idx) // 3, "recast", {k: cfg[k] for k in ("cs", "walkableRadius", "walkableClimb", "walkableHeight")})


def check_path(path_xz, start_xy, target_xy, construction, solids, agent, success=True):
    """Score one computed path (plan-view x, y points). It passes only if it starts at spawn, ends on target, has 2+ distinct points,
    and keeps the player capsule (radius from agent.json, CLEARANCE_TOL_M at most) out of construction and solid buildings."""
    acc, clear = agent["acceptance"], agent["player"]["radius_m"] - CLEARANCE_TOL_M
    pts = [(float(x), float(y)) for x, y in path_xz]
    distinct = len(set(pts))
    line = LineString(pts) if distinct > 1 else None
    start_err = Point(pts[0]).distance(Point(start_xy)) if pts else None
    end_err = Point(pts[-1]).distance(Point(target_xy)) if pts else None
    inside = lambda area: line.intersection(area.buffer(clear, quad_segs=64)).length if line is not None and not area.is_empty else 0.0
    con, bld = inside(construction), inside(solids)
    r = {
        "success": bool(success),
        "points": len(pts),
        "distinct_points": distinct,
        "length_m": round(line.length, 2) if line is not None else 0.0,
        "start_error_m": None if start_err is None else round(start_err, 2),
        "endpoint_error_m": None if end_err is None else round(end_err, 2),
        "construction_m": round(con, 2),
        "building_m": round(bld, 2),
        "construction_clearance_m": round(line.distance(construction), 3) if line is not None and not construction.is_empty else None,
        "building_clearance_m": round(line.distance(solids), 3) if line is not None and not solids.is_empty else None,
    }
    r["complete"] = bool(success and line is not None and start_err <= acc["start_error_m"] and end_err <= acc["endpoint_error_m"])
    r["pass"] = bool(r["complete"] and con <= acc["construction_m"] and bld <= acc["building_m"])
    return r


def check(scene_dir, paths_path, agent_path, out_path):
    agent = json.load(open(agent_path))
    paths = json.load(open(paths_path))
    agent_sha, inputs, collision = fetch.sha256([agent_path]), None, {}
    out = {}
    for name in VARIANTS:
        scene_path = f"{scene_dir}/{name}.json"
        collision[name] = fetch.sha256([scene_path])
        s = json.load(open(scene_path))
        p = paths[name]
        if p.get("scene_sha256") != collision[name]:
            raise ValueError(f"stale {paths_path}: {name} was not computed on {scene_path}; re-run navmesh_check.mjs")
        if s.get("inputs", {}).get("agent") != agent_sha or s["inputs"] != (inputs or s["inputs"]):
            raise ValueError(f"stale {scene_path}: built from other inputs than {agent_path} and the other scenes; re-run navscene.py build")
        inputs = s["inputs"]
        c = s["check"]
        r = check_path(
            [(x, -z) for x, _, z in p["path"]],
            (s["start"][0], -s["start"][2]),
            (s["target"][0], -s["target"][2]),
            wkt.loads(c["construction"]),
            wkt.loads(c["solids"]),
            agent,
            p["success"],
        )
        ref = wkt.loads(c["reference_route"])
        r.update(
            reference_route_m=round(ref.length, 2),
            ratio_to_reference=round(r["length_m"] / ref.length, 3) if r["length_m"] else None,
            carved_m2=round(wkt.loads(c["carved"]).area, 1),
            navmesh_ms=round(p["navmesh_ms"]),
            polygons=p.get("polygons"),
            recast=s["recast"],
            spec=s["spec"],
            path_error=p.get("error"),
        )
        out[name] = r
        keys = ("success", "complete", "pass", "length_m", "start_error_m", "endpoint_error_m", "construction_m", "building_m", "building_clearance_m")
        print(name, {k: r[k] for k in keys})
    json.dump({"inputs": {**inputs, "collision": collision}, **out}, open(out_path, "w"), indent=1)
    return 0 if out["D_slice"]["pass"] else 1


FIXTURE_TAGS = {"building", "landuse", "highway", "type", "width", "foot", "access", *(k for k, _ in PASSAGE_TAGS)}


def fixture(osm_path, crossval_path, conflicts_path, lid_dir, out_dir):
    """Clip what `build` reads to the slice region: a small fixture from which CI reproduces the slice navcheck without GIS downloads (N-04)."""
    import xml.etree.ElementTree as ET

    from rasterio.transform import Affine

    cv = json.load(open(crossval_path))
    g, origin, _, M, region = slice_frame(cv)
    osm = osmgeom.load(osm_path)
    near = lambda gm: gm is not None and not gm.is_empty and M(gm).intersects(region)
    used = lambda t: "building" in t or t.get("landuse") == "construction" or t.get("highway") in WALK
    ways = {wid for wid, (_, t) in osm.ways.items() if used(t) and near(osmgeom.way_geom(osm, wid)[0])}
    rels = {rid for rid, (_, t) in osm.rels.items() if used(t) and near(osmgeom.relation_geom(osm, rid)[0])}
    ways |= {ref for rid in rels for kind, ref, _ in osm.rels[rid][0] if kind == "way" and ref in osm.ways}
    nodes = {r for wid in ways for r in osm.ways[wid][0] if r in osm.nodes} | {g["start_node"], g["target_node"]}
    buildings = {i: M(gm) for i, gm, _ in osmgeom.areas(osm, lambda t: "building" in t) if near(gm)}
    sites = [M(gm) for _, gm, _ in osmgeom.areas(osm, lambda t: t.get("landuse") == "construction") if near(gm)]
    inferred = {k["path_id"] for k in json.load(open(conflicts_path))["conflicts"] if k["class"] == "untagged_pass_through_under_roof"}
    carving = [M(osmgeom.way_geom(osm, w)[0]) for w in ways if carves(w, osm.ways[w][1], "tagged+inferred", inferred)]
    slabs = [line.intersection(b.buffer(1.0)).buffer(10).intersection(b) for b in buildings.values() for line in carving if line.intersects(b)]

    os.makedirs(f"{out_dir}/hrdem", exist_ok=True)
    root = ET.Element("osm", version="0.6", generator="navscene.py fixture")
    for nid in sorted(nodes, key=int):
        lon, lat, _ = osm.nodes[nid]
        ET.SubElement(root, "node", id=nid, lat=repr(lat), lon=repr(lon))
    for kind, ids, table in (("way", ways, osm.ways), ("relation", rels, osm.rels)):
        for i in sorted(ids, key=int):
            members, tags = table[i]
            el = ET.SubElement(root, kind, id=i)
            for m in members:
                if kind == "way":
                    ET.SubElement(el, "nd", ref=m)
                elif m[0] == "way" and m[1] in ways:
                    ET.SubElement(el, "member", type="way", ref=m[1], role=m[2])
            for k, v in sorted(tags.items()):
                if k in FIXTURE_TAGS:
                    ET.SubElement(el, "tag", k=k, v=v)
    ET.ElementTree(root).write(f"{out_dir}/campus_slice.osm", encoding="utf-8", xml_declaration=True)

    dtm, T, pixels, _ = dtm_window(lid_dir, origin)
    grow = lambda gm, d: shapely.box(*gm.bounds).buffer(d, join_style="mitre")
    # build samples ground on 2 m and 1 m grids over the region and the slab bounds, and at the fence vertices
    outline = shapely.get_coordinates([grow(region, 2), *sites, *(grow(sl, 1) for sl in slabs)])
    r, c = pixels(outline[:, 0], outline[:, 1])
    r0, c0 = max(r.min() - 4, 0), max(c.min() - 4, 0)
    r1, c1 = min(r.max() + 5, dtm.shape[0]), min(c.max() + 5, dtm.shape[1])
    np.save(f"{out_dir}/hrdem/{HRDEM}_dtm.npy", dtm[r0:r1, c0:c1].astype("float32"))
    window = list(T * Affine.translation(int(c0), int(r0)))[:6]
    json.dump({"dtm": {"window_transform": window, "crs": "EPSG:3979"}}, open(f"{out_dir}/hrdem/{HRDEM}_meta.json", "w"), indent=1)

    heights = [{k: b[k] for k in ("id", "lidar_base", "lidar_p90")} for b in cv["per_osm_building"] if b["id"] in buildings]
    json.dump({"slice": {"geometry_2952": g}, "per_osm_building": heights}, open(f"{out_dir}/crossval.json", "w"), indent=1)
    conflicts = [{"path_id": k["path_id"], "class": k["class"]} for k in json.load(open(conflicts_path))["conflicts"] if k.get("path_id") in ways]
    json.dump({"conflicts": conflicts}, open(f"{out_dir}/conflicts.json", "w"), indent=1)

    files = ["campus_slice.osm", f"hrdem/{HRDEM}_dtm.npy", f"hrdem/{HRDEM}_meta.json", "crossval.json", "conflicts.json"]
    manifest = {
        "made_by": "make -C pipeline navfixture (navscene.py fixture), clipped to the K/CITE slice region",
        "sources": {
            "osm": {"sha256": fetch.sha256([osm_path]), "licence": "ODbL 1.0, (c) OpenStreetMap contributors; this extract is also ODbL 1.0"},
            "hrdem_window": {
                "sha256": fetch.sha256([f"{lid_dir}/{HRDEM}_dtm.npy", f"{lid_dir}/{HRDEM}_meta.json"]),
                "licence": "Contains information licensed under the Open Government Licence - Canada (NRCan HRDEM, CGVD2013)",
            },
            "crossval": {"sha256": fetch.sha256([crossval_path]), "licence": "derived from the OSM and HRDEM sources above"},
            "conflicts": {"sha256": fetch.sha256([conflicts_path]), "licence": "derived from the OSM and HRDEM sources above"},
        },
        "files": {f: fetch.sha256([f"{out_dir}/{f}"]) for f in files},
    }
    json.dump(manifest, open(f"{out_dir}/fixture.json", "w"), indent=1)
    print("fixture", {f: os.path.getsize(f"{out_dir}/{f}") for f in files})


if __name__ == "__main__":
    if sys.argv[1] == "build":
        build(*sys.argv[2:8])
    elif sys.argv[1] == "fixture":
        fixture(*sys.argv[2:7])
    else:
        sys.exit(check(*sys.argv[2:6]))
