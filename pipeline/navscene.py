"""Build navmesh test scenes for the K/CITE slice and check computed paths against the slice acceptance rules.

build: python -I navscene.py build <campus.osm> <crossval.json> <conflicts.json> <hrdem_dir> <agent.json> <scene_dir>
check: python -I navscene.py check <scene_dir> <paths.json> <agent.json> <out.json>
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
from shapely.ops import unary_union

import frame
import osmgeom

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


def build(osm_path, crossval_path, conflicts_path, lid_dir, agent_path, out_dir):
    from pyproj import Transformer
    from rasterio.transform import Affine, rowcol

    agent = json.load(open(agent_path))
    cv = json.load(open(crossval_path))
    g = cv["slice"]["geometry_2952"]
    env = Polygon(g["envelope"])
    ox, oy = env.centroid.x, env.centroid.y
    osm = osmgeom.load(osm_path)
    ll_m = frame.lonlat_to_bake
    m_g = Transformer.from_crs(2952, 3979, always_xy=True).transform
    loc = lambda gm: shapely.transform(gm, lambda c: c - [ox, oy])
    M = lambda gm: loc(shapely.ops.transform(ll_m, gm))
    region = loc(env).buffer(10).envelope

    meta = json.load(open(f"{lid_dir}/TRCA-GTA_2023_meta.json"))
    dtm = np.load(f"{lid_dir}/TRCA-GTA_2023_dtm.npy").astype("float64")
    T = Affine(*meta["dtm"]["window_transform"])

    def ground(x, y):
        gx, gy = m_g(np.asarray(x) + ox, np.asarray(y) + oy)
        r, c = rowcol(T, gx, gy)
        return dtm[np.asarray(r), np.asarray(c)]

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
        scene = {
            "variant": name,
            "spec": v,
            "recast": cfg,
            "z_ref": z_ref,
            "origin_2952": [ox, oy],
            "terrain_bounds": [float(xs[0]), float(ys[0]), float(xs[-1]), float(ys[-1])],
            "start": [start.x, h_at(start), -start.y],
            "target": [target.x, h_at(target), -target.y],
            "check": {
                "construction": sites.wkt,
                "solids": unary_union(solids).wkt,
                "carved": unary_union(carved).wkt if carved else "GEOMETRYCOLLECTION EMPTY",
                "reference_route": loc(LineString(g["route"])).wkt,
            },
            "positions": [round(c, 3) for p in mesh.pos for c in p],
            "indices": mesh.idx,
        }
        json.dump(scene, open(f"{out_dir}/{name}.json", "w"), separators=(",", ":"))
        print(name, "triangles", len(mesh.idx) // 3, "recast", {k: cfg[k] for k in ("cs", "walkableRadius", "walkableClimb", "walkableHeight")})


def check_path(path_xz, target_xy, construction, solids, acceptance, success=True):
    """Score one computed path (plan-view x, y points). A path passes only if complete, on target, and clear of construction and solid buildings."""
    pts = [(x, y) for x, y in path_xz]
    line = LineString(pts) if len(pts) > 1 else None
    end_err = Point(pts[-1]).distance(Point(target_xy)) if pts else None
    con = line.intersection(construction).length if line is not None and not construction.is_empty else 0.0
    bld = line.intersection(solids.buffer(-0.05)).length if line is not None and not solids.is_empty else 0.0
    r = {
        "success": bool(success),
        "points": len(pts),
        "length_m": round(line.length, 2) if line is not None else 0.0,
        "endpoint_error_m": None if end_err is None else round(end_err, 2),
        "construction_m": round(con, 2),
        "building_m": round(bld, 2),
    }
    r["complete"] = bool(success and end_err is not None and end_err <= acceptance["endpoint_error_m"])
    r["pass"] = bool(r["complete"] and con <= acceptance["construction_m"] and bld <= acceptance["building_m"])
    return r


def check(scene_dir, paths_path, agent_path, out_path):
    acc = json.load(open(agent_path))["acceptance"]
    paths = json.load(open(paths_path))
    out = {}
    for name in VARIANTS:
        s = json.load(open(f"{scene_dir}/{name}.json"))
        p = paths[name]
        c = s["check"]
        r = check_path(
            [(x, -z) for x, _, z in p["path"]], (s["target"][0], -s["target"][2]), wkt.loads(c["construction"]), wkt.loads(c["solids"]), acc, p["success"]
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
        print(name, {k: r[k] for k in ("success", "complete", "pass", "length_m", "endpoint_error_m", "construction_m", "building_m", "ratio_to_reference")})
    json.dump(out, open(out_path, "w"), indent=1)
    return 0 if out["D_slice"]["pass"] else 1


if __name__ == "__main__":
    if sys.argv[1] == "build":
        build(*sys.argv[2:8])
    else:
        sys.exit(check(*sys.argv[2:6]))
