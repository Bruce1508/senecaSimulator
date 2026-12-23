"""The surroundings beyond the slice: render-only ground, buildings, bridges, noise walls and trees out to AREA, never walkable.

python -I context.py <campus.osm> <crossval.json> <agent.json> <hrdem_dir> <ortho.png> <out_dir>

Writes context.glb and context_trees.bin (little-endian float32 x, y, z, height, crown radius, kind; kind indexes KINDS) and merges a "context" section
into <out_dir>/bake_report.json; a failed check exits 1. The ortho is the City's 0.4 m mosaic of PHOTO (OGL-Toronto). Where the HRDEM window does not
reach AREA (the CI fixture), the report says {"skipped": reason}, nothing is written and the exit is 0.
The ground is a TIN of the DTM that starts on the very vertices of terrain.py's slice mesh, so the two meet without a gap or a step. Heights of
buildings and decks are lidar; roof colours are the photo's; wall colours, window grids, balconies, wall heights and tree kinds are estimates.
"""

import glob
import hashlib
import json
import os
import sys
import warnings

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import rasterio
import shapely
import shapely.ops
from rasterio.features import rasterize
from rasterio.io import MemoryFile
from rasterio.transform import Affine
from scipy import ndimage
from scipy.spatial import Delaunay, cKDTree

import buildings
import frame
import glb
import ground as paving
import instances
import osmgeom
import terrain
import trees

# World plan (x0, z0, x1, z1): what is modelled, and the photo's extent, which has to be the same.
AREA = (-700.0, -650.0, 700.0, 650.0)
PHOTO = {"origin": (-700.0, -650.0), "m": 0.4, "size": (3500, 3250)}
GENERATOR = "seneca-simulator pipeline/context.py"
KINDS = trees.KINDS
LIMITS = {"bytes": 2_200_000, "nodes": 6, "triangles": 180_000, "trees": 1800}
FAR_PX, FAR_BYTES = 1792, 330_000
NEAR_PX, NEAR_BYTES, NEAR_M, KINDS_PX = 1024, 140_000, 80.0, 640
GRID_M = np.array([0.04, 0.005, 0.04])
# The ring over the terrain mesh's two metres past the envelope, which nothing else paints; the context ground's outline is lifted to meet it.
RING_LIFT_M = 0.015
# (metres from the slice, initial point spacing, height tolerance) of the ground TIN.
BANDS = ((40.0, 6.0, 0.15), (160.0, 12.0, 0.35), (np.inf, 28.0, 0.9))
HOUSES = {"detached", "semidetached_house", "terrace", "house", "bungalow"}
PLAIN_WALLED = {"retail", "garage", "garages", "shed", "fire_station", "church", "industrial", "commercial"}
BRICK = ("#9a5a45", "#a8694c", "#b98f6c", "#c8b291", "#8a6354", "#d8d2c4", "#7d5446", "#b4a494")
TOWER = ("#d9d3c6", "#cfc4b2", "#c2b6a4", "#e2ded5", "#b9a48f")
BRIDGE_M = {"secondary": 11.0, "tertiary": 9.0, "motorway_link": 7.0, "footway": 2.6}
NOISE_WALL_M = 4.0
# Carriageway widths where OSM has only the centre line, estimated on the photo.
ROAD_M = {"primary": 15.0, "secondary": 15.0, "tertiary": 11.0, "motorway_link": 7.0, "residential": 9.0, "unclassified": 9.0, "service": 6.5}
LANE_M, DASH_M, GAP_M, LINE_M, LINE_LIFT_M = 3.5, 3.0, 6.0, 0.13, 0.03
# Grey and at least this light in the photo is paving.
PALE, GREY = 0.5, 0.2
# A mapped walk is this wide; the pale strip within VERGE_M of a mapped sidewalk is dry grass or the walk itself, moved by the photo's lean.
WALK_M, VERGE_M = 2.0, 9.0
# Within this distance of the slice the kerbs and mapped walks are geometry: the photo's 0.4 m edges are ragged at a walker's height.
EDGED_M, KERB_W_M, KERB_H_M, WALK_LIFT_M = 48.0, 0.22, 0.12, 0.05
KERB, WALK = "#b9b7b0", "#c2bfb6"
SHEET_M, SHEET_H_M = 4.88, 2.5
# The colour of the slice's lawn under the photo's own factor, for the grass of the pitches (sRGB).
TURF = (0.31, 0.40, 0.19)
# A crown among others shows the lidar only its top: thinned out, the tree is drawn at least this wide for its height.
STAND_RATIO = 0.33
BESIDE_M = 110.0
# Between the trunks of a closed stand, where the lidar shows a canopy and hardly any peaks.
STAND_M = 5.0
APRON_M = 550.0
STRIP_M = 5.0
PIER_CLEAR_M = 7.0
CROWN_OVER_M = 1.0
AUTUMN = np.array([[0.40, 0.42, 0.17], [0.66, 0.52, 0.16], [0.68, 0.36, 0.11], [0.52, 0.19, 0.10]])


def linear(colour):
    """sRGB "#rrggbb" or 0-1 triple to linear RGBA, as glTF wants vertex colours."""
    c = np.array([int(colour[i : i + 2], 16) / 255 for i in (1, 3, 5)]) if isinstance(colour, str) else np.asarray(colour, "float64")
    return np.r_[np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4), 1.0]


def pick(seq, key):
    return seq[int.from_bytes(hashlib.sha256(str(key).encode()).digest()[:4], "little") % len(seq)]


class Mesh:
    def __init__(self):
        self.pos, self.tri, self.colour, self.uv, self.count = [], [], [], [], 0

    def add(self, pos, tri, colour=None, uv=None):
        pos = np.asarray(pos, "float64").reshape(-1, 3)
        self.pos.append(pos)
        self.tri.append(np.asarray(tri, "int64").reshape(-1, 3) + self.count)
        if colour is not None:
            self.colour.append(np.broadcast_to(colour, (len(pos), 4)))
        if uv is not None:
            self.uv.append(np.asarray(uv, "float64").reshape(-1, 2))
        self.count += len(pos)

    def quad(self, corners, colour, uv=None):
        """Corners counter-clockwise seen from the face's front."""
        self.add(corners, [[0, 1, 2], [0, 2, 3]], colour, uv)

    def node(self, name, material):
        attrs = {}
        if self.colour:
            attrs["colour"] = np.concatenate(self.colour)
        if self.uv:
            attrs["uv"] = np.concatenate(self.uv)
        extras = {"shadow": False, "estimated": True, "sources": [terrain.SOURCE, "osm", "toronto_orthophoto_campus"]}
        return (name, np.concatenate(self.pos), np.concatenate(self.tri), extras, material, attrs)


class Heights:
    """Bilinear lidar height, as world y, at world (x, z) points."""

    def __init__(self, grid, T):
        self.grid, self.T = grid, T

    def __call__(self, x, z):
        e, n, _ = frame.from_world(np.atleast_1d(np.asarray(x, "float64")), 0.0, np.atleast_1d(np.asarray(z, "float64")))
        gx, gy = terrain.bake_to_dtm(e, n)
        at = [(np.asarray(gy) - self.T.f) / self.T.e - 0.5, (np.asarray(gx) - self.T.c) / self.T.a - 0.5]
        y = ndimage.map_coordinates(self.grid, at, order=1, mode="nearest") - frame.ORIGIN_H
        return y if np.ndim(x) else y[0]


def covers(shape, T):
    """True if a lidar window of this shape holds AREA."""
    x0, z0, x1, z1 = AREA
    e, n, _ = frame.from_world(np.array([x0, x1, x1, x0]), 0.0, np.array([z0, z0, z1, z1]))
    gx, gy = terrain.bake_to_dtm(e, n)
    c, r = (np.asarray(gx) - T.c) / T.a, (np.asarray(gy) - T.f) / T.e
    return bool(c.min() >= 1 and r.min() >= 1 and c.max() <= shape[1] - 1 and r.max() <= shape[0] - 1)


def to_plan(g):
    return shapely.transform(g, lambda c: np.stack(frame.to_world(c[:, 0], c[:, 1], np.zeros(len(c))), 1)[:, [0, 2]])


def boundary(pos, tri):
    """The outline of a mesh: (edges (n, 2) of vertex indices in the winding of their triangle, the polygon they enclose in world (x, z))."""
    e = np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]]).astype("int64")
    key = np.sort(e, 1)
    _, index, count = np.unique(key[:, 0] * len(pos) + key[:, 1], return_index=True, return_counts=True)
    e = e[index[count == 1]]
    faces = shapely.get_parts(shapely.polygonize(shapely.linestrings(pos[e][:, :, [0, 2]].astype("float64"))))
    return e, max(faces, key=shapely.area)


# ---------------------------------------------------------------- ground


def tin(height, samples, sample_y, inner):
    """A TIN over AREA outside `inner`, a world polygon of the slice mesh's outline: world positions and upward triangles, the outline's vertices first.
    Points are added at the worst DTM sample of every triangle that is off by more than its band's tolerance."""
    x0, z0, x1, z1 = AREA
    shapely.prepare(inner)
    # Delaunay keeps no constraint: the outline is joined by a strip of its own to a smooth ring, which Delaunay does keep.
    ring = inner.buffer(STRIP_M).exterior.segmentize(3.0)
    outer = shapely.Polygon(ring)
    rim = shapely.get_coordinates(ring)[:-1]
    keepout = outer.buffer(2.5)
    shapely.prepare(keepout)
    pts = []
    near = 0.0
    for reach, step, _ in BANDS:
        X, Z = np.meshgrid(np.arange(x0, x1 + 1, step), np.arange(z0, z1 + 1, step))
        p = np.c_[X.ravel(), Z.ravel()]
        d = shapely.distance(inner, shapely.points(p))
        pts.append(p[(d >= near) & (d < reach) & ~shapely.contains_xy(keepout, *p.T)])
        near = reach
    step = 20.0
    xs, zs = np.arange(x0, x1 + 1, step), np.arange(z0, z1 + 1, step)
    frame_pts = np.concatenate([np.c_[xs, 0 * xs + z0], np.c_[xs, 0 * xs + z1], np.c_[0 * zs + x0, zs], np.c_[0 * zs + x1, zs]])
    pts = np.unique(np.concatenate([frame_pts, *pts]), axis=0)
    free = ~shapely.contains_xy(keepout, *samples.T)
    samples, sample_y = samples[free], sample_y[free]
    d = shapely.distance(inner, shapely.points(samples))
    tol = np.select([d < b[0] for b in BANDS], [b[2] for b in BANDS])
    for _ in range(9):
        p = np.concatenate([rim, pts])
        y = height(p[:, 0], p[:, 1])
        mesh = Delaunay(p)
        t = mesh.find_simplex(samples)
        m = mesh.transform[t]
        bary = np.einsum("nij,nj->ni", m[:, :2], samples - m[:, 2])
        bary = np.c_[bary, 1 - bary.sum(1)]
        err = np.abs((bary * y[mesh.simplices[t]]).sum(1) - sample_y) / tol
        bad = np.flatnonzero(err > 1)
        if not len(bad):
            break
        bad = bad[np.lexsort((-err[bad], t[bad]))]
        add = samples[bad[np.unique(t[bad], return_index=True)[1]]]
        pts = np.unique(np.concatenate([pts, add]), axis=0)
    p = np.concatenate([rim, pts])
    tri = Delaunay(p).simplices
    mid = p[tri].mean(1)
    tri = tri[~shapely.contains_xy(outer, *mid.T)]
    hole = shapely.get_coordinates(inner.exterior)[:-1]
    strip = shapely.constrained_delaunay_triangles(shapely.Polygon(ring, [inner.exterior]))
    corners = shapely.get_coordinates(shapely.get_parts(strip)).reshape(-1, 4, 2)[:, :3].reshape(-1, 2)
    d, at = cKDTree(np.concatenate([p, hole])).query(corners)
    if d.max() > 1e-6:
        raise ValueError("the join strip has a vertex that is not on the outline or the ring")
    p, tri = np.concatenate([p, hole]), np.concatenate([tri, at.reshape(-1, 3)])
    a, b, c = p[tri[:, 0]], p[tri[:, 1]], p[tri[:, 2]]
    area2 = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    tri = tri[np.abs(area2) > 1e-3]
    # Plan (x, z) is left-handed seen from above, so a positive area there faces down.
    flip = area2[np.abs(area2) > 1e-3] > 0
    tri[flip] = tri[flip][:, ::-1]
    order = np.r_[np.arange(len(p) - len(hole), len(p)), np.arange(len(p) - len(hole))]
    p, tri = p[order], np.argsort(order)[tri]
    return np.c_[p[:, 0], height(p[:, 0], p[:, 1]), p[:, 1]], tri


def normals(pos, tri):
    n = np.cross(pos[tri[:, 1]] - pos[tri[:, 0]], pos[tri[:, 2]] - pos[tri[:, 0]])
    out = np.zeros_like(pos)
    for k in range(3):
        np.add.at(out, tri[:, k], n)
    out[:, 1] += 1e-9
    return out / np.linalg.norm(out, axis=1)[:, None]


def textured(pos, tri, rect):
    """A node's attrs for the photo texture covering rect (x0, z0, x1, z1): glb.py stores uv / tile, tile being 256."""
    used, tri = np.unique(tri, return_inverse=True)
    pos = pos[used]
    uv = (pos[:, [0, 2]] - rect[:2]) / (np.array(rect[2:]) - rect[:2]) * 256.0
    return pos, tri.reshape(-1, 3), uv


# ---------------------------------------------------------------- photo


def load_photo(path):
    if not os.path.isfile(path):
        raise FileNotFoundError(f"orthophoto {path} is missing: the context ground has no texture without it")
    with rasterio.open(path) as src:
        if (src.width, src.height) != PHOTO["size"]:
            raise ValueError(f"orthophoto {path} is {src.width}x{src.height}, not {PHOTO['size']}: not the mosaic of {PHOTO}")
        return np.moveaxis(src.read([1, 2, 3]), 0, 2).astype("float32") / 255


def photo_transform():
    return Affine(PHOTO["m"], 0, PHOTO["origin"][0], 0, PHOTO["m"], PHOTO["origin"][1])


def patches(shape, cell, seed):
    """Smooth 0-1 noise with features `cell` pixels wide, fixed by its seed."""
    rng = np.random.default_rng(seed)
    grid = rng.random((shape[0] // cell + 3, shape[1] // cell + 3), "float32")
    return ndimage.zoom(grid, cell, order=1)[: shape[0], : shape[1]]


def mask(shapes, shape):
    shapes = [g for g in shapes if not g.is_empty]
    return rasterize(shapes, out_shape=shape, transform=photo_transform(), dtype="uint8").astype(bool) if shapes else np.zeros(shape, bool)


def roads(osm):
    """[(id, centre line, tags)] of the carriageways around the slice."""
    return lines(osm, lambda t: t.get("highway") in ROAD_M)


def paved(osm):
    """World plan polygons of the roads and parking lots around the slice."""
    lots = osmgeom.areas(osm, lambda t: t.get("amenity") == "parking" and t.get("parking") in (None, "surface"))
    width = lambda t: max(ROAD_M[t["highway"]], int(t.get("lanes", 0)) * LANE_M + 1.0)
    return [to_plan(buildings.from_lonlat(g)) for _, g, _ in lots] + [g.buffer(width(t) / 2, cap_style="flat") for _, g, t in roads(osm)]


def surfaces(rgb, asphalt, kept, walk, verge):
    """What lies where, for the shader that draws the ground near the viewer: red asphalt, green other paving (mapped walks and, off the verges, what is
    pale and grey in the photo), blue where only the photo knows (kept: pitches, soil); lawn is the rest. Blurred by a pixel, so the shader finds a sharp
    edge at one half."""
    most = rgb.max(2)
    pale = (rgb.mean(2) > PALE) & ((most - rgb.min(2)) / np.maximum(most, 1e-3) < GREY)
    # Strips narrower than 3 m are worn grass or a walk the photo shows beside its mapped line.
    pale = (ndimage.binary_opening(ndimage.median_filter(pale, 9), np.ones((7, 7), bool)) & ~verge | walk) & ~asphalt & ~kept
    return np.stack([ndimage.gaussian_filter(m.astype("float32"), 1.0) for m in (asphalt & ~kept, pale, kept)], 2)


def lane_lines(plain, osm, inner, near_rect, height):
    """The lines between the lanes of every road with a lane count, outside the slice: white dashes, and a double yellow line between the directions."""
    region = shapely.box(*near_rect).difference(inner.buffer(0.3))
    named = [(g, t) for _, g, t in roads(osm) if "lanes" in t and g.intersects(region)]
    count = 0
    for line, tags in named:
        n = int(tags["lanes"])
        crossing = [g.buffer(9.0) for g, t in named if t.get("name", t["highway"]) != tags.get("name", tags["highway"])]
        free = region.difference(shapely.union_all(crossing)) if crossing else region
        middle = None if tags.get("oneway") == "yes" or n % 2 else n // 2
        rows = [((k - n / 2) * LANE_M, False) for k in range(1, n) if k != middle] + ([(-0.13, True), (0.13, True)] if middle else [])
        for offset, solid in rows:
            row = line.offset_curve(offset) if offset else line
            step, long = (4.0, 4.0) if solid else (DASH_M + GAP_M, DASH_M)
            for s in np.arange(0.0, row.length - 0.5, step):
                dash = shapely.ops.substring(row, s, min(s + long, row.length))
                if dash.length < 0.5 or not free.contains(dash):
                    continue
                p, q = shapely.get_coordinates(dash)[[0, -1]]
                side = np.array([-(q - p)[1], (q - p)[0]]) / np.linalg.norm(q - p) * LINE_M / 2
                corners = np.array([p + side, q + side, q - side, p - side])
                y = height(*corners.T) + LINE_LIFT_M
                face = np.c_[corners[:, 0], y, corners[:, 1]]
                up = np.cross(face[1] - face[0], face[2] - face[0])[1]
                plain.quad(face if up > 0 else face[::-1], [*paving.PAINT["yellow" if solid else "white"], 1.0])
                count += 1
    return count


def draped(mesh, left, right, height, lift, colour):
    """A strip over the ground between two polylines of as many points, facing up."""
    for a, b, c, d in zip(left[:-1], right[:-1], right[1:], left[1:], strict=True):
        p = np.array([a, b, c, d])
        face = np.c_[p[:, 0], height(*p.T) + lift, p[:, 1]]
        up = np.cross(face[1] - face[0], face[2] - face[0])[1]
        mesh.quad(face if up > 0 else face[::-1], colour)


def edging(plain, osm, inner, envelope, height):
    """The kerbs of the roads and lots and the mapped walks within EDGED_M of the slice, as geometry: (metres of kerb, metres of walk)."""
    region = inner.buffer(EDGED_M).difference(envelope)
    streets, drives = shapely.union_all(paved(osm)), walks(osm)[2]
    dropped = [g for _, g, _ in drives + lines(osm, lambda t: t.get("footway") == "crossing")]
    crossing = shapely.union_all([g.buffer(WALK_M / 2 + 0.3) for g in dropped])
    kerb_m = walk_m = 0.0
    edge = shapely.line_merge(shapely.difference(shapely.intersection(streets.simplify(0.1).boundary, region), crossing))
    for run in shapely.get_parts(edge):
        if run.length < 1.0:
            continue
        kerb_m += run.length
        p = shapely.get_coordinates(run.segmentize(6.0))
        d = np.gradient(p, axis=0)
        n = np.c_[-d[:, 1], d[:, 0]] / np.linalg.norm(d, axis=1)[:, None]
        if streets.contains(shapely.Point(p[len(p) // 2 - 1 : len(p) // 2 + 1].mean(0) + 0.3 * n[len(p) // 2])):
            n = -n
        draped(plain, p, p + KERB_W_M * n, height, KERB_H_M, linear(KERB))
        for a, b, out in zip(p[:-1], p[1:], n[:-1], strict=True):
            low = [[*q] for q in (a, b)]
            y = height(*np.array(low).T)
            face = [[a[0], y[0] - 0.1, a[1]], [b[0], y[1] - 0.1, b[1]], [b[0], y[1] + KERB_H_M, b[1]], [a[0], y[0] + KERB_H_M, a[1]]]
            front = np.cross(np.subtract(face[1], face[0]), np.subtract(face[2], face[0]))
            plain.quad(face if front[0] * out[0] + front[2] * out[1] < 0 else face[::-1], linear(KERB) * (0.8, 0.8, 0.8, 1))
    for _, line, tags in drives:
        # A sidewalk inside an estimated carriageway shows that the estimate is wide there.
        off = shapely.Polygon() if tags.get("footway") == "sidewalk" else streets
        for run in shapely.get_parts(line.intersection(region).difference(off)):
            if run.geom_type != "LineString" or run.length < 1.0:
                continue
            walk_m += run.length
            p = shapely.get_coordinates(run.simplify(0.15).segmentize(5.0))
            d = np.gradient(p, axis=0)
            n = np.c_[-d[:, 1], d[:, 0]] / np.linalg.norm(d, axis=1)[:, None] * (WALK_M / 2 + 0.2)
            draped(plain, p - n, p + n, height, WALK_LIFT_M, linear(WALK))
    return kerb_m, walk_m


def hoarding(plain, site, envelope, height):
    """The construction fence of the slice (collision.py) on around the site: level sheets seen from both sides."""
    total, colour = 0.0, np.array([0.13, 0.26, 0.42, 1.0])
    if not site:
        return total
    for run in shapely.get_parts(shapely.line_merge(shapely.union_all(site).boundary.difference(envelope))):
        total += run.length
        p = shapely.get_coordinates(run.simplify(0.1).segmentize(SHEET_M))
        for a, b in zip(p[:-1], p[1:], strict=True):
            y = height(*np.array([a, (a + b) / 2, b]).T)
            low, top = y.min() - 0.3, y.max() + SHEET_H_M
            face = [[a[0], low, a[1]], [b[0], low, b[1]], [b[0], top, b[1]], [a[0], top, a[1]]]
            plain.quad(face, colour)
            plain.quad(face[::-1], colour)
    return total


def walks(osm):
    """World plan polygons of the mapped walks around the slice and of the verges along its sidewalks, and the walks as `lines` gives them."""
    on_grade = lambda t: t.get("highway") in ("footway", "path", "cycleway") and t.get("footway") != "crossing" and not {"bridge", "tunnel"} & set(t)
    mapped = lines(osm, on_grade)
    return [g.buffer(WALK_M / 2) for _, g, _ in mapped], [g.buffer(VERGE_M) for _, g, t in mapped if t.get("footway") == "sidewalk"], mapped


def autumn(rgb, pitches, asphalt, bare):
    """The summer photo as early October: cast shadows lifted, burnt grass green again, tree crowns turned in patches of mixed colour. The three masks
    are what OSM knows better than the colours: pitches keep theirs, `asphalt` gets the slice's grey under the photo's cars and lines, `bare` is soil."""
    weights = np.array([0.299, 0.587, 0.114], "float32")
    luma = rgb @ weights
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    green = np.clip((g - np.maximum(r * 0.98, b * 1.03)) / 0.035, 0, 1)
    green[pitches] = 0
    rough = np.sqrt(np.maximum(ndimage.uniform_filter(luma**2, 7) - ndimage.uniform_filter(luma, 7) ** 2, 0))
    crown = green * np.clip((rough - 0.035) / 0.04, 0, 1)
    grass = (green - crown)[..., None]
    out = rgb * (1 - grass) + rgb * np.array([1.0, 1.0, 0.82], "float32") * grass
    burnt = np.clip((r - b) / np.maximum(r, 1e-3) / 0.12 - 1.6, 0, 1) * (1 - green) * np.clip((0.09 - rough) / 0.04, 0, 1)
    burnt[pitches | asphalt | bare] = 0
    burnt = ndimage.gaussian_filter(burnt, 1.0)[..., None]
    out = out * (1 - burnt) + luma[..., None] * np.array([0.84, 0.92, 0.52], "float32") * burnt
    pick_field = 0.65 * patches(luma.shape, 22, 3) + 0.35 * patches(luma.shape, 7, 4)
    stops = np.clip((pick_field - 0.3) / 0.45, 0, 1) * (len(AUTUMN) - 1)
    hue = np.stack([np.interp(stops, np.arange(len(AUTUMN)), AUTUMN[:, k]) for k in range(3)], 2).astype("float32")
    hue *= (np.clip(luma * 1.15, 0, 0.75) / (hue @ weights))[..., None]
    out = out * (1 - crown[..., None] * 0.85) + hue * crown[..., None] * 0.85
    shade = np.clip((0.36 - luma) / 0.16, 0, 1) * (1 - green)
    shade = ndimage.gaussian_filter(shade, 1.0)[..., None]
    out *= 1 + shade * np.array([0.95, 0.85, 0.68], "float32")
    # The mosaic is hazy and overexposed next to the slice's own materials: deepen the mid-tones and the colour, then sharpen for eye level.
    out = np.clip(out, 0, 1) ** 1.4
    grey = (out @ weights)[..., None]
    out = grey + (out - grey) * 1.15
    out += 0.45 * (out - ndimage.gaussian_filter(out, (0.8, 0.8, 0)))
    # Pale in the photo's sun; what stands out from the road around it (cars, lines, islands) keeps its contrast.
    level = ndimage.gaussian_filter(np.where(asphalt, luma, 0), 12) / np.maximum(ndimage.gaussian_filter(asphalt.astype("float32"), 12), 1e-3)
    tarred = np.array([0.36, 0.36, 0.365], "float32") * np.clip(luma / np.maximum(level, 0.05), 0.3, 1.9)[..., None] ** 1.3
    keep = np.clip((np.abs(r - b) / np.maximum(np.maximum(r, b), 0.05) - 0.22) / 0.1, 0, 1)[..., None]
    soft = ndimage.gaussian_filter(asphalt.astype("float32"), 0.7)[..., None] * (1 - keep)
    out = out * (1 - soft) + tarred * soft
    out[bare] *= np.array([0.80, 0.75, 0.68], "float32")
    turf = pitches & (g > np.maximum(r, b) * 1.02)
    if turf.any():
        out[turf] *= np.array(TURF, "float32") / np.median(out[turf], 0)
    return np.clip(out, 0, 1)


def encode(img, driver, **options):
    with warnings.catch_warnings(), MemoryFile() as mem:
        warnings.simplefilter("ignore", rasterio.errors.NotGeoreferencedWarning)
        with mem.open(driver=driver, width=img.shape[1], height=img.shape[0], count=3, dtype="uint8", **options) as dst:
            dst.write(np.moveaxis(img, 2, 0))
        return bytes(mem.read())


def resampled(rgb, rect, width):
    """rect (world x0, z0, x1, z1) of the photo, `width` pixels wide, 8 bits a channel."""
    x0, z0 = (np.array(rect[:2]) - PHOTO["origin"]) / PHOTO["m"]
    x1, z1 = (np.array(rect[2:]) - PHOTO["origin"]) / PHOTO["m"]
    size = (width, max(64, round(width * (z1 - z0) / (x1 - x0))))
    T = Affine((x1 - x0) / size[0], 0, x0, 0, (z1 - z0) / size[1], z0)
    c, r = np.meshgrid(np.arange(size[0]) + 0.5, np.arange(size[1]) + 0.5)
    at = [T.f + T.e * r - 0.5, T.c + T.a * c - 0.5]
    # A little blur first, where the output is coarser than the photo, or roofs and cars alias.
    sigma = max(T.a - 1, 0) * 0.45
    out = np.empty((size[1], size[0], 3), "uint8")
    for k in range(3):
        channel = ndimage.gaussian_filter(rgb[..., k], sigma) if sigma else rgb[..., k]
        out[..., k] = np.rint(ndimage.map_coordinates(channel, at, order=1, mode="nearest") * 255)
    return out


def jpeg(rgb, rect, width, limit):
    """That part of the photo as the best JPEG under `limit` bytes."""
    out = resampled(rgb, rect, width)
    for quality in range(82, 20, -4):
        data = encode(out, "JPEG", quality=quality)
        if len(data) <= limit:
            return data
    raise ValueError(f"a texture of {out.shape} does not fit {limit} bytes")


def facade_texture(kind):
    """One storey by one bay (3 m x 3 m), top row first, near-white so a vertex colour tints the wall: a house's punched window, or a tower's."""
    n = 64
    rng = np.random.default_rng(9)
    img = 236 + rng.integers(-6, 7, (n, n, 1)) * np.ones((1, 1, 3))
    if kind == "house":
        img[::5] -= 16
        img[15:45, 17:47] = 250
        img[18:42, 20:44] = (74, 84, 96)
        img[29:31, 20:44] = img[18:42, 31:33] = 220
    else:
        img[:9] = 252
        img[9:11] = 150
        img[14:50, 6:54] = (84, 100, 116)
        img[14:28, 6:54] = (112, 132, 150)
        img[14:50, 29:31] = 205
        img[38:41, 4:58] = 196
    return encode(np.clip(img, 0, 255).astype("uint8"), "PNG")


# ---------------------------------------------------------------- buildings


def ring_of(poly):
    """The exterior ring, without its closing point, running so that (a0, b0, b1, a1) walls face outward in the world."""
    r = np.asarray(shapely.orient_polygons(poly).exterior.coords)[:-1]
    # orient_polygons is counter-clockwise in (x, z), which is clockwise seen from above.
    return r[::-1]


def walls(mesh, ring, y0, y1, colour, textured_uv=True):
    for a, b in zip(ring, np.roll(ring, -1, 0), strict=True):
        length = float(np.hypot(*(b - a)))
        if length < 0.3:
            continue
        uv = None
        if textured_uv:
            # Whole bays, so no window is cut at a corner; v runs up in texture space, hence the minus.
            bays = max(1, round(length / 3.0)) * 3.0
            uv = [[0, 0], [bays, 0], [bays, -(y1 - y0)], [0, -(y1 - y0)]]
        mesh.quad([[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]]], colour, uv)


def cap(mesh, poly, y, colour):
    t = shapely.get_coordinates(shapely.get_parts(shapely.constrained_delaunay_triangles(poly))).reshape(-1, 4, 2)[:, :3]
    if not len(t):
        return
    up = (t[:, 1, 0] - t[:, 0, 0]) * (t[:, 2, 1] - t[:, 0, 1]) - (t[:, 1, 1] - t[:, 0, 1]) * (t[:, 2, 0] - t[:, 0, 0]) < 0
    t[~up] = t[~up][:, ::-1]
    pts, index = np.unique(t.reshape(-1, 2), axis=0, return_inverse=True)
    mesh.add(np.c_[pts[:, 0], np.full(len(pts), y), pts[:, 1]], index.reshape(-1, 3), colour)


def house(tex, plain, rect, base, eave, ridge, wall, roof):
    """A pitched roof on the rectangle (4 corners, world plan, in the order of ring_of): hipped when nearly square, else gabled along its long side."""
    if np.hypot(*(rect[1] - rect[0])) < np.hypot(*(rect[2] - rect[1])):
        rect = np.roll(rect, -1, 0)
    a, b, c, d = rect
    long, short = np.hypot(*(b - a)), np.hypot(*(c - b))
    u = (b - a) / long
    v = (d - a) / short
    walls(tex, rect, base, eave, wall)
    at = lambda p, y: [p[0], y, p[1]]
    hip = long < 1.35 * short
    end = u * (short * 0.42 if hip else -0.3)
    m0, m1 = (a + d) / 2 + end, (b + c) / 2 - end
    out = 0.4
    drop = out * (ridge - eave) / (short / 2)
    e0, e1 = a - v * out - u * out, b - v * out + u * out
    e2, e3 = c + v * out + u * out, d + v * out - u * out
    y = eave - drop + 0.06
    plain.quad([at(e0, y), at(e1, y), at(m1, ridge), at(m0, ridge)], roof)
    plain.quad([at(e2, y), at(e3, y), at(m0, ridge), at(m1, ridge)], roof * (0.82, 0.82, 0.82, 1))
    for p, q, m, s in ((e1, e2, m1, b), (e3, e0, m0, d)):
        if hip:
            plain.add([at(p, y), at(q, y), at(m, ridge)], [[0, 1, 2]], roof * (0.9, 0.9, 0.9, 1))
        else:
            other = c if s is b else a
            plain.add([at(s, eave), at(other, eave), at((s + other) / 2, ridge - 0.05)], [[0, 1, 2]], wall)


def balconies(plain, ring, base, top, colour):
    for a, b in zip(ring, np.roll(ring, -1, 0), strict=True):
        length = float(np.hypot(*(b - a)))
        if length < 7.0:
            continue
        u = (b - a) / length
        out = np.array([-u[1], u[0]])
        if not shapely.Polygon(ring).contains(shapely.Point((a + b) / 2 - out * 0.2)):
            out = -out
        p, q = a + u * length * 0.18, b - u * length * 0.18
        r, s = q + out * 1.2, p + out * 1.2
        for k in range(1, int((top - base - 2) // 3)):
            y0, y1 = base + 3 * k, base + 3 * k + 0.9
            pts = [[w[0], y, w[1]] for y in (y0, y1) for w in (p, q, r, s)]
            # Front, two sides and the underside: the open top is never seen from the ground.
            plain.add(pts, [[3, 2, 6], [3, 6, 7], [0, 3, 7], [0, 7, 4], [2, 1, 5], [2, 5, 6], [0, 1, 2], [0, 2, 3]], colour)


def rectangle(poly):
    """The footprint's minimum rotated rectangle as a ring, when the footprint fills most of it."""
    box = shapely.minimum_rotated_rectangle(poly)
    return ring_of(box) if poly.area > 0.7 * box.area else None


def building(meshes, key, tags, plan, ground, dsm, dtm, T, roof_of):
    """One footprint (world plan) with lidar heights; returns which form it took."""
    kind = tags.get("building", "yes")
    poly = paving.from_plan(plan)
    win, Tw = buildings.window(poly, T, dsm.shape, 2)
    inner = buildings.core(poly, Tw, dsm[win].shape)
    roofs = dsm[win][inner] - frame.ORIGIN_H
    if not len(roofs):
        return None
    ring = ring_of(plan.simplify(0.8))
    under = ground(*ring.T)
    base, low = float(np.percentile(under, 20)), float(under.min()) - 0.6
    p25, p50, p90 = np.percentile(roofs, [25, 50, 90])
    levels = tags.get("building:levels", "")
    guess = base + (3.0 * float(levels) if levels.replace(".", "").isdigit() else 6.0)
    if p50 - base < 2.5:
        # Built or changed since the 2023 lidar.
        p25, p50, p90 = guess - 0.8, guess, guess + 1.0
    roof_colour = linear(roof_of(plan))
    homely = kind in HOUSES or (kind == "yes" and plan.area < 260)
    if homely:
        wall = linear(pick(BRICK, key))
        eave = float(np.clip(p25 - 0.3, base + 2.6, base + 8.0))
        rect = rectangle(plan)
        if rect is not None:
            ridge = float(np.clip(p90, eave + 1.0, eave + 3.2))
            house(meshes["house"], meshes["plain"], rect, min(low, base), eave, ridge, wall, roof_colour)
        else:
            walls(meshes["house"], ring, low, eave + 0.6, wall)
            cap(meshes["plain"], plan.simplify(0.8), eave + 0.6, roof_colour)
        return "house"
    tall = p90 - base > 18
    wall = linear(pick(TOWER if tall else BRICK, key))
    tiers = buildings.tiers(poly, dsm, T) if plan.area > 500 else [(poly, float(p50) + frame.ORIGIN_H)]
    glazed = tall or (kind not in PLAIN_WALLED and p50 - base > 5.5)
    top_tier = max(tiers, key=lambda t: t[0].area * max(t[1] - frame.ORIGIN_H - base, 0))
    for piece, h in tiers:
        top = max(h - frame.ORIGIN_H, base + 2.8)
        for part in shapely.get_parts(to_plan(piece).simplify(1.4)):
            if part.geom_type != "Polygon" or part.area < 6:
                continue
            r = ring_of(part)
            if glazed:
                walls(meshes["block"], r, low, top, wall)
            else:
                walls(meshes["plain"], r, low, top, wall, textured_uv=False)
                walls(meshes["plain"], r, top, top + 0.5, linear("#d8d4ca"), textured_uv=False)
            cap(meshes["plain"], part, top, roof_colour)
            if kind == "apartments" and top - base > 18 and piece is top_tier[0]:
                balconies(meshes["plain"], ring_of(part.simplify(2.5)), base, top, linear("#e4e0d6"))
    return "tower" if tall else "block"


def footprints(osm):
    """[(id, world-plan polygon, tags)] of OSM's building outlines in AREA, and the plan of those the slice already draws."""
    drawn = set(buildings.massing())
    for path in sorted(glob.glob(f"{terrain.EXTERIORS}/*.json")):
        drawn |= set(json.load(open(path)))
    box = shapely.box(*AREA)
    out, taken = [], []
    for key, g, tags in osmgeom.areas(osm, lambda t: t.get("building") not in (None, "no", "roof")):
        plan = to_plan(buildings.from_lonlat(g))
        parts = [p for p in shapely.get_parts(shapely.make_valid(plan)) if p.geom_type == "Polygon" and p.area >= 12]
        if key in drawn:
            taken.extend(parts)
        else:
            out.extend((key, p, tags) for p in parts if box.contains(p))
    taken = shapely.union_all(taken)
    return [f for f in out if f[1].intersection(taken).area < 1.0], taken


# ---------------------------------------------------------------- bridges and noise walls


def lines(osm, keep):
    """[(way id, world-plan line, tags)] of the OSM ways that keep(tags) picks, clipped to AREA."""
    box = shapely.box(*AREA)
    out = []
    for wid, (_, tags) in osm.ways.items():
        if keep(tags):
            line, _ = osmgeom.way_geom(osm, wid)
            if line is None:
                continue
            line = line.exterior if line.geom_type == "Polygon" else line
            for part in shapely.get_parts(to_plan(buildings.from_lonlat(line)).intersection(box)):
                if part.geom_type == "LineString" and part.length > 1:
                    out.append((wid, part, tags))
    return out


def decks(plain, top, osm, ground, surface, rect):
    """Bridge decks the bare-earth DTM lacks, at the lidar surface's height, their tops textured with the photo over rect."""
    count = 0
    lanes = shapely.union_all([g for _, g, _ in lines(osm, lambda t: t.get("highway") in ("motorway", "motorway_link") and t.get("bridge") is None)])
    for _, line, tags in lines(osm, lambda t: t.get("bridge") not in (None, "no") and t.get("highway") in BRIDGE_M):
        s = np.linspace(0, line.length, max(2, int(line.length // 3) + 1))
        p = shapely.get_coordinates(shapely.line_interpolate_point(line, s))
        d = np.gradient(p, axis=0)
        d /= np.linalg.norm(d, axis=1)[:, None]
        side = np.c_[-d[:, 1], d[:, 0]] * BRIDGE_M[tags["highway"]] / 2
        # Vehicles and lamps stand on the deck: take the median across it, then along it.
        y = np.median([surface(*(p + side * f).T) for f in (-0.5, -0.25, 0, 0.25, 0.5)], axis=0)
        y = ndimage.median_filter(y, 5, mode="nearest")
        if (y - ground(*p.T)).max() < 2.0:
            continue
        count += 1
        left, right = p + side, p - side
        for i in range(len(p) - 1):
            a, b, c, e = left[i], right[i], right[i + 1], left[i + 1]
            quad = np.array([[a[0], y[i], a[1]], [e[0], y[i + 1], e[1]], [c[0], y[i + 1], c[1]], [b[0], y[i], b[1]]])
            n = np.cross(quad[1] - quad[0], quad[2] - quad[0])
            quad = quad if n[1] > 0 else quad[::-1]
            uv = (quad[:, [0, 2]] - rect[:2]) / (np.array(rect[2:]) - rect[:2]) * 256.0
            top.append((quad, uv))
            for u, v, out in ((a, e, side[i]), (b, c, -side[i])):
                ends = [(u, y[i]), (v, y[i + 1])]
                face = [[q[0], h - 1.3, q[1]] for q, h in ends] + [[q[0], h + 0.9, q[1]] for q, h in ends[::-1]]
                normal = np.cross(np.subtract(face[1], face[0]), np.subtract(face[2], face[0]))
                if normal[0] * out[0] + normal[2] * out[1] < 0:
                    face = face[::-1]
                plain.quad(face, linear("#aaa69c"))
                plain.quad(face[::-1], linear("#8f8b83"))
            plain.quad([[q[0], quad_y - 1.3, q[1]] for q, quad_y in ((a, y[i]), (b, y[i]), (c, y[i + 1]), (e, y[i + 1]))], linear("#77736c"))
        for i in range(4, len(p) - 4, 8):
            if y[i] - ground(*p[i]) > 3 and lanes.distance(shapely.Point(p[i])) > PIER_CLEAR_M:
                pier = shapely.box(p[i][0] - 0.6, p[i][1] - 0.6, p[i][0] + 0.6, p[i][1] + 0.6)
                walls(plain, ring_of(pier), float(ground(*p[i])) - 0.5, y[i] - 1.3, linear("#9b978e"), textured_uv=False)
    return count


def noise_walls(plain, osm, ground, inner):
    total = 0.0
    for _, line, _ in lines(osm, lambda t: t.get("barrier") == "wall"):
        for part in shapely.get_parts(line.difference(inner.buffer(5))):
            if part.geom_type != "LineString" or part.length < 30:
                continue
            total += part.length
            p = shapely.get_coordinates(part.segmentize(8.0))
            for a, b in zip(p[:-1], p[1:], strict=True):
                ya, yb = float(ground(*a)), float(ground(*b))
                face = [[a[0], ya - 0.3, a[1]], [b[0], yb - 0.3, b[1]], [b[0], yb + NOISE_WALL_M, b[1]], [a[0], ya + NOISE_WALL_M, a[1]]]
                plain.quad(face, linear("#b3a48c"))
                plain.quad(face[::-1], linear("#b3a48c"))
    return total


# ---------------------------------------------------------------- trees


def kind_of(height, radius, rgb, key):
    """A kind from the crown's size and its summer colour: dark narrow crowns are conifers, the rest a mix by size and hue."""
    r, g, b = rgb
    luma = 0.299 * r + 0.587 * g + 0.114 * b
    if luma < 0.3 and (radius < 0.27 * height or b > 0.9 * g):
        return KINDS.index("blue_spruce" if b > 0.97 * g else pick(("spruce", "pine"), key))
    if height < 6.5:
        return KINDS.index(pick(("serviceberry", "birch", "maple"), key))
    if r > g:
        return KINDS.index("maple")
    if height > 15:
        return KINDS.index(pick(("oak", "sugar_maple", "oak", "maple"), key))
    return KINDS.index(pick(("sugar_maple", "maple", "linden", "honey_locust", "linden", "birch"), key))


def thin(xy, height, dist, limit):
    """Indices of at most `limit` trees, near and tall first, no two closer than a spacing that widens with distance from the slice."""
    order = np.lexsort((xy[:, 1], xy[:, 0], -height / (1 + dist / 60.0)))
    spacing = 1.6 + dist / 25.0
    index = cKDTree(xy)
    blocked = np.zeros(len(xy), bool)
    kept = []
    for i in order:
        if blocked[i]:
            continue
        kept.append(i)
        if len(kept) == limit:
            break
        blocked[index.query_ball_point(xy[i], spacing[i])] = True
    return np.array(sorted(kept), int)


def stand(canopy, height, xy):
    """Trees for the parts of a canopy (mask and heights, 1 m pixels) more than STAND_M from every tree at xy (column, row): their columns and rows,
    the tallest first. A closed belt has a peak only here and there."""
    r, c = np.nonzero(ndimage.binary_opening(canopy, np.ones((3, 3), bool)))
    p = np.c_[c, r].astype(float)
    taken = cKDTree(xy).query(p)[0] <= STAND_M if len(xy) and len(p) else np.zeros(len(p), bool)
    index, out = cKDTree(p) if len(p) else None, []
    for i in np.argsort(-height[r, c], kind="stable"):
        if not taken[i]:
            out.append(i)
            taken[index.query_ball_point(p[i], STAND_M)] = True
    return c[out], r[out]


def vegetation(dtm, dsm, T, rgb, inner, solid, streets, ground_y):
    """Lidar crowns outside the slice that the photo shows as vegetation: (n, 6) records."""
    area = paving.from_plan(shapely.difference(shapely.box(*AREA).buffer(-4, join_style="mitre"), inner.buffer(1.0)))
    e, n, height, radius = trees.detect(dtm, dsm, T, area, paving.from_plan(solid), shapely.Polygon())
    region = shapely.intersection(paving.from_plan(inner.buffer(BESIDE_M).difference(shapely.union(solid.buffer(trees.BUILT_BUFFER_M), streets))), area)
    window, Tw = buildings.window(region, T, dtm.shape, 0)
    above = dsm[window] - dtm[window]
    canopy = (above > trees.CANOPY_M) & (ndimage.generic_filter(dsm[window], np.std, size=3) >= trees.ROUGH_M) & buildings.raster(region, Tw, above.shape)
    c, r = stand(canopy, above, np.stack(~Tw @ terrain.bake_to_dtm(e, n), 1) - 0.5)
    filled = terrain.dtm_to_bake(*(Tw @ (c + 0.5, r + 0.5)))
    e, n, height = np.r_[e, filled[0]], np.r_[n, filled[1]], np.r_[height, above[r, c]]
    radius = np.r_[radius, STAND_RATIO * above[r, c]]
    x, _, z = frame.to_world(e, n, 0.0)
    col = ((x - PHOTO["origin"][0]) / PHOTO["m"]).astype(int)
    row = ((z - PHOTO["origin"][1]) / PHOTO["m"]).astype(int)
    colour = np.stack([ndimage.uniform_filter(rgb[..., k], 5)[row, col] for k in range(3)], 1)
    r, g, b = colour.T
    # Next to the slice a crown in the lidar is enough: what stands there off the streets and roofs is a tree, whatever light the photo caught it in.
    beside = shapely.distance(inner, shapely.points(np.c_[x, z])) < BESIDE_M
    leafy = (beside | (g >= r * 0.97) & (g > b * 0.99) & (colour.mean(1) < 0.62)) & (height < 32) & ~shapely.contains_xy(streets, x, z)
    x, z, height, radius, colour = x[leafy], z[leafy], height[leafy], radius[leafy], colour[leafy]
    xy = np.c_[x, z]
    dist = shapely.distance(inner, shapely.points(xy))
    keep = thin(xy, height, dist, LIMITS["trees"])
    # Far trees stand for the neighbours thinned away, so their crowns are drawn a little wider.
    kinds = [kind_of(height[i], radius[i], colour[i], f"{x[i]:.1f},{z[i]:.1f}") for i in keep]
    leaves = np.array([KINDS[k] not in ("spruce", "blue_spruce", "pine") for k in kinds])
    wide = np.where(leaves, np.maximum(radius[keep], STAND_RATIO * height[keep]), radius[keep]) * (1 + np.clip((dist[keep] - 80) / 400, 0, 0.5))
    # A crown may brush a wall but not stand in it.
    wide = np.minimum(wide, np.maximum(shapely.distance(solid, shapely.points(xy[keep])) + CROWN_OVER_M, 0.15 * height[keep]))
    y = ground_y(x[keep], z[keep]) - 0.15
    return np.stack([x[keep], y, z[keep], height[keep], wide, kinds], 1).astype("<f4"), int(leafy.sum())


# ---------------------------------------------------------------- stage


def scene(osm, crossval_path, hrdem_dir, rgb):
    dtm, dsm, T = buildings.load_lidar(hrdem_dir)
    nodata = terrain.load_dtm(hrdem_dir)[2]
    envelope = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    ground, surface = Heights(dtm, T), Heights(dsm, T)
    tpos, ttri = terrain.lattice_mesh(dtm, T, nodata, envelope)
    tpos = tpos.astype("float64")
    edges, inner = boundary(tpos, ttri)
    rim = np.unique(edges)

    built, taken = footprints(osm)
    streets = shapely.union_all(paved(osm))
    solid = shapely.union_all([p for _, p, _ in built] + list(shapely.get_parts(taken)))

    c, r = np.meshgrid(np.arange(AREA[0], AREA[2] + 1, 2.0), np.arange(AREA[1], AREA[3] + 1, 2.0))
    samples = np.c_[c.ravel(), r.ravel()]
    pos, tri = tin(ground, samples, ground(*samples.T), inner)
    seen, drawn_y = terrain.surface(pos, tri, *samples.T)
    away = shapely.distance(inner, shapely.points(samples[seen]))
    off = np.abs(drawn_y - ground(*samples[seen].T))
    fit, near_m = [], 0.0
    for reach, _, tol in BANDS:
        e = off[(away >= near_m) & (away < reach)]
        fit.append({"from_m": near_m, "tolerance_m": tol, "p99_m": round(float(np.percentile(e, 99)), 2), "max_m": round(float(e.max()), 2)})
        near_m = reach
    # The outline's vertices take terrain.glb's own heights, so the two meshes meet.
    rim_xz = shapely.get_coordinates(inner.exterior)[:-1]
    order = cKDTree(tpos[rim][:, [0, 2]]).query(rim_xz)[1]
    pos[: len(rim_xz), 1] = tpos[rim][order, 1] + RING_LIFT_M

    near_tri = shapely.distance(inner, shapely.points(pos[tri].mean(1)[:, [0, 2]])) < NEAR_M
    b = pos[np.unique(tri[near_tri])][:, [0, 2]]
    near_rect = (*(b.min(0) - 2), *(b.max(0) + 2))

    pitch = [to_plan(buildings.from_lonlat(g)) for _, g, _ in osmgeom.areas(osm, lambda t: t.get("leisure") == "pitch")]
    site = shapely.get_parts(to_plan(buildings.construction(osm)))
    pitches, asphalt, bare = (mask(shapes, rgb.shape[:2]) for shapes in (pitch, paved(osm), site))
    painted = autumn(rgb, pitches, asphalt, bare)
    # Sixteen levels are enough for an edge and halve the PNG.
    unseen = mask([inner.buffer(-6.0)], rgb.shape[:2])
    kinds = (
        resampled(surfaces(rgb, asphalt, pitches | bare, *(mask(shapes, rgb.shape[:2]) for shapes in walks(osm)[:2])) * ~unseen[..., None], near_rect, KINDS_PX)
        // 17
        * 17
    )
    textures = {
        "context_near": jpeg(np.where(unseen[..., None], 0.4, painted), near_rect, NEAR_PX, NEAR_BYTES),
        "context_kinds": encode(kinds, "PNG", zlevel=9),
        "context_far": jpeg(painted, AREA, FAR_PX, FAR_BYTES),
        "context_house": facade_texture("house"),
        "context_block": facade_texture("block"),
    }

    def roof_of(plan):
        x0, z0, x1, z1 = plan.bounds
        c0, r0 = (int((v - o) / PHOTO["m"]) for v, o in zip((x0, z0), PHOTO["origin"], strict=True))
        c1, r1 = (int((v - o) / PHOTO["m"]) + 1 for v, o in zip((x1, z1), PHOTO["origin"], strict=True))
        cx, cz = np.meshgrid(PHOTO["origin"][0] + (np.arange(c0, c1) + 0.5) * PHOTO["m"], PHOTO["origin"][1] + (np.arange(r0, r1) + 0.5) * PHOTO["m"])
        inside = shapely.contains_xy(plan.buffer(-0.8), cx, cz)
        px = rgb[r0:r1, c0:c1][inside[: rgb.shape[0] - r0, : rgb.shape[1] - c0]]
        return np.clip(np.median(px, 0) * 0.92, 0, 1) if len(px) else (0.42, 0.4, 0.38)

    meshes = {k: Mesh() for k in ("house", "block", "plain")}
    forms = {}
    for key, plan, tags in built:
        form = building(meshes, key, tags, plan, ground, dsm, dtm, T, roof_of)
        if form:
            forms[form] = forms.get(form, 0) + 1
    deck_top = []
    bridge_count = decks(meshes["plain"], deck_top, osm, ground, surface, AREA)
    wall_m = noise_walls(meshes["plain"], osm, ground, inner)

    # Under the slice: a lip that dips inward from the join, and a coarse floor below the lowest ground around each of its points.
    a, b = tpos[edges[:, 0]], tpos[edges[:, 1]]
    d = (b - a)[:, [0, 2]]
    d /= np.linalg.norm(d, axis=1)[:, None]
    inward = np.c_[-d[:, 1], d[:, 0]]
    if not shapely.contains_xy(inner, *((a + b)[0, [0, 2]] / 2 + 0.2 * inward[0])):
        inward = -inward
    soil = linear("#5d594a")
    lowest = ndimage.minimum_filter(dtm, size=49)
    floor = Heights(lowest, T)
    for p, q, n in zip(a, b, inward, strict=True):
        # It stays below the ground on its way in, however steeply that falls.
        dip = [min(v[1], *(ground(v[0] + s * n[0], v[2] + s * n[1]) for s in (0.75, 1.5, 2.25))) - 0.6 for v in (q, p)]
        face = [p, q, *([v[0] + 1.5 * n[0], y, v[2] + 1.5 * n[1]] for v, y in zip((q, p), dip, strict=True))]
        up = np.cross(np.subtract(face[1], face[0]), np.subtract(face[2], face[0]))[1]
        meshes["plain"].quad(face if up > 0 else face[::-1], soil)
    x0, z0, x1, z1 = inner.bounds
    under_top = -np.inf
    for x in np.arange(x0, x1, 16.0):
        for z in np.arange(z0, z1, 16.0):
            cell = shapely.box(x, z, x + 16, z + 16).intersection(inner.buffer(-1.0))
            if cell.is_empty:
                continue
            for part in shapely.get_parts(cell):
                px, pz = shapely.get_coordinates(part).T
                y = float(min(floor(px, pz).min(), floor(x + 8, z + 8))) - 1.0
                cap(meshes["plain"], part, y, soil)
                e, s = (v.ravel() for v in np.meshgrid(np.arange(x, x + 16), np.arange(z, z + 16)))
                under = shapely.contains_xy(part, e, s)
                under_top = max(under_top, y - float(ground(np.r_[px, e[under]], np.r_[pz, s[under]]).min()))

    # Past the modelled area a plain runs out into the fog, so the world has no edge against the sky.
    edge = pos[:, [0, 2]]
    far_y = float(np.median(pos[:, 1]))
    haze = linear("#8b8a6c")
    for axis, value, sign in ((0, AREA[0], -1), (0, AREA[2], 1), (1, AREA[1], -1), (1, AREA[3], 1)):
        side = np.flatnonzero(np.abs(edge[:, axis] - value) < 1e-6)
        side = side[np.argsort(edge[side, 1 - axis])]
        ends = np.array([pos[side[0]], pos[side[-1]]])
        out = ends.copy()
        out[:, 1] = far_y
        out[:, [0, 2][axis]] += sign * APRON_M
        out[0, [0, 2][1 - axis]] -= APRON_M
        out[1, [0, 2][1 - axis]] += APRON_M
        n = len(side)
        ring = np.concatenate([pos[side], out])
        fan = np.array([[i, i + 1, n] for i in range(n - 1)] + [[n - 1, n + 1, n]])
        up = np.cross(ring[fan[:, 1]] - ring[fan[:, 0]], ring[fan[:, 2]] - ring[fan[:, 0]])[:, 1]
        fan[up < 0] = fan[up < 0][:, ::-1]
        meshes["plain"].add(ring, fan, haze)

    def ground_y(x, z):
        pi, y = terrain.surface(pos, tri, x, z)
        out = ground(x, z)
        out[pi] = y
        return out

    lane_marks = lane_lines(meshes["plain"], osm, inner, near_rect, ground_y)
    kerb_m, walk_m = edging(meshes["plain"], osm, inner, to_plan(envelope), ground_y)
    hoarding_m = hoarding(meshes["plain"], site, to_plan(envelope), ground_y)

    # Ground nodes: the near tile also covers the terrain mesh's rim past the envelope.
    normal = normals(pos, tri)
    npos, ntri, nuv = textured(pos, tri[near_tri], near_rect)
    used = np.unique(tri[near_tri])
    rim_region = buildings.polygons(inner.buffer(-0.006, join_style="mitre").difference(to_plan(envelope)))
    rpos, rnormal, rtri = paving.Ground(tpos, ttri.astype(int), rim_region).drape(rim_region, RING_LIFT_M)
    # The drape ran 6 mm inside the outline; its outline vertices go back onto it, or a hairline of bare terrain shows.
    d, at = cKDTree(rim_xz).query(rpos[:, [0, 2]])
    rpos[d < 0.02] = pos[at[d < 0.02]]
    rused = np.unique(rtri)
    rpos, rtri, ruv = textured(rpos, rtri, near_rect)
    near = (
        np.concatenate([npos, rpos]),
        np.concatenate([ntri, rtri + len(npos)]),
        {"uv": np.concatenate([nuv, ruv]), "normal": np.concatenate([normal[used], rnormal[rused]])},
    )
    fpos, ftri, fuv = textured(pos, tri[~near_tri], AREA)
    fnormal = normal[np.unique(tri[~near_tri])]
    if deck_top:
        dpos = np.concatenate([q for q, _ in deck_top])
        dtri = np.concatenate([np.array([[0, 1, 2], [0, 2, 3]]) + 4 * i for i in range(len(deck_top))])
        ftri = np.concatenate([ftri, dtri + len(fpos)])
        fpos = np.concatenate([fpos, dpos])
        fuv = np.concatenate([fuv, np.concatenate([u for _, u in deck_top])])
        fnormal = np.concatenate([fnormal, np.tile([0.0, 1.0, 0.0], (len(dpos), 1))])

    extras = {"shadow": False, "estimated": False, "sources": [terrain.SOURCE, "toronto_orthophoto_campus"]}
    white = [1.0, 1.0, 1.0, 1.0]
    photo = [0.8, 0.8, 0.8, 1.0]

    def material(name, texture, tile, factor=white):
        return (name, factor, {"texture": texture, "tile": tile, "metallic": 0.0, "roughness": 1.0})

    name, factor, look = material("context_ground_near", "context_near", 256.0, photo)
    kinds_material = (name, factor, look | {"mask": "context_kinds"})
    nodes = [
        ("context_ground_near", near[0], near[1], extras, kinds_material, near[2]),
        ("context_ground_far", fpos, ftri, extras, material("context_ground_far", "context_far", 256.0, photo), {"uv": fuv, "normal": fnormal}),
        meshes["house"].node("context_houses", material("context_house", "context_house", 3.0)),
        meshes["block"].node("context_blocks", material("context_block", "context_block", 3.0)),
        meshes["plain"].node("context_plain", ("context_plain", white, {"metallic": 0.0, "roughness": 1.0})),
    ]

    # What the checks need.
    key = lambda p: {tuple(v) for v in np.round(p, 3)}
    join = tpos[rim] + [0, RING_LIFT_M, 0]
    missing = len(key(join) - key(pos))
    tedges, _ = boundary(pos, tri)
    have = {frozenset((tuple(np.round(pos[i], 2)), tuple(np.round(pos[j], 2)))) for i, j in tedges}
    open_edges = sum(
        frozenset((tuple(np.round((tpos[i] + [0, RING_LIFT_M, 0]), 2)), tuple(np.round((tpos[j] + [0, RING_LIFT_M, 0]), 2)))) not in have for i, j in edges
    )

    facts = {
        "join": {"vertices": len(rim), "missing_vertices": missing, "unmatched_edges": int(open_edges)},
        "under": {"highest_above_ground_m": round(float(under_top), 2)},
        "forms": forms,
        "footprints": len(built),
        "ground_fit": fit,
        "bridges": bridge_count,
        "noise_wall_m": round(wall_m),
        "lane_marks": lane_marks,
        "kerb_m": round(kerb_m),
        "walk_m": round(walk_m),
        "hoarding_m": round(hoarding_m),
        "overlap_with_slice_m2": round(float(shapely.union_all([p for _, p, _ in built]).intersection(taken).area), 2),
        "ground_triangles": len(tri),
        "near_rect": [round(float(v), 1) for v in near_rect],
    }
    records, candidates = vegetation(dtm, dsm, T, rgb, inner, solid, streets, ground_y)
    facts["tree_candidates"] = candidates
    return nodes, textures, records, facts, (inner, solid, streets)


def check(path, records, facts, inner, solid, streets):
    nodes = glb.read(path)
    triangles = sum(len(t) for _, _, t, _ in nodes)
    bytes_ = os.path.getsize(path) + records.nbytes
    x, z = records[:, 0].astype("float64"), records[:, 2].astype("float64")
    j = facts["join"]
    return {
        "budget": {"bytes": bytes_, "nodes": len(nodes), "triangles": triangles, "limits": LIMITS}
        | {"pass": bytes_ <= LIMITS["bytes"] and len(nodes) <= LIMITS["nodes"] and triangles <= LIMITS["triangles"]},
        "join": j | {"pass": j["vertices"] > 0 and not (j["missing_vertices"] or j["unmatched_edges"])},
        "under": facts["under"] | {"pass": facts["under"]["highest_above_ground_m"] <= -0.9},
        "overlap": {"m2": facts["overlap_with_slice_m2"], "pass": facts["overlap_with_slice_m2"] < 1.0},
        "buildings": {"forms": facts["forms"], "footprints": facts["footprints"]}
        | {"pass": facts["footprints"] > 0 and sum(facts["forms"].values()) == facts["footprints"]},
        "ground_fit": {"bands": facts["ground_fit"], "pass": all(b["p99_m"] <= b["tolerance_m"] for b in facts["ground_fit"])},
        "trees": {
            "count": len(records),
            "in_slice": int(shapely.contains_xy(inner, x, z).sum()),
            "in_footprints": int(shapely.contains_xy(solid, x, z).sum()),
            "in_streets": int(shapely.contains_xy(streets, x, z).sum()),
            "pass": 0 < len(records) <= LIMITS["trees"] and not any(shapely.contains_xy(part, x, z).any() for part in (inner, solid, streets)),
        },
    }


def main(osm_path, crossval_path, agent_path, hrdem_dir, ortho_path, out_dir):
    path, bin_path, report_path = f"{out_dir}/context.glb", f"{out_dir}/context_trees.bin", f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    for stale in (path, bin_path):
        if os.path.exists(stale):
            os.remove(stale)
    os.makedirs(out_dir, exist_ok=True)
    dtm, T, _ = terrain.load_dtm(hrdem_dir)
    if not covers(dtm.shape, T):
        report["context"] = {"skipped": f"the HRDEM window does not reach {AREA} (world x0, z0, x1, z1)"}
        json.dump(report, open(report_path, "w"), indent=1)
        print("context", report["context"])
        return 0
    rgb = load_photo(ortho_path)
    nodes, textures, records, facts, shapes_ = scene(osmgeom.load(osm_path), crossval_path, hrdem_dir, rgb)
    inputs = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path)
    nodes = [(name, pos, tri, extras | {"inputs": inputs}, *rest) for name, pos, tri, extras, *rest in nodes]
    glb.write(path, nodes, GENERATOR, textures=textures, quantize=True, grid_m=GRID_M)
    records.tofile(bin_path)
    checks = check(path, records, facts, *shapes_)
    sha = lambda p: hashlib.sha256(open(p, "rb").read()).hexdigest()
    report["context"] = {
        "sources": ["osm", terrain.SOURCE, "toronto_orthophoto_campus"],
        "attribution": "Contains information licensed under the Open Government Licence - Toronto",
        "inputs": inputs,
        "ortho_sha256": sha(ortho_path),
        "estimated": True,
        "kinds": KINDS,
        "fields": instances.FIELDS,
        "record": "little-endian float32 per field (world frame; kind is an index into kinds)",
        "textures": {k: len(v) for k, v in textures.items()},
        "facts": facts,
        "glb": {"file": "context.glb", "bytes": os.path.getsize(path), "sha256": sha(path)},
        "bin": {"file": "context_trees.bin", "bytes": os.path.getsize(bin_path), "sha256": sha(bin_path)},
        "checks": checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("context", checks, facts["forms"], "bytes", checks["budget"]["bytes"])
    return 0 if all(c["pass"] for c in checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
