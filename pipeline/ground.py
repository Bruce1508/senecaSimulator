"""Stage 7c, ground: paving, roads, lawns, planting beds, curbs, seat walls and steps around CITE as render-only geometry, ground.glb.

python -I ground.py <campus.osm> <crossval.json> <hrdem_dir> <out_dir>

Reads terrain.glb from out_dir and ground.json, the plan layout in world metres (x east, z south). Surfaces are painted in the file's order (a later
feature covers an earlier one), so they never overlap, and each is clipped against the terrain triangles: every surface vertex keeps the lidar height
plus LIFT_M. The player still walks on collision.glb, which this stage neither reads nor writes.

A plan outline is verified when two or more independent sources in the feature's `evidence` show it, and estimated when one does. Curb, wall, step and
shrub sizes are always estimates. Textures are generated here, deterministically; no photograph is stored.
The checks read ground.glb back: heights against the terrain, the surfaces tiling the area once, OSM-linked outlines against the OSM file, step risers and
the budget. The result is merged into <out_dir>/bake_report.json; a failed check exits 1.
"""

import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely
from shapely.ops import substring

import buildings
import facades
import fetch
import frame
import glb
import osmgeom
import terrain

LAYOUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ground.json")
GENERATOR = "seneca-simulator pipeline/ground.py"
LIFT_M = 0.03
PAINT_LIFT_M = 0.012
CELL_M = 10.0
CURB_W_M = 0.15
SINK_M = 0.25
NOSING_M = 0.06
SHRUB_PITCH_M = 1.0
ROW_PITCH_M = 0.7
SHRUB_H_M = (0.2, 0.65)
# A tier to climb and a tier to sit on, both flights of equal steps.
RISER_M = {"steps": (0.05, 0.2), "seating": (0.25, 0.5)}
# The 1 m lidar grid smears a flight into a ramp that runs this far past both ends.
SMEAR_M = 1.0
HEIGHT_TOL_M = 0.005
TILING_TOL = 0.002
OSM_IOU = 0.95
BUDGET = {"nodes": 16, "triangles": 200_000, "bytes": 5_000_000}
UP = np.array([0.0, 1.0, 0.0])
# The plaza's joints run along CITE's south wall.
PLAZA = np.array([0.9566, -0.2915])
# surface or solid material: (linear RGB, roughness, texture (tile_m, size_px) or None)
MATERIALS = {
    "grass": ((1, 1, 1), 1.0, (6.0, 512)),
    "asphalt": ((1, 1, 1), 0.95, (3.0, 256)),
    "concrete": ((1, 1, 1), 0.9, (6.0, 512)),
    "concrete_old": ((1, 1, 1), 0.92, (6.0, 512)),
    "concrete_red": ((1, 1, 1), 0.92, (6.0, 512)),
    "pavers": ((1, 1, 1), 0.92, (1.2, 256)),
    "pavers_grey": ((1, 1, 1), 0.92, (3.0, 256)),
    "gravel": ((1, 1, 1), 1.0, (1.5, 256)),
    "mulch": ((1, 1, 1), 1.0, (3.0, 256)),
    "paint_white": ((0.72, 0.72, 0.70), 0.8, None),
    "paint_yellow": ((0.68, 0.42, 0.05), 0.8, None),
    "works": ((0.56, 0.55, 0.52), 0.9, None),
    "nosing": ((0.06, 0.065, 0.07), 0.8, None),
    "shrubs": ((1, 1, 1), 1.0, (1.0, 64)),
}
SURFACES = ("grass", "asphalt", "concrete", "concrete_old", "concrete_red", "pavers", "pavers_grey", "gravel", "mulch")
CONCRETE = {"concrete": (190, 188, 181), "concrete_old": (171, 161, 146), "concrete_red": (168, 104, 90)}


def noise(rng, n, cells):
    """Tileable value noise in [-1, 1]: a cells x cells random lattice, smoothly interpolated to n x n."""
    g = rng.uniform(-1, 1, (cells, cells))
    t = np.arange(n) * cells / n
    i, f = t.astype(int), t % 1
    f = f * f * (3 - 2 * f)
    j = (i + 1) % cells
    row = g[i] * (1 - f)[:, None] + g[j] * f[:, None]
    return row[:, i] * (1 - f) + row[:, j] * f


def texture(name, n):
    """A tileable n x n base-colour image (RGB uint8) of one MATERIALS entry."""
    rng = np.random.default_rng(sorted(MATERIALS).index(name) + 101)
    y, x = np.mgrid[0:n, 0:n]
    grain = rng.integers(-1, 2, (n, n))
    if name in CONCRETE:
        # Four 3 m slabs a tile, each poured a slightly different tone, broom-finished, with a dark expansion joint and a fine score line.
        half = n // 2
        tone = rng.integers(-6, 7, (2, 2))[y // half, x // half] + 5 * noise(rng, n, 6) + 3 * grain + 2 * ((x + y // 7) % 4 == 0)
        img = np.asarray(CONCRETE[name], float) + tone[..., None]
        img[(x % half == half // 2) | (y % half == half // 2)] -= 22
        img[(x % n < 2) | (y % n < 2) | (abs(x - half) < 1) | (abs(y - half) < 1)] -= 70
    elif name == "pavers":
        # Herringbone of 1 x 3 cell blocks: (x - y) mod 6 says which cell of a lying (0-2) or standing (3-5) block this is.
        c = n / 12
        i, j = (x // c).astype(int), (y // c).astype(int)
        k = (i - j) % 6
        lying = k < 3
        bi, bj = np.where(lying, i - k, i) % 12, np.where(lying, j, j - (5 - k)) % 12
        img = np.asarray((142, 143, 145), float) + (rng.integers(-13, 14, (12, 12))[bj, bi] + 4 * grain)[..., None]
        px, py = x % c, y % c
        img[((px < 1.5) & (~lying | (k == 0))) | ((py < 1.5) & (lying | (k == 5)))] = (92, 91, 90)
    elif name == "pavers_grey":
        c = n // 4
        row = y // (c // 2)
        col = ((x + (row % 2) * c // 2) // c) % 4
        img = np.asarray((128, 129, 131), float) + (rng.integers(-8, 9, (8, 4))[row, col] + 4 * grain)[..., None]
        img[(y % (c // 2) < 1) | ((x + (row % 2) * c // 2) % c < 1)] -= 34
    elif name == "asphalt":
        img = np.asarray((92, 92, 93), float) + (7 * noise(rng, n, 5) + 9 * grain + 16 * (rng.random((n, n)) > 0.97))[..., None]
    elif name == "grass":
        blade = noise(rng, n, 128)
        patch = 0.6 * noise(rng, n, 5) + 0.4 * noise(rng, n, 13)
        img = np.stack([96 + 15 * patch + 15 * blade, 121 + 9 * patch + 17 * blade, 62 + 7 * patch + 10 * blade], -1)
    elif name == "mulch":
        chip = noise(rng, n, 64) + 0.6 * noise(rng, n, 100)
        img = np.stack([84 + 24 * chip, 62 + 19 * chip, 46 + 15 * chip], -1)
    elif name == "gravel":
        stone = noise(rng, n, 28) + 0.5 * noise(rng, n, 60)
        img = np.asarray((186, 180, 166), float) + (30 * stone)[..., None]
    elif name == "shrubs":
        up = (y / n)[..., None]
        # Eight plants side by side, evergreens to dry grass: each shrub takes one column (see shrubs).
        tops = [(70, 96, 48), (104, 126, 62), (86, 112, 70), (150, 138, 80), (112, 134, 66), (74, 88, 52), (108, 84, 62), (120, 128, 74)]
        top = np.asarray(tops, float)[x * len(tops) // n]
        img = top * (0.45 + 0.55 * up) + 5 * grain[..., None]
    else:
        raise ValueError(f"no generator for texture {name}")
    # Steps of 4 levels keep the noise compressible (PNG size) and are below what the eye sees on a lit ground.
    return np.clip(np.rint(img / 4) * 4, 0, 255).astype("uint8")


def shape(f):
    """A feature's plan shape: its ring (with holes), or its line widened to `width`."""
    if "ring" in f:
        ring = shapely.Polygon(f["ring"], f.get("holes"))
        if not ring.is_valid:
            raise ValueError(f"ground.json {f['id']}: {shapely.is_valid_reason(ring)}")
        return ring
    return shapely.LineString(f["line"]).buffer(f["width"] / 2, cap_style="flat", join_style="round", quad_segs=3)


def status(f):
    return "verified" if len(f["evidence"]) >= 2 else "estimated"


def paint(features, area):
    """[(feature, visible region)] of the surface features: each one minus everything painted after it. Lawn is the canvas under them all."""
    canvas = {"id": "lawn", "kind": "grass", "evidence": ["ortho"]}
    out, covered = [], shapely.Polygon()
    for f in reversed([canvas, *(f for f in features if f["kind"] in SURFACES)]):
        g = area if f is canvas else buildings.polygons(shapely.intersection(shape(f), area))
        out.append((f, buildings.polygons(shapely.difference(g, covered))))
        covered = shapely.union(covered, g)
    return out[::-1]


class Ground:
    """The terrain triangles under an area: heights, smooth normals, and draping of plan regions onto them."""

    def __init__(self, pos, tri, area):
        v = pos.astype("float64")
        plan = shapely.polygons(v[tri][:, :, [0, 2]])
        near = shapely.intersects(plan, area.buffer(2.0))
        self.pos, self.tri, self.plan = v, tri[near], plan[near]
        face = np.cross(v[self.tri[:, 1]] - v[self.tri[:, 0]], v[self.tri[:, 2]] - v[self.tri[:, 0]])
        self.normal = np.zeros_like(v)
        for k in range(3):
            np.add.at(self.normal, self.tri[:, k], face)
        self.normal /= np.maximum(np.linalg.norm(self.normal, axis=1), 1e-12)[:, None]
        self.tree = shapely.STRtree(self.plan)

    def interpolate(self, t, x, z):
        """World y and unit normal at plan points (x, z) of triangles t."""
        a, b, c = (self.pos[self.tri[t, k]] for k in range(3))
        d = (b[:, 2] - c[:, 2]) * (a[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (a[:, 2] - c[:, 2])
        wa = ((b[:, 2] - c[:, 2]) * (x - c[:, 0]) + (c[:, 0] - b[:, 0]) * (z - c[:, 2])) / d
        wb = ((c[:, 2] - a[:, 2]) * (x - c[:, 0]) + (a[:, 0] - c[:, 0]) * (z - c[:, 2])) / d
        w = np.stack([wa, wb, 1 - wa - wb], 1)
        nrm = sum(w[:, [k]] * self.normal[self.tri[t, k]] for k in range(3))
        return w[:, 0] * a[:, 1] + w[:, 1] * b[:, 1] + w[:, 2] * c[:, 1], nrm / np.linalg.norm(nrm, axis=1)[:, None]

    def height(self, x, z):
        x, z = np.atleast_1d(np.asarray(x, "float64")), np.atleast_1d(np.asarray(z, "float64"))
        p, t = self.tree.query(shapely.points(x, z), predicate="intersects")
        first = np.unique(p, return_index=True)[1]
        if len(first) != len(x):
            raise ValueError("a ground feature leaves the terrain mesh")
        return self.interpolate(t[first], x, z)[0]

    def drape(self, region, lift):
        """The region as triangles on the terrain, raised by lift: positions, normals, triangles (facing up)."""
        shapely.prepare(region)
        hit = self.tree.query(region, predicate="intersects")
        whole = shapely.covers(region, self.plan[hit])
        corners, source = [self.pos[self.tri[hit[whole]]][:, :, [0, 2]]], [hit[whole]]
        cut = hit[~whole]
        # Clipping against a 10 m cell of the region instead of all of it keeps the overlay linear in the area.
        cell = np.floor(shapely.get_coordinates(shapely.centroid(self.plan[cut])) / CELL_M).astype(int)
        for key in np.unique(cell, axis=0):
            t = cut[(cell == key).all(1)]
            x0, z0 = key * CELL_M
            local = shapely.intersection(region, shapely.box(x0 - 2, z0 - 2, x0 + CELL_M + 2, z0 + CELL_M + 2))
            parts, k = shapely.get_parts(shapely.intersection(self.plan[t], local), return_index=True)
            keep = (shapely.get_type_id(parts) == shapely.GeometryType.POLYGON) & (shapely.area(parts) > 1e-5)
            pieces, j = shapely.get_parts(shapely.constrained_delaunay_triangles(parts[keep]), return_index=True)
            corners.append(shapely.get_coordinates(pieces).reshape(-1, 4, 2)[:, :3])
            source.append(t[k[keep][j]])
        c, s = np.concatenate(corners), np.concatenate(source)
        u, v = c[:, 1] - c[:, 0], c[:, 2] - c[:, 0]
        down = u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0] > 0
        c[down] = c[down][:, ::-1]
        x, z = c.reshape(-1, 2).T
        y, nrm = self.interpolate(np.repeat(s, 3), x, z)
        _, first, tri = np.unique(np.round(np.c_[x, z], 4), axis=0, return_index=True, return_inverse=True)
        tri = tri.reshape(-1, 3)
        solid = (tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 2] != tri[:, 0])
        return np.stack([x, y + lift, z], 1)[first], nrm[first], tri[solid]


class Mesh:
    """Triangles of one material: positions, normals and UVs."""

    def __init__(self):
        self.pos, self.nrm, self.uv, self.tri, self.count = [], [], [], [], 0

    def add(self, pos, nrm, tri, uv=None):
        self.pos.append(pos)
        self.nrm.append(nrm)
        self.uv.append(np.zeros((len(pos), 2)) if uv is None else uv)
        self.tri.append(tri + self.count)
        self.count += len(pos)

    def quads(self, corners, normal):
        """(n, 4, 3) corners in order around each quad, wound to face its normal."""
        c, nrm = np.array(corners, "float64").reshape(-1, 4, 3), np.array(normal, "float64").reshape(-1, 3)
        back = (np.cross(c[:, 1] - c[:, 0], c[:, 2] - c[:, 0]) * nrm).sum(1) < 0
        c[back] = c[back][:, ::-1]
        k = np.arange(len(c))[:, None] * 4
        self.add(c.reshape(-1, 3), np.repeat(nrm, 4, 0), np.concatenate([k + [0, 1, 2], k + [0, 2, 3]]))


def plaza_uv(pos, tile):
    along, across = pos[:, 0] * PLAZA[0] + pos[:, 2] * PLAZA[1], pos[:, 2] * PLAZA[0] - pos[:, 0] * PLAZA[1]
    return np.stack([along, across], 1) / tile


def extrude(mesh, ground, region, height):
    """Raised concrete over a thin plan region (curb, wall): a top following the terrain at `height`, and the sides."""
    if region.is_empty:
        return
    mesh.add(*ground.drape(region, height))
    for part in shapely.get_parts(shapely.segmentize(shapely.orient_polygons(region), 0.75)):
        for ring in (part.exterior, *part.interiors):
            p = shapely.get_coordinates(ring)
            y = ground.height(*p.T)
            a, b, ya, yb = p[:-1], p[1:], y[:-1], y[1:]
            out = np.stack([b[:, 1] - a[:, 1], np.zeros(len(a)), a[:, 0] - b[:, 0]], 1)
            at = lambda q, h: np.stack([q[:, 0], h, q[:, 1]], 1)
            quads = np.stack([at(a, ya - SINK_M), at(b, yb - SINK_M), at(b, yb + height), at(a, ya + height)], 1)
            keep = np.linalg.norm(out, axis=1) > 1e-6
            mesh.quads(quads[keep], out[keep] / np.linalg.norm(out[keep], axis=1)[:, None])


def flight(works, nosing, ground, f):
    """A flight of `count` equal steps over a four-corner ring whose first and third edges are its two ends; returns the riser. The end heights are the
    terrain's SMEAR_M beyond the flight."""
    a, b, c, d = np.asarray(f["ring"], "float64")
    run = (d - a) / np.linalg.norm(d - a)
    low, high = (float(ground.height(*p)[0]) for p in ((a + b) / 2 - SMEAR_M * run, (c + d) / 2 + SMEAR_M * run))
    if low > high:
        a, b, c, d, run, low, high = d, c, b, a, -run, high, low
    n, side = f["count"], (b - a) / np.linalg.norm(b - a)
    riser = (high - low) / n
    at = lambda p, y: [p[0], y, p[1]]
    flat = lambda v: [v[0], 0.0, v[1]]
    for k in range(n):
        p, q, r, s = (a + (d - a) * k / n, b + (c - b) * k / n, b + (c - b) * (k + 1) / n, a + (d - a) * (k + 1) / n)
        # Never under the draped paving, or the ramp the lidar saw would poke through the treads.
        edge = np.array([p, q, r, s, (p + q) / 2, (r + s) / 2])
        top = max(low + riser * (k + 1), float(ground.height(*edge.T).max())) + LIFT_M + 0.01
        base = low - SINK_M
        works.quads([[at(p, top), at(q, top), at(r, top), at(s, top)]], UP)
        works.quads([[at(p, base), at(q, base), at(q, top), at(p, top)]], flat(-run))
        works.quads([[at(p, base), at(s, base), at(s, top), at(p, top)]], flat(-side))
        works.quads([[at(q, base), at(r, base), at(r, top), at(q, top)]], flat(side))
        works.quads([[at(s, base), at(r, base), at(r, top), at(s, top)]], flat(run))
        lip = [p + 0.01 * run, q + 0.01 * run, q + (0.01 + NOSING_M) * run, p + (0.01 + NOSING_M) * run]
        nosing.quads([[at(v, top + 0.006) for v in lip]], UP)
    return riser


def dashes(line, on, off):
    starts = np.arange(0, line.length, on + off)
    return [substring(line, s, min(line.length, s + on)) for s in starts]


def shrub_points(regions, rows, rng):
    """Jittered grid points in the beds and evenly spaced ones along the grass rows."""
    pts = []
    for g in regions:
        x0, z0, x1, z1 = g.bounds
        x, z = np.meshgrid(np.arange(x0, x1, SHRUB_PITCH_M), np.arange(z0, z1, SHRUB_PITCH_M))
        p = np.c_[x.ravel(), z.ravel()] + rng.uniform(-0.35, 0.35, (x.size, 2))
        pts.append(p[shapely.contains_xy(g.buffer(-0.3), *p.T)])
    pts += [shapely.get_coordinates(shapely.line_interpolate_point(r, np.arange(0, r.length, ROW_PITCH_M))) for r in rows]
    return np.concatenate(pts)


def shrubs(mesh, ground, pts, height, rng):
    """One low six-sided mound per point: a ring on the ground, a wider ring at 55 % and a top vertex."""
    n, k = len(pts), np.arange(6)
    y = ground.height(*pts.T)
    turn = rng.uniform(0, np.pi / 3, n)[:, None] + k * np.pi / 3
    radius = np.clip(height * rng.uniform(0.7, 1.0, n), 0.2, 0.42)[:, None]
    ring = lambda r, h: np.stack([pts[:, [0]] + r * np.cos(turn), np.broadcast_to((y + h)[:, None], turn.shape), pts[:, [1]] + r * np.sin(turn)], -1)
    pos = np.concatenate([ring(radius * 0.75, np.zeros(n)), ring(radius, height * 0.55), np.stack([pts[:, 0], y + height, pts[:, 1]], 1)[:, None]], 1)
    nrm = pos - np.stack([pts[:, 0], y - 0.2 * height, pts[:, 1]], 1)[:, None]
    nrm /= np.linalg.norm(nrm, axis=2)[..., None]
    m = (k + 1) % 6
    tri = np.concatenate([np.stack([k, k + 6, m], 1), np.stack([m, k + 6, m + 6], 1), np.stack([k + 6, np.full(6, 12), m + 6], 1)])
    u = (np.r_[k % 2, k % 2, 0.5] * 0.6 + 0.2 + rng.integers(0, 8, n)[:, None]) / 8
    v = np.broadcast_to(np.r_[np.full(6, 0.05), np.full(6, 0.55), 0.95], (n, 13))
    mesh.add(pos.reshape(-1, 3), nrm.reshape(-1, 3), (tri[None] + np.arange(n)[:, None, None] * 13).reshape(-1, 3), np.stack([u, v], -1).reshape(-1, 2))


def canopy(dtm, dsm, T, pts):
    """Lidar height above ground at world plan points."""
    e, n, _ = frame.from_world(pts[:, 0], 0.0, pts[:, 1])
    gx, gy = terrain.bake_to_dtm(e, n)
    r, c = ((gy - T.f) / T.e).astype(int), ((gx - T.c) / T.a).astype(int)
    return (dsm - dtm)[r, c]


def build(layout, area, ground, ndsm):
    """{material: Mesh}, the painted [(feature, region)] and {flight id: riser}. ndsm(points) is the lidar height above ground."""
    features, meshes = layout["features"], {name: Mesh() for name in MATERIALS}
    painted = paint(features, area)
    region = {kind: shapely.union_all([g for f, g in painted if f["kind"] == kind]) for kind in SURFACES}
    for kind, g in region.items():
        if not g.is_empty:
            pos, nrm, tri = ground.drape(g, LIFT_M)
            meshes[kind].add(pos, nrm, tri, plaza_uv(pos, MATERIALS[kind][2][0]))
    curbs = [f for f in features if "curb" in f]
    if curbs:
        # A curb stands beside the road, never on it, and not where an outline is only the end of the modelled area.
        edge = shapely.union_all([shape(f).boundary for f in curbs]).buffer(CURB_W_M, join_style="mitre")
        strip = shapely.difference(edge, region["asphalt"]).intersection(area.buffer(-0.3))
        extrude(meshes["works"], ground, buildings.polygons(strip), max(f["curb"] for f in curbs))
    risers = {}
    for f in features:
        if f["kind"] == "wall":
            extrude(meshes["works"], ground, buildings.polygons(shapely.intersection(shape(f), area)), f["height"])
        elif f["kind"] in RISER_M:
            risers[f["id"]] = flight(meshes["works"], meshes["nosing"], ground, f)
        elif f["kind"] == "paint":
            line = shapely.LineString(f["line"])
            marks = dashes(line, *f["dash"]) if "dash" in f else [line]
            strip = shapely.union_all([m.buffer(f["width"] / 2, cap_style="flat") for m in marks])
            meshes[f"paint_{f['colour']}"].add(*ground.drape(buildings.polygons(shapely.intersection(strip, area)), LIFT_M + PAINT_LIFT_M))
    rng = np.random.default_rng(7)
    solid = shapely.union_all([shape(f) for f in features if f["kind"] in ("wall", *RISER_M)])
    beds = [shapely.difference(g, solid) for f, g in painted if f["kind"] == "mulch" and not g.is_empty]
    rows = [shapely.LineString(f["line"]) for f in features if f["kind"] == "row"]
    if beds or rows:
        pts = shrub_points(beds, rows, rng)
        shrubs(meshes["shrubs"], ground, pts, np.clip(ndsm(pts), *SHRUB_H_M) * rng.uniform(0.8, 1.1, len(pts)), rng)
    return {k: m for k, m in meshes.items() if m.count}, painted, risers


def iou(a, b):
    return a.intersection(b).area / a.union(b).area


def check(path, layout, area, ground, risers, osm_plan):
    """ground.glb read back against the terrain, the layout and the budget. osm_plan(ref) is an OSM way's polygon in world (x, z)."""
    data = {name.split("/")[1]: (pos.astype("float64"), tri) for name, pos, tri, _ in glb.read(path)}
    flat = {k: v for k, v in data.items() if k in SURFACES}
    pos = np.concatenate([p for p, _ in flat.values()])
    off = float(np.abs(pos[:, 1] - LIFT_M - ground.height(pos[:, 0], pos[:, 2])).max())
    faces = np.concatenate([np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])[:, 1] / 2 for p, t in flat.values()])
    outlines = [iou(shape(f), osm_plan(f["osm"])) for f in layout["features"] if "osm" in f]
    worst = float(min(outlines, default=1.0))
    triangles, size = sum(len(t) for _, t in data.values()), os.path.getsize(path)
    limit = {f["id"]: RISER_M[f["kind"]] for f in layout["features"] if f["kind"] in RISER_M}
    bad = {k: round(r, 3) for k, r in risers.items() if not limit[k][0] <= r <= limit[k][1]}
    return {
        "on_terrain": {"max_off_m": round(off, 6), "tolerance_m": HEIGHT_TOL_M, "pass": off <= HEIGHT_TOL_M},
        "tiling": {
            "surface_m2": round(float(faces.sum()), 1),
            "area_m2": round(area.area, 1),
            "tolerance": TILING_TOL,
            "pass": bool(faces.min() > -1e-6) and abs(float(faces.sum()) / area.area - 1) <= TILING_TOL,
        },
        "osm_outlines": {"features": len(outlines), "min_iou": round(worst, 3), "threshold": OSM_IOU, "pass": worst >= OSM_IOU},
        "risers": {"flights": len(risers), "out_of_range_m": bad, "range_m": RISER_M, "pass": not bad},
        "budget": {
            "nodes": len(data),
            "triangles": triangles,
            "bytes": size,
            "limit": BUDGET,
            "pass": len(data) <= BUDGET["nodes"] and triangles <= BUDGET["triangles"] and size <= BUDGET["bytes"],
        },
    }


def to_plan(g):
    """An EPSG:2952 geometry in world (x, z)."""
    return shapely.transform(g, lambda c: np.stack(frame.to_world(c[:, 0], c[:, 1], np.zeros(len(c))), 1)[:, [0, 2]])


def main(osm_path, crossval_path, hrdem_dir, out_dir):
    inputs = {**terrain.bake_inputs(osm_path, crossval_path, hrdem_dir), "ground": fetch.sha256([LAYOUT])}
    _, tpos, ttri, textras = glb.read(f"{out_dir}/terrain.glb")[0]
    if not terrain.same_inputs(textras, inputs):
        raise ValueError(f"stale {out_dir}/terrain.glb: baked from other inputs than this run; re-run make bake")
    layout, osm = json.load(open(LAYOUT)), osmgeom.load(osm_path)
    slice_area = to_plan(shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"]))
    # Under the buildings too: the carved passages and CITE's walkway show the ground inside a footprint.
    area = buildings.polygons(shapely.intersection(shapely.Polygon(layout["area"]), slice_area))
    ground = Ground(tpos, ttri, area)
    lidar = buildings.load_lidar(hrdem_dir)
    meshes, painted, risers = build(layout, area, ground, lambda pts: canopy(*lidar, pts))
    pngs, nodes = {}, []
    for name, mesh in meshes.items():
        rgb, roughness, tex = MATERIALS[name]
        if tex:
            pngs[name] = facades.png(texture(name, tex[1]))
        extras = {
            "inputs": inputs,
            "shadow": name == "shrubs",
            "estimated": True,
            "height_source": "outlines: ground.json, verified or estimated per feature; heights: lidar terrain; curbs, walls, steps and shrubs: estimated",
        }
        look = {"metallic": 0.0, "roughness": roughness, **({"texture": name} if tex else {})}
        attrs = {"normal": np.concatenate(mesh.nrm), **({"uv": np.concatenate(mesh.uv)} if tex else {})}
        nodes.append((f"ground/{name}", np.concatenate(mesh.pos), np.concatenate(mesh.tri), extras, (name, [*rgb, 1.0], look), attrs))
    path = f"{out_dir}/ground.glb"
    glb.write(path, nodes, GENERATOR, textures=pngs)
    checks = check(path, layout, area, ground, risers, lambda ref: to_plan(buildings.from_lonlat(osmgeom.way_geom(osm, ref.split("/")[1])[0])))
    plan_m2 = lambda s: round(sum(g.area for f, g in painted if status(f) == s), 1)
    with open(path, "rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    report_path = f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    report["ground"] = {
        "sources": [terrain.SOURCE, "osm", "toronto_orthophoto", "toronto_parking", "toronto_sidewalks"],
        "contents": "render-only ground around CITE; the player walks on collision.glb",
        "plan_m2": {"verified": plan_m2("verified"), "estimated": plan_m2("estimated")},
        "features": {f["id"]: {"kind": f["kind"], "plan": status(f), "evidence": f["evidence"]} for f in layout["features"]},
        "risers_m": {k: round(v, 3) for k, v in risers.items()},
        "glb": {"file": "ground.glb", "bytes": os.path.getsize(path), "sha256": sha},
        "checks": checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("ground", report["ground"]["plan_m2"], checks)
    return 0 if all(c["pass"] for c in checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
