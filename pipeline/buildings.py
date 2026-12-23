"""Stage 4, buildings: OSM footprints in the slice, split into roof tiers from the lidar DSM, extruded as buildings.glb and checked by G1, G2, G3 and G8.

python -I buildings.py <campus.osm> <crossval.json> <agent.json> <hrdem_dir> <out_dir>

Footprints are OSM (EPSG:2952), clipped to the slice envelope. DSM pixels inside a footprint join one roof tier when neighbours differ by at most
TIER_STEP_M; a tier under MIN_TIER_PX pixels joins the nearest larger one. A tier's roof is its DSM median, a building's base is the DTM p10 under
its footprint (VALIDATION_REPORT §7), and its walls reach SKIRT_M below the lowest ground around it, so no gap opens under a wall on a slope.
Stage 6, passages: a tagged public footway through a footprint (navscene.carves) cuts a corridor (navscene.corridors, agent.json passage) out of
every tier, and a roof slab covers it from clearance_m above the highest ground under it.
Covered spaces (facades.json, `massing`): a building listed there has a strip of its footprint along one wall cut out below a canopy soffit, closed
by a roof slab like a passage, and free-standing columns left in it as solids (solids repeats the cut, so the seam check, navcheck and the
manifest agree).
The checks read buildings.glb back. The result is merged into <out_dir>/bake_report.json; a failed check exits 1.
"""

import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely
from rasterio.features import rasterize, shapes
from rasterio.transform import Affine
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

import conflicts
import frame
import glb
import navscene
import osmgeom
import terrain

TIER_STEP_M = 0.5
MIN_TIER_PX = 25
# Pixels within this of a wall can be ground: OSM footprints sit within G1 of the lidar roofs (crossval uses the same erosion).
ERODE_M = 1.0
SKIRT_M = 0.5
ROOF_NDSM_M, ROOF_ROUGH_M, SHIFT_PX = 2.5, 0.25, 5
# min_iou: a shift is only meaningful where the footprints actually meet the roofs; the slice measures 0.638.
G1 = {"shift_m": 1.5, "min_iou": 0.5}
G2 = {"roof_minus_dsm_p50_m": 1.0, "flat_spread_m": 1.5}
G3 = {"base_minus_dtm_p10_m": 0.5}
G8 = {"area_error_m2": 0.1, "min_hole_m2": 0.01}
MATERIAL = ("building", [0.72, 0.70, 0.66, 1.0])
HEIGHT_SOURCE = f"{terrain.SOURCE}: roof = DSM median per tier, base = DTM p10 under the footprint"


def load_lidar(hrdem_dir):
    dtm, T, nodata = terrain.load_dtm(hrdem_dir)
    meta = json.load(open(f"{hrdem_dir}/TRCA-GTA_2023_meta.json"))["dsm"]
    dsm = np.load(f"{hrdem_dir}/TRCA-GTA_2023_dsm.npy").astype("float64")
    if meta["crs"] != terrain.DTM_CRS or Affine(*meta["window_transform"]) != T or dsm.shape != dtm.shape:
        raise ValueError("the DSM must share the DTM's grid")
    if nodata is not None and ((dtm == nodata).any() or (dsm == nodata).any()):
        raise ValueError("the lidar window touches nodata")
    return dtm, dsm, T


def from_lonlat(g):
    return shapely.transform(g, lambda c: np.column_stack(frame.lonlat_to_bake(c[:, 0], c[:, 1])))


def polygons(g):
    """The polygon parts of g, unioned: drops the lines and points an overlay can leave."""
    return shapely.union_all([p for p in shapely.get_parts(g) if p.geom_type == "Polygon"])


def less(g, cut):
    """The polygon parts of g without cut. Edges the two share differ in the last bits, and a plain difference leaves slivers of no width standing along
    them: invisible walls in the collision mesh. Closing in by 0.1 mm and out again removes those and leaves every real corner where it was."""
    return polygons(polygons(g.difference(cut)).buffer(-1e-4, join_style="mitre").buffer(1e-4, join_style="mitre"))


def to_dtm(g):
    return shapely.transform(g, lambda c: np.column_stack(terrain.bake_to_dtm(c[:, 0], c[:, 1])))


def to_bake(g):
    return shapely.transform(g, lambda c: np.column_stack(terrain.dtm_to_bake(c[:, 0], c[:, 1])))


def raster(g, T, shape, all_touched=False):
    """Pixels of an EPSG:2952 geometry on the lidar grid: centre inside, or touched."""
    if g is None or g.is_empty:
        return np.zeros(shape, bool)
    return rasterize([to_dtm(g)], out_shape=shape, transform=T, all_touched=all_touched, dtype="uint8").astype(bool)


def core(g, T, shape):
    """Pixels at least ERODE_M inside g, or every pixel of g when it is too small for that."""
    m = raster(g.buffer(-ERODE_M), T, shape)
    return m if m.sum() >= MIN_TIER_PX else raster(g, T, shape, all_touched=True)


def window(g, T, shape, pad):
    """Row and column slices around an EPSG:2952 geometry, and their transform."""
    x0, y0, x1, y1 = to_dtm(g).bounds
    c0, c1 = max(int(np.floor((x0 - T.c) / T.a)) - pad, 0), min(int(np.ceil((x1 - T.c) / T.a)) + pad, shape[1])
    r0, r1 = max(int(np.floor((y1 - T.f) / T.e)) - pad, 0), min(int(np.ceil((y0 - T.f) / T.e)) + pad, shape[0])
    return (slice(r0, r1), slice(c0, c1)), T @ Affine.translation(c0, r0)


def tiers(poly, dsm, T):
    """Split a footprint (EPSG:2952) into roof tiers [(polygon, roof height)] that tile it exactly."""
    win, Tw = window(poly, T, dsm.shape, 3)
    z = dsm[win]
    inner = core(poly, Tw, z.shape)
    i = np.arange(z.size).reshape(z.shape)
    a, b = [], []
    for p, q in ((i[:, :-1], i[:, 1:]), (i[:-1], i[1:])):
        ok = inner.flat[p] & inner.flat[q] & (np.abs(z.flat[p] - z.flat[q]) <= TIER_STEP_M)
        a.append(p[ok])
        b.append(q[ok])
    a, b = np.concatenate(a), np.concatenate(b)
    comp = connected_components(coo_matrix((np.ones(len(a)), (a, b)), shape=(z.size, z.size)), directed=False)[1].reshape(z.shape)
    size = np.bincount(comp[inner], minlength=comp.max() + 1)
    big = inner & (size[comp] >= MIN_TIER_PX)
    if not big.any():
        big = inner & (comp == np.argmax(size))
    # Every pixel, small tiers included, takes the tier of the nearest pixel in a big one.
    near = ndimage.distance_transform_edt(~big, return_indices=True)[1]
    label = comp[near[0], near[1]].astype("int32")
    cover = ndimage.binary_dilation(raster(poly, Tw, z.shape, all_touched=True))
    parts = {}
    for geom, v in shapes(label, mask=cover, transform=Tw):
        parts.setdefault(int(v), []).append(shapely.geometry.shape(geom))
    out = []
    for v, gs in parts.items():
        piece = polygons(to_bake(shapely.union_all(gs)).intersection(poly))
        if not piece.is_empty:
            out.append((piece, float(np.median(z[inner & (label == v)]))))
    return out


def prism(poly, bottom, top, floor=False):
    """Outward walls, an upward roof and, with floor, a downward floor for an EPSG:2952 polygon between CGVD2013 heights bottom and top
    (numbers, or functions of east and north arrays): world positions and triangles."""
    e, n, h, tri = [], [], [], []
    at = lambda v, es, ns: v(es, ns) if callable(v) else np.full(len(es), float(v))

    def add(es, ns, hs, t):
        tri.append(np.asarray(t) + sum(len(x) for x in e))
        e.append(es)
        n.append(ns)
        h.append(hs)

    for p in shapely.get_parts(shapely.orient_polygons(poly)):
        for ring in [p.exterior, *p.interiors]:
            # Exterior counter-clockwise, holes clockwise: the inside is left of every edge, so (a0, b0, b1) faces out.
            c = np.asarray(ring.coords)[:-1]
            d = np.roll(c, -1, 0)
            k = np.arange(len(c))[:, None] * 4
            add(
                np.c_[c[:, 0], d[:, 0], d[:, 0], c[:, 0]].ravel(),
                np.c_[c[:, 1], d[:, 1], d[:, 1], c[:, 1]].ravel(),
                np.c_[at(bottom, c[:, 0], c[:, 1]), at(bottom, d[:, 0], d[:, 1]), at(top, d[:, 0], d[:, 1]), at(top, c[:, 0], c[:, 1])].ravel(),
                np.r_[k + [0, 1, 2], k + [0, 2, 3]],
            )
        t = shapely.get_coordinates(shapely.get_parts(shapely.constrained_delaunay_triangles(p))).reshape(-1, 4, 2)[:, :3]
        cw = (t[:, 1, 0] - t[:, 0, 0]) * (t[:, 2, 1] - t[:, 0, 1]) - (t[:, 1, 1] - t[:, 0, 1]) * (t[:, 2, 0] - t[:, 0, 0]) < 0
        t[cw] = t[cw][:, ::-1]
        te, tn = t[:, :, 0].ravel(), t[:, :, 1].ravel()
        add(te, tn, at(top, te, tn), np.arange(t.size // 2).reshape(-1, 3))
        if floor:
            add(te, tn, at(bottom, te, tn), np.arange(t.size // 2).reshape(-1, 3)[:, ::-1])
    x, y, z = frame.to_world(np.concatenate(e), np.concatenate(n), np.concatenate(h))
    return np.stack([x, y, z], 1).astype("<f4"), np.concatenate([t.reshape(-1, 3) for t in tri]).astype("<u4")


def passage_ways(osm, area):
    """[(way id, EPSG:2952 line, tags)] for footways that reach area and may be carved: tagged passages open to the public (navscene.carves)."""
    out = []
    for wid, (_, tags) in osm.ways.items():
        if tags.get("highway") in navscene.WALK and navscene.carves(wid, tags, "tagged", set()):
            line, _ = osmgeom.way_geom(osm, wid)
            if line is not None and line.geom_type == "LineString" and from_lonlat(line).intersects(area):
                out.append((wid, from_lonlat(line), tags))
    return out


def through(poly, ways):
    """The ways that run through a footprint; one that only touches it at a point is left out."""
    return [w for w in ways if w[1].intersection(poly).length > 0]


def corridor(poly, ways, passage):
    """The passage corridors through a footprint, or None when there are none or they have no area; passage is agent.json's passage block."""
    mine = [(line, tags) for _, line, tags in through(poly, ways)]
    cut = navscene.corridors(poly, mine, passage["default_width_m"]) if mine else None
    cut = polygons(cut) if cut is not None else None
    return cut if cut is not None and not cut.is_empty else None


def merge(parts):
    """One positions array and one index array from [(positions, triangles)]."""
    offsets = np.cumsum([0] + [len(p) for p, _ in parts])
    pos = np.concatenate([p for p, _ in parts]).astype("<f4")
    return pos, np.concatenate([t.astype("int64") + o for (_, t), o in zip(parts, offsets, strict=False)]).astype("<u4")


def massing(path=terrain.FACADES):
    """The per-building entries of facades.json, by OSM id (string): the walkway massing (wall, recess, canopy, columns), a raised bridge or a stack."""
    return json.load(open(path))["buildings"]


def wall_frame(poly, wall):
    """(origin, unit vector u along the wall, outward unit normal n, length) of the chord of a footprint wall, EPSG:2952; wall["vertices"] are
    exterior-ring indices from the start to the end of the wall. A chord that is not wall["length_m"] long, or a wall that bends more than straight_m from
    it, means the footprint changed: it raises."""
    ring = np.asarray(poly.exterior.coords)[:-1]
    pts = ring[wall["vertices"]]
    a, b = pts[0], pts[-1]
    length = float(np.hypot(*(b - a)))
    u = (b - a) / length
    n = np.array([u[1], -u[0]])
    if abs(length - wall["length_m"]) > wall["length_tolerance_m"] or np.abs((pts - a) @ n).max() > wall["straight_m"]:
        raise ValueError(
            f"the footprint wall {wall['vertices']} is {length:.2f} m long, not {wall['length_m']} m, or bends over {wall['straight_m']} m: footprint changed"
        )
    if poly.contains(shapely.Point(a + u * length / 2 + 0.1 * n)):
        n = -n
    return a, u, n, length


def wall_bend(poly, wall, frame):
    """[(s, out)] for each wall vertex: its distance along the chord and how far it sits outside it (OSM walls bend by up to straight_m)."""
    a, u, n, _ = frame
    pts = np.asarray(poly.exterior.coords)[:-1][wall["vertices"]] - a
    return np.c_[pts @ u, pts @ n]


def recess(poly, spec):
    """The covered walkway of a footprint from its facades.json entry: the strip `depth_m` deep along the wall (EPSG:2952, clipped to the footprint and
    reaching 1 m past both ends and the wall, as corridors do), deeper over the first metres when it has an entrance pocket, the column polygons left
    standing in it, and the wall frame."""
    a, u, n, length = wall_frame(poly, spec["wall"])
    m = spec["massing"]
    at = lambda s, d: a + u * s - n * d  # d metres inward from the wall line
    box = lambda s0, s1, d0, d1: shapely.Polygon([at(s0, d0), at(s1, d0), at(s1, d1), at(s0, d1)])
    strip = box(-1.0, length + 1.0, -1.0, m["recess"]["depth_m"])
    if "pocket" in m:
        strip = strip.union(box(-1.0, m["pocket"]["length_m"], -1.0, m["pocket"]["depth_m"]))
    cut = polygons(strip.intersection(poly))
    c = m["columns"]
    columns = [
        polygons(box(s - c["along_m"] / 2, s + c["along_m"] / 2, c["inset_m"] - c["across_m"] / 2, c["inset_m"] + c["across_m"] / 2).intersection(cut))
        for s in c["stations_m"]
    ]
    return {"cut": cut, "columns": [g for g in columns if g.area >= 0.05], "frame": (a, u, n, length), "spec": spec}


def raised(poly, spec):
    """A bridge or canopy one walks under, from its facades.json entry: the open plan (EPSG:2952: the footprint, or the part of it inside `plan`, less the
    posts; plan reaches past the footprint, which cuts it), the posts and the underside height."""
    r = spec["raised"]
    if "plan" in r:
        poly = polygons(poly.intersection(shapely.Polygon([frame.from_world(x, 0.0, z)[:2] for x, z in r["plan"]])))
    half = r["post_m"] / 2
    posts = [shapely.box(e - half, n - half, e + half, n + half) for e, n, _ in (frame.from_world(x, 0.0, z) for x, z in r["posts"])]
    if not all(poly.contains(g) for g in posts):
        raise ValueError("a post of the raised building stands outside its footprint: footprint changed")
    return {"cut": less(poly, shapely.union_all(posts)), "posts": posts, "ceiling": frame.ORIGIN_H + r["underside_y"]}


def stacks(osm, area, specs):
    """[(plan in EPSG:2952, CGVD2013 top)] of the free-standing chimneys, pylons and rooms facades.json gives the footprints in area:
    solid, outside every footprint."""
    out = []
    for i, _, _, _ in footprints(osm, area):
        for s in specs.get(str(i), {}).get("stacks", []):
            x, z = np.array(s["plan"] if "plan" in s else [s["at"]], "float64").T
            e, n, top = frame.from_world(x, s["top_y"], z)
            half = s.get("width_m", 0.0) / 2
            plan = shapely.Polygon(np.column_stack([e, n])) if "plan" in s else shapely.box(e[0] - half, n[0] - half, e[0] + half, n[0] + half)
            out.append((plan, float(np.max(top))))
    return out


def recesses(osm, area, specs):
    """[(building node, recess)] for the footprints in area that facades.json gives a covered walkway."""
    return [(f"bld:{i}", recess(poly, specs[str(i)])) for i, poly, _, _ in footprints(osm, area) if "massing" in specs.get(str(i), {})]


def bridges(osm, area, specs):
    """[(building node, raised)] for the footprints in area that facades.json raises off the ground."""
    return [(f"bld:{i}", raised(poly, specs[str(i)])) for i, poly, _, _ in footprints(osm, area) if "raised" in specs.get(str(i), {})]


def building(poly, dtm, dsm, T, ways=(), passage=None, spec=None):
    """Roof tiers, base, wall bottom, carved passage, covered walkway (spec: its facades.json entry) and mesh of one footprint."""
    base = float(np.percentile(dtm[core(poly, T, dtm.shape)], 10))
    bottom = float(dtm[ndimage.binary_dilation(raster(poly, T, dtm.shape, all_touched=True))].min()) - SKIRT_M
    ts = tiers(poly, dsm, T)
    cut = corridor(poly, ways, passage) if ways else None
    covers, carved, walkway, columns = [], None, None, []  # covers: (plan polygon, ceiling height); a roof slab closes each
    if cut is not None:
        under = float(dtm[raster(cut.intersection(poly), T, dtm.shape, all_touched=True)].max())
        ceiling = under + passage["clearance_m"]
        covers.append((cut, ceiling))
        ids = [wid for wid, _, _ in through(poly, ways)]
        carved = {"way_ids": ids, "floor_max_m": round(under, 3), "ceiling_m": round(ceiling, 3), "area_m2": round(cut.intersection(poly).area, 1)}
    if spec is not None and "massing" in spec:
        rec = recess(poly, spec)
        roof = min(top for p, top in ts if p.intersection(rec["cut"]).area > 1.0)
        ceiling = roof - spec["massing"]["canopy"]["thickness_m"]
        covers.append((rec["cut"] if cut is None else polygons(rec["cut"].difference(cut)), ceiling))
        columns = [(g, bottom, ceiling, False) for g in rec["columns"]]
        walkway = {
            "depth_m": spec["massing"]["recess"]["depth_m"],
            "roof_m": round(roof, 3),
            "ceiling_m": round(ceiling, 3),
            "area_m2": round(rec["cut"].area, 1),
            "columns": len(columns),
            "estimated": True,
        }
    if spec is not None and "raised" in spec:
        up = raised(poly, spec)
        covers.append((up["cut"], up["ceiling"]))
        columns += [(g, bottom, up["ceiling"], False) for g in up["posts"]]
    pieces = [(p, bottom, top, False) for p, top in ts]
    if covers:
        open_plan = covers[0][0] if len(covers) == 1 else shapely.union_all([c for c, _ in covers])
        pieces = [(less(p, open_plan), bottom, top, False) for p, top in ts]
        for c, ceiling in covers:
            pieces += [(polygons(p.intersection(c)), ceiling, max(top, ceiling + 0.5), True) for p, top in ts]
    pieces += columns
    pos, tri = merge([prism(g, lo, hi, floor) for g, lo, hi, floor in pieces if not g.is_empty])
    return {"base": base, "bottom": bottom, "tiers": ts, "passage": carved, "walkway": walkway, "pos": pos, "tri": tri}


def solids(osm, area, passage, specs=None):
    """What buildings.glb makes solid, in EPSG:2952: the footprints in area minus their carved passage corridors, covered walkways and raised bridges
    (facades.json), plus the columns and posts standing in those and the free-standing stacks; and, per carved passage, (way id, building node,
    centreline inside the footprint). navcheck scores paths against the same solids."""
    specs = massing() if specs is None else specs
    ways = passage_ways(osm, area)
    out, carved = [], []
    for i, poly, _, _ in footprints(osm, area):
        cut = corridor(poly, ways, passage)
        solid = poly if cut is None else less(poly, cut)
        if "massing" in specs.get(str(i), {}):
            rec = recess(poly, specs[str(i)])
            solid = shapely.union_all([less(solid, rec["cut"]), *rec["columns"]])
        if "raised" in specs.get(str(i), {}):
            solid = less(solid, raised(poly, specs[str(i)])["cut"])
        out.append(solid)
        carved += [(wid, f"bld:{i}", line.intersection(poly)) for wid, line, _ in through(poly, ways)] if cut is not None else []
    return shapely.union_all([*out, *(g for g, _ in stacks(osm, area, specs))]), carved


def unmapped(path=terrain.FACADES):
    """The buildings OSM lacks, by id: name, world (x, z) ring and basis."""
    return json.load(open(path))["unmapped"]


def outlines(osm):
    """(id, whole EPSG:2952 footprint, tags) of every OSM building, then of the buildings OSM lacks (facades.json, outlined from the lidar)."""
    for i, g, t in osmgeom.areas(osm, lambda t: "building" in t):
        yield i, from_lonlat(g), t
    for i, m in unmapped().items():
        yield i, shapely.Polygon([frame.from_world(x, 0.0, z)[:2] for x, z in m["ring"]]), {"building": "yes", "name": m["name"]}


def footprints(osm, area):
    """[(id, EPSG:2952 footprint clipped to area, tags, fraction inside area)] for the buildings that reach area."""
    out = []
    for i, g, t in outlines(osm):
        if not g.intersects(area):
            continue
        if t["building"] in conflicts.ROOF_BUILDINGS:
            raise ValueError(f"building {i} is a {t['building']}: walk-under roofs are not baked as solid prisms")
        clip = polygons(g.intersection(area))
        if clip.area < 1.0:  # under one lidar pixel: a sliver from the lon/lat round trip, nothing to bake
            continue
        out.append((i, clip, t, clip.area / g.area))
    return out


def roofs(pos, tri):
    """Upward faces whose three vertices share one height, unioned per height: {CGVD2013 height: EPSG:2952 polygon}."""
    v = pos[tri].astype("float64")
    up = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])[:, 1] > 0
    flat = (v[:, 0, 1] == v[:, 1, 1]) & (v[:, 1, 1] == v[:, 2, 1])
    v = v[up & flat]
    e, n, h = frame.from_world(v[:, :, 0], v[:, :, 1], v[:, :, 2])
    polys = shapely.polygons(np.stack([e, n], -1))
    return {float(y): shapely.union_all(polys[h[:, 0] == y]) for y in np.unique(h[:, 0])}


def holes(g):
    return sum(1 for p in shapely.get_parts(g) for r in p.interiors if shapely.Polygon(r).area >= G8["min_hole_m2"])


def g1(footprints, dtm, dsm, T, area, sites):
    """Best integer-pixel shift (within SHIFT_PX, ties to the smallest) of the footprints onto flat lidar roofs, in EPSG:2952 metres."""
    win, Tw = window(area, T, dtm.shape, SHIFT_PX + 1)
    z = dsm[win]
    keep = raster(area, Tw, z.shape) & ~raster(sites, Tw, z.shape)
    mean = ndimage.uniform_filter(z, 3)
    rough = np.sqrt(np.maximum(ndimage.uniform_filter(z * z, 3) - mean * mean, 0))
    lidar = (z - dtm[win] > ROOF_NDSM_M) & (rough < ROOF_ROUGH_M) & keep
    # The roughness filter drops each roof's edge pixels, so the footprints lose theirs too; otherwise every 1-pixel shift ties.
    fm = ndimage.binary_erosion(raster(footprints, Tw, z.shape)) & keep
    iou = {}
    for dr in range(-SHIFT_PX, SHIFT_PX + 1):
        for dc in range(-SHIFT_PX, SHIFT_PX + 1):
            s = np.roll(fm, (dr, dc), (0, 1))
            iou[dr, dc] = (s & lidar).sum() / max((s | lidar).sum(), 1)
    (dr, dc), best = max(iou.items(), key=lambda kv: (kv[1], -np.hypot(*kv[0])))
    cx, cy = to_dtm(area).centroid.coords[0]
    e0, n0 = terrain.dtm_to_bake(cx, cy)
    e1, n1 = terrain.dtm_to_bake(cx + dc * Tw.a, cy + dr * Tw.e)
    shift = float(np.hypot(e1 - e0, n1 - n0))
    return {
        "iou_at_zero": round(float(iou[0, 0]), 3),
        "best_iou": round(float(best), 3),
        "best_shift_east_m": round(float(e1 - e0), 2),
        "best_shift_north_m": round(float(n1 - n0), 2),
        "best_shift_m": round(shift, 2),
        "roof_px": int(lidar.sum()),
        "threshold": G1,
        "pass": bool(best >= G1["min_iou"] and shift <= G1["shift_m"]),
    }


def g2(baked, dsm, T):
    """Each baked roof tier against the DSM median under it (eroded ERODE_M); only flat tiers (DSM p90 - p10 within flat_spread_m) are held to it."""
    rows = []
    for name, tiers_ in baked.items():
        for top, poly in tiers_.items():
            m = raster(poly.buffer(-ERODE_M), T, dsm.shape)
            r = {"building": name, "top_m": round(top, 3), "area_m2": round(poly.area, 1), "px": int(m.sum())}
            if m.sum() >= 5:
                v = dsm[m]
                p10, p50, p90 = np.percentile(v, [10, 50, 90])
                r.update(
                    dsm_p50_m=round(float(p50), 3),
                    error_m=round(top - float(p50), 3),
                    spread_m=round(float(p90 - p10), 2),
                    flat=bool(p90 - p10 <= G2["flat_spread_m"]),
                )
            rows.append(r)
    flat = [r for r in rows if r.get("flat")]
    worst = max((abs(r["error_m"]) for r in flat), default=None)
    return {
        "tiers": len(rows),
        "flat_tiers": len(flat),
        "flat_area_m2": round(sum(r["area_m2"] for r in flat), 1),
        "sloped_tiers": sum(r.get("flat") is False for r in rows),
        "small_tiers": sum("flat" not in r for r in rows),
        "max_abs_error_m": worst,
        "threshold": G2,
        "pass": bool(flat) and worst <= G2["roof_minus_dsm_p50_m"],
        "rows": rows,
    }


def g3(nodes, outlines, dtm, T):
    """Each building's base (extras) against the DTM p10 under its baked footprint, and its walls reaching down to that base."""
    rows = []
    for name, pos, _, extras in nodes:
        p10 = float(np.percentile(dtm[core(outlines[name], T, dtm.shape)], 10))
        lowest = float(frame.from_world(0.0, float(pos[:, 1].min()), 0.0)[2])
        rows.append(
            {
                "building": name,
                "base_m": extras["base_m"],
                "dtm_p10_m": round(p10, 3),
                "error_m": round(extras["base_m"] - p10, 3),
                "wall_bottom_m": round(lowest, 3),
            }
        )
    ok = [abs(r["error_m"]) <= G3["base_minus_dtm_p10_m"] and r["wall_bottom_m"] <= r["base_m"] for r in rows]
    return {"max_abs_error_m": max(abs(r["error_m"]) for r in rows), "threshold": G3, "pass": bool(rows) and all(ok), "rows": rows}


def g8(inputs, outlines):
    """Inner rings and area kept from each input footprint to its baked roof outline, both free of self-intersections."""
    rows = []
    for name, g in inputs.items():
        out = outlines[name]
        rows.append(
            {
                "building": name,
                "holes_in": holes(g),
                "holes_out": holes(out),
                "valid": bool(g.is_valid and out.is_valid),
                "area_error_m2": round(g.symmetric_difference(out).area, 4),
            }
        )
    ok = [r["valid"] and r["holes_in"] == r["holes_out"] and r["area_error_m2"] <= G8["area_error_m2"] for r in rows]
    return {
        "holes_in": sum(r["holes_in"] for r in rows),
        "holes_out": sum(r["holes_out"] for r in rows),
        "threshold": G8,
        "pass": bool(rows) and all(ok),
        "rows": rows,
    }


def construction(osm):
    """The construction sites, EPSG:2952."""
    return shapely.union_all([from_lonlat(g) for _, g, _ in osmgeom.areas(osm, lambda t: t.get("landuse") == "construction")])


def main(osm_path, crossval_path, agent_path, hrdem_dir, out_dir):
    area = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    passage = json.load(open(agent_path))["passage"]
    osm = osmgeom.load(osm_path)
    dtm, dsm, T = load_lidar(hrdem_dir)
    ways = passage_ways(osm, area)
    specs = massing()
    meshes, inputs = [], {}
    inputs_sha = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path)
    for i, poly, tags, inside in footprints(osm, area):
        b = building(poly, dtm, dsm, T, ways, passage, specs.get(str(i)))
        name = f"bld:{i}"
        extras = {
            "osm_id": i,
            "inputs": inputs_sha,
            "label": tags.get("ref") or tags.get("name"),
            "height_m": round(max(t for _, t in b["tiers"]) - b["base"], 2),
            "base_m": round(b["base"], 3),
            "height_source": HEIGHT_SOURCE,
            "estimated": False,
            "tiers": [{"top_m": round(t, 3), "area_m2": round(p.area, 1)} for p, t in b["tiers"]],
            "inside_slice_frac": round(inside, 3),
            "passage": b["passage"],
            "walkway": b["walkway"],
        }
        meshes.append((name, b["pos"], b["tri"], extras, MATERIAL))
        inputs[name] = poly
    os.makedirs(out_dir, exist_ok=True)
    path = f"{out_dir}/buildings.glb"
    glb.write(path, meshes, "seneca-simulator pipeline/buildings.py")
    nodes = glb.read(path)
    baked = {name: roofs(pos, tri) for name, pos, tri, _ in nodes}
    outlines = {name: shapely.union_all(list(t.values())) for name, t in baked.items()}
    checks = {
        "G1": g1(shapely.union_all(list(outlines.values())), dtm, dsm, T, area, construction(osm).intersection(area)),
        "G2": g2(baked, dsm, T),
        "G3": g3(nodes, outlines, dtm, T),
        "G8": g8(inputs, outlines),
    }
    with open(path, "rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    report_path = f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    report["buildings"] = {
        "sources": ["osm", terrain.SOURCE],
        "buildings": [m[3] | {"node": m[0]} for m in meshes],
        "mesh": {"nodes": len(nodes), "triangles": sum(len(t) for _, _, t, _ in nodes)},
        "glb": {"file": "buildings.glb", "bytes": os.path.getsize(path), "sha256": sha},
        "checks": checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("buildings", report["buildings"]["mesh"], {k: {a: v for a, v in c.items() if a not in ("rows", "threshold")} for k, c in checks.items()})
    return 0 if all(c["pass"] for c in checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
