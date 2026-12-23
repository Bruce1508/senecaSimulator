"""Stage 7c, ground: paving, roads, lawns, planting beds, curbs, walls, steps and markings of the whole slice as render geometry, ground.glb, and the bed
plants as instances, shrubs.bin.

python -I ground.py <campus.osm> <crossval.json> <agent.json> <hrdem_dir> <out_dir>

Reads terrain.glb from out_dir and ground.json, the plan layout in world metres (x east, z south). Surfaces are painted in the file's order (a later
feature covers an earlier one), so they never overlap, and each is clipped against the terrain triangles: every surface vertex keeps the lidar height
plus LIFT_M. The player walks on collision.glb, which takes its curbs, walls, seating tiers and stair ramps from structures() here.

A plan outline is verified when two or more sources in the feature's `evidence` show it, and estimated when one does. The sources can share an origin: OSM
is often traced from aerial photos, so osm with ortho is agreement, not independent proof. Curb, wall, step and shrub sizes are always estimates.
Textures are generated here, deterministically; no photograph is stored.
The checks read both files back: heights against the terrain, the surfaces tiling the area once, OSM-linked outlines against the OSM file, step risers,
the shrubs clear of paving and of the mapped walkways, and the budget. The result is merged into <out_dir>/bake_report.json; a failed check exits 1.
"""

import json
import math
import os
import sys
from typing import NamedTuple

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely
from shapely.affinity import translate
from shapely.ops import substring

import buildings
import fetch
import frame
import glb
import instances
import osmgeom
import terrain

LAYOUT = terrain.GROUND_PLAN
GENERATOR = "seneca-simulator pipeline/ground.py"
LIFT_M = 0.03
PAINT_LIFT_M = 0.012
CELL_M = 10.0
CURB_W_M = 0.15
SINK_M = 0.25
NOSING_M = 0.06
ROW_PITCH_M = 0.7
# Curbs drop where a mapped walkway crosses them.
CROSSING_M = 3.0
WALKWAYS = {"footway", "path", "pedestrian", "steps", "cycleway"}
# A tier to climb and a tier to sit on, both flights of equal steps.
RISER_M = {"steps": (0.05, 0.2), "stair": (0.05, 0.2), "seating": (0.25, 0.5)}
# A free stair's side walls: this wide, inside its width.
CHEEK_W_M = 0.3
RISER_TOL_M = 0.001
LANDING_STEP_M = 0.25
LANDING_MIN_M = 0.5
LAP_M = 0.02
# A lip lower than the lowest riser.
END_M = 0.05
# The 1 m lidar grid smears a flight into a ramp that runs this far past both ends.
SMEAR_M = 1.0
# The steepest ramp from the ground up to a flight, under the player's slope limit.
APRON_DEG = 35.0
HEIGHT_TOL_M = 0.005
TILING_TOL = 0.002
OSM_IOU = 0.95
BUDGET = {"nodes": 16, "triangles": 200_000, "bytes": 5_000_000}
UP = np.array([0.0, 1.0, 0.0])
NOWHERE = shapely.Polygon()
# The plaza's joints run along CITE's south wall.
PLAZA = np.array([0.9566, -0.2915])
# material: (roughness, texture (tile_m, size_px) or None). One material is one draw call; its kinds differ by vertex colour.
MATERIALS = {
    "grass": (1.0, (9.0, 512)),
    "meadow": (1.0, (7.0, 512)),
    "mulch": (1.0, (3.0, 256)),
    "asphalt": (0.95, (3.0, 256)),
    "concrete": (0.9, (6.0, 512)),
    "pavers": (0.92, (1.2, 256)),
    "setts": (0.92, (1.2, 256)),
    "gravel": (1.0, (1.5, 256)),
    "works": (0.9, None),
}
SETT, CONCRETE, STONE = (205, 188, 160), (190, 188, 181), (206, 202, 194)
# surface kind: (its material, the sRGB colour it has when the material's texture has the second one), painted as vertex colour.
KINDS = {
    "grass": ("grass", None, None),
    "meadow": ("meadow", None, None),
    "mulch": ("mulch", None, None),
    "asphalt": ("asphalt", None, None),
    "asphalt_new": ("asphalt", (68, 68, 70), (92, 92, 93)),
    "concrete": ("concrete", CONCRETE, CONCRETE),
    "concrete_old": ("concrete", (171, 161, 146), CONCRETE),
    "concrete_red": ("concrete", (168, 104, 90), CONCRETE),
    "pavers": ("pavers", None, None),
    "pavers_grey": ("setts", (118, 118, 120), SETT),
    "pavers_red": ("setts", (150, 92, 78), SETT),
    "pavers_tan": ("setts", SETT, SETT),
    "gravel": ("gravel", (186, 180, 166), STONE),
    "crushed": ("gravel", STONE, STONE),
    "soil": ("gravel", (166, 142, 112), STONE),
}
SOFT = ("grass", "meadow", "mulch")
ASPHALT = ("asphalt", "asphalt_new")
SLABS = ("concrete", "concrete_old", "concrete_red")
# Linear colours of the works node: poured concrete, stair nosings and the layout's paint.
WORKS, NOSING = (0.56, 0.55, 0.52), (0.06, 0.065, 0.07)
PAINT = {
    "white": (0.72, 0.72, 0.70),
    "yellow": (0.68, 0.42, 0.05),
    "stall": (0.66, 0.58, 0.36),
    "joint": (0.24, 0.23, 0.21),
    "tar": (0.045, 0.045, 0.05),
    "iron": (0.09, 0.085, 0.08),
    "tactile": (0.36, 0.13, 0.08),
    "timber": (0.42, 0.30, 0.18),
}
JOINT_W_M = 0.03
# Marks this narrow are ribbons that follow the ground within RIBBON_M, which PAINT_LIFT_M clears.
RIBBON_W_M, RIBBON_M = 0.2, 0.009
# Ground this far behind the solid walls of a building is not drawn.
INSIDE_M = 0.5
TACTILE_M = 0.4
# A retaining wall's coping stands this wide at its edge; the ground behind it is level with the highest ground there.
COPING_M = 0.3
# A low wall's top follows the mean of the ground over this length.
CROWN_M = 4.0
# Structures that replace the lidar's smeared ground under them.
BUILT = ("retaining", "slab", "stair")
# A tall wall is cast in panels this long, with a dark joint this wide between them.
PANEL_M, JOINT_M, PANEL_JOINT = 2.4, 0.03, (0.16, 0.155, 0.145)
# planting: [(plant, height range m, radius as a share of the height)], in drifts of DRIFT_M; its names are the runtime's plant kinds.
PLANTING = {
    "mixed": [("spirea", (0.45, 0.75), 0.62), ("fountain_grass", (0.5, 0.8), 0.55), ("coneflower", (0.45, 0.75), 0.4), ("juniper", (0.3, 0.5), 1.0)],
    "native": [("dogwood", (0.8, 1.3), 0.5), ("coneflower", (0.5, 0.8), 0.4), ("feather_grass", (0.8, 1.3), 0.3), ("spirea", (0.45, 0.75), 0.62)],
    "thicket": [("sumac", (1.3, 2.3), 0.42), ("dogwood", (0.9, 1.5), 0.5), ("juniper", (0.35, 0.55), 1.0)],
    "low": [("groundcover", (0.12, 0.22), 1.6), ("juniper", (0.3, 0.45), 1.0), ("coneflower", (0.4, 0.6), 0.4)],
    "hedge": [("juniper", (0.7, 1.0), 0.6)],
    # Knee-high and closed: what holds a slope too steep for a lawn.
    "bank": [("dogwood", (0.6, 0.9), 0.5), ("spirea", (0.5, 0.75), 0.62), ("juniper", (0.35, 0.55), 1.0)],
    "swale": [("cattail", (1.2, 1.9), 0.18)],
    "row": [("feather_grass", (0.9, 1.35), 0.3)],
}
PLANTS = sorted({p for mix in PLANTING.values() for p, *_ in mix})
BED_MIX = ("mixed", "native", "low")
DRIFT_M = 5.0
# Plant spacing as a share of the plant's width.
SPACING = 1.25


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
    rng = np.random.default_rng([*MATERIALS].index(name) + 101)
    y, x = np.mgrid[0:n, 0:n]
    grain = rng.integers(-1, 2, (n, n))
    if name == "concrete":
        # Broom-finished and weathered; the joints are layout features, because no two bays of the plaza have the same ones.
        tone = 6 * noise(rng, n, 4) + 4 * noise(rng, n, 11) + 3 * grain + 2 * ((x + y // 7) % 4 == 0)
        img = np.asarray(CONCRETE, float) + tone[..., None]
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
    elif name == "setts":
        # 0.2 x 0.1 m blocks in running bond, their long side along the texture's x.
        cols, rows = 6, 12
        row = y * rows // n
        across = x * cols / n + (row % 2) / 2
        img = np.asarray(SETT, float) + (rng.integers(-11, 12, (rows, cols))[row, across.astype(int) % cols] + 4 * grain)[..., None]
        img[(y * rows % n < rows) | (across % 1 < cols / n)] -= 30
    elif name == "asphalt":
        img = np.asarray((92, 92, 93), float) + (7 * noise(rng, n, 5) + 9 * grain + 16 * (rng.random((n, n)) > 0.97))[..., None]
    elif name in ("grass", "meadow"):
        # Green with worn, dry patches, as the orthophoto shows the lawns; the uncut meadow is mostly straw.
        blade, base = noise(rng, n, 128), 0.3 if name == "grass" else 0.62
        dry = np.clip(base + 0.5 * noise(rng, n, 4) + 0.35 * noise(rng, n, 11) + 0.15 * blade, 0, 1)[..., None]
        green, straw = ((84, 110, 52), (134, 132, 80)) if name == "grass" else ((86, 100, 50), (158, 140, 92))
        img = (1 - dry) * green + dry * straw + blade[..., None] * (17, 18, 11)
    elif name == "mulch":
        chip = noise(rng, n, 64) + 0.6 * noise(rng, n, 100)
        img = np.stack([84 + 24 * chip, 62 + 19 * chip, 46 + 15 * chip], -1)
    elif name == "gravel":
        stone = noise(rng, n, 28) + 0.5 * noise(rng, n, 60)
        img = np.asarray(STONE, float) - 12 + (30 * stone)[..., None]
    else:
        raise ValueError(f"no generator for texture {name}")
    # Steps of 4 levels keep the noise compressible (PNG size) and are below what the eye sees on a lit ground.
    return np.clip(np.rint(img / 4) * 4, 0, 255).astype("uint8")


def dashes(line, on, off):
    starts = np.arange(0, line.length, on + off)
    return [substring(line, s, min(line.length, s + on)) for s in starts]


def repeated(f, g):
    """`repeat`, [[n, dx, dz], ...], copies g n times that far apart, each entry copying the result of the one before."""
    for n, dx, dz in f.get("repeat", []):
        g = shapely.union_all([translate(g, k * dx, k * dz) for k in range(n)])
    return g


def centreline(f):
    """A line feature's line, cut into `dash` (on, off) and repeated."""
    line = shapely.LineString(f["line"])
    return repeated(f, shapely.union_all(dashes(line, *f["dash"])) if "dash" in f else line)


def shape(f):
    """A feature's plan shape: its ring (with holes), or its line widened to `width`; repeated."""
    if f["kind"] == "retaining":
        toe, top = retaining_edges(f)
        return shapely.Polygon(np.concatenate([toe, top[::-1]]))
    if "ring" in f:
        ring = shapely.Polygon(f["ring"], f.get("holes"))
        if not ring.is_valid:
            raise ValueError(f"ground.json {f['id']}: {shapely.is_valid_reason(ring)}")
        return repeated(f, ring)
    lines = shapely.get_parts(centreline(f)) if "dash" in f or "repeat" in f else [centreline(f)]
    return shapely.union_all([m.buffer(f["width"] / 2, cap_style="flat", join_style="round", quad_segs=3) for m in lines])


def retaining_edges(f):
    """The plan of a retaining wall's foot, the line, and of the edge of the upper ground `width` to its right, corner for corner."""
    p = np.asarray(f["line"], "float64")
    d = np.diff(p, axis=0)
    right = np.stack([-d[:, 1], d[:, 0]], 1) / np.linalg.norm(d, axis=1)[:, None]
    before, after = np.concatenate([right[:1], right]), np.concatenate([right, right[-1:]])
    mitre = (before + after) / (1 + (before * after).sum(1))[:, None]
    return p, p + mitre * f["width"]


def replaces(f, area):
    """Whether f is built in place of the terrain under it: one that crosses the edge of the area is not built, and the terrain stays."""
    return f["kind"] in BUILT and shapely.covers(area, shape(f))


def footing(layout, area):
    """The plan under the structures that replace the terrain: no ground is drawn or walked there."""
    return shapely.union_all([shape(f) for f in layout["features"] if replaces(f, area)])


def cut(pos, tri, hole):
    """The terrain triangles without the hole (world x, z): positions and triangles, those the hole's edge crosses clipped to it."""
    if hole.is_empty:
        return pos, tri
    g = Ground(pos, tri, hole.buffer(2.0))
    outside = np.ones(len(tri), bool)
    outside[np.flatnonzero(shapely.intersects(shapely.polygons(pos[tri].astype("float64")[:, :, [0, 2]]), hole))] = False
    rest, _, edge = g.drape(shapely.difference(shapely.union_all(g.plan[shapely.intersects(g.plan, hole)]), hole), 0.0)
    return np.concatenate([pos, rest.astype(pos.dtype)]), np.concatenate([tri[outside], (edge + len(pos)).astype(tri.dtype)])


def status(f):
    return "verified" if len(f["evidence"]) >= 2 else "estimated"


def paint(features, area):
    """[(feature, visible region)] of the surface features: each one minus everything painted after it. Lawn is the canvas under them all."""
    canvas = {"id": "lawn", "kind": "grass", "evidence": ["ortho"]}
    out, covered = [], shapely.Polygon()
    for f in reversed([canvas, *(f for f in features if f["kind"] in KINDS)]):
        g = area if f is canvas else buildings.polygons(shapely.intersection(shape(f), area))
        out.append((f, buildings.polygons(shapely.difference(g, covered))))
        covered = shapely.union(covered, g)
    return out[::-1]


def surfaces(layout, slice_area, footprints):
    """(paved, planted) plan regions of the layout outside the buildings: what a trunk may not and may stand on."""
    painted = paint(layout["features"], modelled(layout, slice_area))
    built = shapely.union_all([footprints, *(shape(f) for f in layout["features"] if f["kind"] in ("wall", *BUILT, *RISER_M))])
    rooted = {*SOFT, "soil"}
    part = lambda soft: shapely.difference(shapely.union_all([g for f, g in painted if (f["kind"] in rooted) == soft]), built)
    return part(False), part(True)


def modelled(layout, slice_area):
    """The layout's area inside the slice, world (x, z)."""
    return buildings.polygons(shapely.intersection(shapely.Polygon(layout["area"]), slice_area))


def walkways(osm, layout, area):
    """The centrelines of OSM's public walkways and the layout's walk inside area, world (x, z)."""
    lines = [osmgeom.way_geom(osm, i)[0] for i, (_, t) in osm.ways.items() if t.get("highway") in WALKWAYS and osmgeom.is_public_pedestrian(t)]
    plan = [to_plan(buildings.from_lonlat(g)) for g in lines if g is not None]
    walk = [shapely.LineString(layout["walk"]["line"])]
    return shapely.intersection(shapely.union_all([*walk, *(g if g.geom_type == "LineString" else g.exterior for g in plan)]), area)


class Ground:
    """The terrain triangles under an area: heights, smooth normals, and draping of plan regions onto them."""

    def __init__(self, pos, tri, area):
        v = pos.astype("float64")
        plan = shapely.polygons(v[tri][:, :, [0, 2]])
        near = shapely.intersects(plan, area.buffer(1.0))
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
        # On the file's grid before the heights are taken, so a stored vertex is on the terrain; a sliver the grid flattens or flips is dropped.
        c = np.round(c / glb.GRID_M[0]) * glb.GRID_M[0]
        u, v = c[:, 1] - c[:, 0], c[:, 2] - c[:, 0]
        keep = u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0] < -1e-9
        x, z = c[keep].reshape(-1, 2).T
        nrm = self.interpolate(np.repeat(s[keep], 3), x, z)[1]
        _, first, tri = np.unique(np.round(np.c_[x, z], 4), axis=0, return_index=True, return_inverse=True)
        x, z, nrm = x[first], z[first], nrm[first]
        tri = tri.reshape(-1, 3)
        solid = (tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 2] != tri[:, 0])
        return np.stack([x, self.height(x, z) + lift, z], 1), nrm, tri[solid]


class Mesh:
    """Triangles of one material: positions, normals, texture coordinates and linear colours."""

    def __init__(self):
        self.pos, self.nrm, self.uv, self.rgb, self.tri, self.count = [], [], [], [], [], 0

    def add(self, pos, nrm, tri, uv=None, rgb=(1.0, 1.0, 1.0)):
        self.pos.append(pos)
        self.nrm.append(nrm)
        self.uv.append(np.zeros((len(pos), 2)) if uv is None else uv)
        self.rgb.append(np.broadcast_to(np.asarray(rgb, "float64"), (len(pos), 3)))
        self.tri.append(tri + self.count)
        self.count += len(pos)

    def extend(self, other):
        if other.count:
            self.add(*(np.concatenate(v) for v in (other.pos, other.nrm, other.tri, other.uv, other.rgb)))

    def quads(self, corners, normal, rgb=WORKS):
        """(n, 4, 3) corners in order around each quad, wound to face its normal."""
        c, nrm = np.array(corners, "float64").reshape(-1, 4, 3), np.array(normal, "float64").reshape(-1, 3)
        back = (np.cross(c[:, 1] - c[:, 0], c[:, 2] - c[:, 0]) * nrm).sum(1) < 0
        c[back] = c[back][:, ::-1]
        k = np.arange(len(c))[:, None] * 4
        self.add(c.reshape(-1, 3), np.repeat(nrm, 4, 0), np.concatenate([k + [0, 1, 2], k + [0, 2, 3]]), rgb=rgb)

    def block(self, ring, base, top, rgb=WORKS):
        """A closed convex prism over the plan ring; base and top are heights, one for each corner or one for all."""
        p = np.asarray(ring, "float64")
        if shapely.LinearRing(p).is_ccw:
            p, base, top = p[::-1], np.broadcast_to(base, len(p))[::-1], np.broadcast_to(top, len(p))[::-1]
        low, high = (np.stack([p[:, 0], np.broadcast_to(h, len(p)), p[:, 1]], 1) for h in (base, top))
        fan = np.stack([np.zeros(len(p) - 2, int), np.arange(1, len(p) - 1), np.arange(2, len(p))], 1)
        up = np.cross(high[2] - high[0], high[1] - high[0])
        up *= np.sign(up[1]) / np.linalg.norm(up)
        facing = np.cross(high[fan[0, 1]] - high[0], high[fan[0, 2]] - high[0])[1] > 0
        self.add(high, np.tile(up, (len(p), 1)), fan if facing else fan[:, ::-1], rgb=rgb)
        i, j = np.arange(len(p)), np.roll(np.arange(len(p)), -1)
        d = p[j] - p[i]
        middle = p.mean(0)
        out = np.stack([d[:, 1], np.zeros(len(p)), -d[:, 0]], 1) / np.linalg.norm(d, axis=1)[:, None]
        out *= np.sign((out[:, [0, 2]] * ((p[i] + p[j]) / 2 - middle)).sum(1))[:, None]
        self.quads(np.stack([low[i], low[j], high[j], high[i]], 1), out, rgb)


def plaza_uv(pos):
    """Texture coordinates in metres along and across the plaza's grid."""
    along, across = pos[:, 0] * PLAZA[0] + pos[:, 2] * PLAZA[1], pos[:, 2] * PLAZA[0] - pos[:, 0] * PLAZA[1]
    return np.stack([along, across], 1)


def extrude(mesh, ground, region, height, rgb=WORKS):
    """Raised concrete over a thin plan region (curb): a top following the terrain at `height`, and the sides."""
    if region.is_empty:
        return
    mesh.add(*ground.drape(region, height), rgb=rgb)
    for part in shapely.get_parts(shapely.segmentize(shapely.orient_polygons(region), 1.0)):
        for ring in (part.exterior, *part.interiors):
            p = shapely.get_coordinates(ring)
            y = ground.height(*p.T)
            a, b, ya, yb = p[:-1], p[1:], y[:-1], y[1:]
            out = np.stack([b[:, 1] - a[:, 1], np.zeros(len(a)), a[:, 0] - b[:, 0]], 1)
            at = lambda q, h: np.stack([q[:, 0], h, q[:, 1]], 1)
            quads = np.stack([at(a, ya - SINK_M), at(b, yb - SINK_M), at(b, yb + height), at(a, ya + height)], 1)
            keep = np.linalg.norm(out, axis=1) > 1e-6
            mesh.quads(quads[keep], out[keep] / np.linalg.norm(out[keep], axis=1)[:, None], rgb)


def apron(ground, p, q, out, top):
    """Where the ramp beyond the end p-q of a flight meets the ground going `out`: (distance, height). The height is under the lowest ground across the
    width, so the ramp comes out of a cross slope and never starts above it."""
    for dist in np.arange(SMEAR_M, 4 * SMEAR_M, 0.25):
        foot = float(ground.height(*(p + out * dist + (q - p) * np.linspace(0, 1, 9)[:, None]).T).min()) - 0.01
        if top - foot <= dist * np.tan(np.radians(APRON_DEG)):
            return dist, foot
    raise ValueError(f"the ground stays too far under a flight ending at {p.round(2).tolist()} to walk up to it")


def landing(ground, p, q, r, s, level):
    """Paving between a level stair edge p-q and the ground along r-s, as a grid (rows out from the stair, points across, xyz). It never dips under the
    ground between them, so a flight on a cross slope ends flush on every side."""
    t = np.linspace(0, 1, 2 + int(np.linalg.norm(q - p) / LANDING_STEP_M))[None, :, None]
    u = np.linspace(0, 1, 2 + int(np.linalg.norm(r - p) / LANDING_STEP_M))[:, None, None]
    near, far = p + (q - p) * t, r + (s - r) * t
    xz = near + (far - near) * u
    under = lambda v: ground.height(*v.reshape(-1, 2).T).reshape(v.shape[:2]) + LIFT_M + 0.01
    y = level + (under(far) - level) * u[..., 0]
    y[1:] = np.maximum(y, under(xz))[1:]
    # The ground can still bulge through the middle of a cell: raise both ends of the diagonal it crosses, or only the outer one next to the level stair.
    lift = np.zeros_like(y)
    for near_t, far_t in ((slice(None, -1), slice(1, None)), (slice(1, None), slice(None, -1))):
        over = under((xz[:-1, near_t] + xz[1:, far_t]) / 2) - (y[:-1, near_t] + y[1:, far_t]) / 2
        over[0] *= 2
        lift[1:, far_t] = np.maximum(lift[1:, far_t], over)
        lift[1:-1, near_t] = np.maximum(lift[1:-1, near_t], over[1:])
    return np.stack([xz[..., 0], y + lift, xz[..., 1]], 2)


def lay(mesh, grid, sink=0.0):
    """Adds a landing to mesh with its sides closed, its far edge `sink` lower."""
    g = grid - np.linspace(0, sink, len(grid))[:, None, None] * UP
    a, b, c, d = g[:-1, :-1].reshape(-1, 3), g[:-1, 1:].reshape(-1, 3), g[1:, 1:].reshape(-1, 3), g[1:, :-1].reshape(-1, 3)
    up = np.cross(b - a, d - a)
    up *= np.sign(up[:, 1:2])
    mesh.quads(np.stack([a, b, c, d], 1), up / np.linalg.norm(up, axis=1)[:, None])
    side = (g[0, -1] - g[0, 0]) / np.linalg.norm(g[0, -1] - g[0, 0])
    base = g[..., 1].min() - SINK_M
    for edge, out in ((g[:, 0], -side), (g[:, -1], side)):
        foot = edge * [1, 0, 1] + [0, base, 0]
        mesh.quads(np.stack([edge[:-1], edge[1:], foot[1:], foot[:-1]], 1), np.tile(out, (len(edge) - 1, 1)))


class Flight(NamedTuple):
    """A built flight: kind, a world point on each tread, the plan corners from the low end, where each tread starts and the last one ends as a share of
    its run, and its landings: at the top, then at the foot of a stair."""

    kind: str
    tops: np.ndarray
    corners: np.ndarray
    ends: np.ndarray
    landings: list


def flight(works, ramps, ground, f):
    """A flight of `count` equal risers over a four-corner ring whose first and third edges are its two ends; returns its Flight. It climbs from the
    ground at the foot to the highest ground along the top; nosings stand `tread` apart and a landing runs from the last tread to the top edge.
    ground.json puts the foot where the lidar's ramp starts, or the ground would cover the treads (check_flights). Steps are walked on a ramp from the
    ground before the flight through every nosing and down the landing, so no foot sinks into a tread and neither end is a ledge; seating tiers are solid
    as drawn, and the player's step height decides which can be climbed."""
    a, b, c, d = np.asarray(f["ring"], "float64")
    run = (d - a) / np.linalg.norm(d - a)
    edge = lambda p, q: ground.height(*(p + (q - p) * np.linspace(0, 1, 65)[:, None]).T)
    if np.median(edge(a, b)) > np.median(edge(c, d)):
        a, b, c, d, run = d, c, b, a, -run
    # A tier's face may vary with the slope along it; a stair's first riser may not, so its paving is brought up to the highest ground at the foot.
    stairs = f["kind"] == "steps"
    low, high = float(edge(a, b).max() if stairs else np.median(edge(a, b))), float(edge(c, d).max())
    n, side, length = f["count"], (b - a) / np.linalg.norm(b - a), np.linalg.norm(d - a)
    ends = f["tread"] * np.arange(n + 1)
    if length - ends[-1] < LANDING_MIN_M:
        raise ValueError(f"{f['id']}: {n} treads of {f['tread']} m leave no landing in a run of {length:.2f} m")
    riser = (high - low) / n
    at = lambda p, y: [p[0], y, p[1]]
    flat = lambda v: [v[0], 0.0, v[1]]
    tops = []
    for k in range(n):
        u, v = ends[k] / length, ends[k + 1] / length
        p, q, r, s = a + (d - a) * u, b + (c - b) * u, b + (c - b) * v, a + (d - a) * v
        top = low + riser * (k + 1) + LIFT_M + 0.01
        base = low - SINK_M
        tops.append(top)
        works.quads([[at(p, top), at(q, top), at(r, top), at(s, top)]], UP)
        works.quads([[at(p, base), at(q, base), at(q, top), at(p, top)]], flat(-run))
        works.quads([[at(p, base), at(s, base), at(s, top), at(p, top)]], flat(-side))
        works.quads([[at(q, base), at(r, base), at(r, top), at(q, top)]], flat(side))
        works.quads([[at(s, base), at(r, base), at(r, top), at(s, top)]], flat(run))
        lip = [p + 0.01 * run, q + 0.01 * run, q + (0.01 + NOSING_M) * run, p + (0.01 + NOSING_M) * run]
        works.quads([[at(v, top + 0.006) for v in lip]], UP, NOSING)
    w = ends[-1] / length
    landings = [landing(ground, a + (d - a) * w, b + (c - b) * w, d, c, tops[-1])]
    if stairs:
        landings.append(landing(ground, a, b, a - SMEAR_M * run, b - SMEAR_M * run, low + LIFT_M + 0.01))
        lay(ramps, landings[0], sink=LIFT_M + 0.02)
        base = low - SINK_M
        before, foot = apron(ground, a, b, -run, tops[0])
        # (distance along the flight, height): up from the ground, over every nosing, along the last tread and LAP_M onto the landing, over their seam.
        ramp = [(-before, foot), *zip(ends, tops, strict=False), (ends[-1] + LAP_M, tops[-1])]
        for (i, y0), (j, y1) in zip(ramp, ramp[1:], strict=False):
            p, s, q, r = a + run * i, a + run * j, b + run * i, b + run * j
            up = np.array([-(y1 - y0) * run[0], j - i, -(y1 - y0) * run[1]])
            ramps.quads([[at(p, y0), at(q, y0), at(r, y1), at(s, y1)]], up / np.linalg.norm(up))
            ramps.quads([[at(p, base), at(s, base), at(s, y1), at(p, y0)]], flat(-side))
            ramps.quads([[at(q, base), at(r, base), at(r, y1), at(q, y0)]], flat(side))
    for grid in landings:
        lay(works, grid)
    mid = [at((a + b) / 2 + run * (s + f["tread"] / 2), top) for s, top in zip(ends, tops, strict=False)]
    return Flight(f["kind"], np.array(mid), np.array([a, b, c, d]), ends / length, landings)


def curb_strip(layout, area, asphalt, crossings):
    """The plan of the curbs. asphalt is the visible road region; curbs drop where a line of crossings or a tactile plate meets
    them."""
    curbs = [shape(f).boundary for f in layout["features"] if "curb" in f]
    dropped = [shape(f) for f in layout["features"] if f.get("colour") == "tactile"]
    crossings = shapely.union(crossings.buffer(CROSSING_M / 2, cap_style="flat"), shapely.union_all(dropped).buffer(TACTILE_M))
    # A curb stands beside the road, never on it, and not where an outline is only the end of the modelled area.
    edge = shapely.union_all(curbs).buffer(CURB_W_M, join_style="mitre")
    strip = shapely.difference(edge, asphalt).intersection(area.buffer(-0.3)).difference(shapely.union(crossings, footing(layout, area)))
    return buildings.polygons(strip)


def curb_height(layout):
    return max((f["curb"] for f in layout["features"] if "curb" in f), default=0.0)


def wall(works, ground, f, area):
    """A low wall `height` over the ground along its line. Its top is cast straight: it follows the mean of the ground within CROWN_M along the wall,
    not every ripple of the lidar."""
    line = shapely.intersection(centreline(f), area)
    if line.is_empty:
        return
    s = np.arange(0, line.length, CROWN_M / 8)
    terrain = ground.height(*shapely.get_coordinates(shapely.line_interpolate_point(line, s)).T)

    def crown(p):
        near = np.abs(shapely.line_locate_point(line, shapely.points(p))[:, None] - s) <= CROWN_M / 2
        return (near * terrain).sum(1) / near.sum(1) + f["height"]

    rgb = PAINT.get(f.get("colour"), WORKS)
    at = lambda q, h: np.stack([q[:, 0], h, q[:, 1]], 1)
    for part in shapely.get_parts(shapely.segmentize(shapely.orient_polygons(buildings.polygons(shapely.intersection(shape(f), area))), 1.0)):
        c = shapely.get_coordinates(shapely.constrained_delaunay_triangles(part)).reshape(-1, 4, 2)[:, :3]
        u, v = c[:, 1] - c[:, 0], c[:, 2] - c[:, 0]
        down = u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0] > 0
        c[down] = c[down][:, ::-1]
        p = c.reshape(-1, 2)
        works.add(at(p, crown(p)), np.tile([0.0, 1.0, 0.0], (len(p), 1)), np.arange(len(p)).reshape(-1, 3), rgb=rgb)
        for ring in (part.exterior, *part.interiors):
            p = shapely.get_coordinates(ring)
            low, high = at(p, ground.height(*p.T) - SINK_M), at(p, crown(p))
            out = np.stack([p[1:, 1] - p[:-1, 1], np.zeros(len(p) - 1), p[:-1, 0] - p[1:, 0]], 1)
            works.quads(np.stack([low[:-1], low[1:], high[1:], high[:-1]], 1), out / np.linalg.norm(out, axis=1)[:, None], rgb)


def retaining(works, ground, f):
    """A wall holding the upper ground: its face stands on the line, from the ground at its foot to the ground `width` behind it, with a parapet
    `height` over that. The lidar smears such a wall into a slope over 2 m; the wall takes the slope's place."""
    toe, top = retaining_edges(f)
    for a, b, c, d in zip(toe, toe[1:], top[1:], top, strict=False):
        t = np.linspace(0, 1, 1 + math.ceil(np.linalg.norm(b - a) / PANEL_M))[:, None]
        foot, back = a + (b - a) * t, d + (c - d) * t
        coping = foot + (back - foot) * COPING_M / f["width"]
        low, high = ground.height(*foot.T) - SINK_M, ground.height(*back.T) + LIFT_M
        along = (b - a) / np.linalg.norm(b - a) * JOINT_M / 2
        out = np.array([along[1], -along[0]]) / np.linalg.norm(along) * JOINT_M / 4
        for k in range(len(t) - 1):
            pair = [k, k + 1, k + 1, k]
            for near, far, rise in ((foot, coping, f["height"]), (coping, back, 0.0)):
                works.block(np.stack([near[k], near[k + 1], far[k + 1], far[k]]), low[pair], high[pair] + rise, PAINT.get(f.get("colour"), WORKS))
            joint = np.stack([foot[k] - along + out, foot[k] + along + out, foot[k] + along, foot[k] - along])
            works.block(joint, low[k], high[k] + f["height"], PANEL_JOINT)


def stair(works, ramps, ground, f):
    """A free-standing flight along the line, `count` equal risers between its two `levels` (world y at the line's ends); walked on a ramp over its
    nosings, as flight() is. `cheek` is how far a wall along each side stands over the nosings. Returns its Flight; what it lands on is a slab or paving."""
    p, q = np.asarray(f["line"], "float64")
    y0, y1 = f["levels"]
    if y0 > y1:
        p, q, y0, y1 = q, p, y1, y0
    n, run, length = f["count"], (q - p) / np.linalg.norm(q - p), np.linalg.norm(q - p)
    side, tread, riser = np.array([-run[1], run[0]]) * f["width"] / 2, length / f["count"], (y1 - y0) / f["count"]
    strip = lambda s, t: np.array([p + run * s - side, p + run * s + side, p + run * t + side, p + run * t - side])
    base = float(ground.height(*strip(0, length).T).min()) - SINK_M
    for k in range(n):
        top = y0 + riser * (k + 1)
        works.block(strip(k * tread, (k + 1) * tread), base, top)
        works.block(strip(k * tread + 0.01, k * tread + 0.01 + NOSING_M), top, top + 0.006, NOSING)
    foot = y0 + riser
    ramps.block(strip(-tread, 0), base, np.array([y0, y0, foot, foot]))
    ramps.block(strip(0, length - tread), base, np.array([foot, foot, y1, y1]))
    ramps.block(strip(length - tread, length), base, y1)
    for edge in (-1, 1) if "cheek" in f else ():
        out, inner = side * edge, side * edge * (1 - 2 * CHEEK_W_M / f["width"])
        for mesh in (works, ramps):
            mesh.block(np.array([p + inner, p + out, q + out, q + inner]), base, np.array([foot, foot, y1, y1]) + f["cheek"])
    tops = np.array([[*(p + run * tread * (k + 0.5)), y0 + riser * (k + 1)] for k in range(n)])[:, [0, 2, 1]]
    return Flight("stair", tops, np.array([p - side, p + side, q + side, q - side]), np.arange(n + 1) / n, [])


def structures(layout, area, ground, asphalt, crossings):
    """Everything that stands up from the ground: what is drawn (works), the solid mesh the player meets, and {flight id: Flight}.
    asphalt and crossings: see curb_strip."""
    features, works, solid = layout["features"], Mesh(), Mesh()
    extrude(works, ground, curb_strip(layout, area, asphalt, crossings), curb_height(layout))
    stairs = Mesh()
    flights = {}
    for f in features:
        if f["kind"] == "wall":
            wall(works, ground, f, area)
        elif replaces(f, area):
            if f["kind"] == "retaining":
                retaining(works, ground, f)
            elif f["kind"] == "slab":
                works.block(f["ring"], float(ground.height(*np.array(f["ring"]).T).min()) - SINK_M, np.array(f["level"], "float64"))
            else:
                flights[f["id"]] = stair(stairs, solid, ground, f)
    drawn = {"steps": Mesh(), "seating": Mesh()}
    for f in features:
        if f["kind"] in drawn and shapely.covers(area, shape(f)):
            flights[f["id"]] = flight(drawn[f["kind"]], solid, ground, f)
    for m in (works, drawn["seating"]):
        solid.extend(m)
    for m in (stairs, *drawn.values()):
        works.extend(m)
    return works, solid, flights


def solids(layout, slice_area, tpos, ttri, osm):
    """The solid mesh of structures() as positions and triangles, its flights and the plan of its curbs, for collision.py."""
    area = modelled(layout, slice_area)
    asphalt = shapely.union_all([g for f, g in paint(layout["features"], area) if f["kind"] in ASPHALT])
    crossings = walkways(osm, layout, area)
    _, solid, flights = structures(layout, area, Ground(tpos, ttri, area), asphalt, crossings)
    curbs = curb_strip(layout, area, asphalt, crossings)
    if not solid.count:
        return np.zeros((0, 3)), np.zeros((0, 3), int), flights, curbs
    return np.concatenate(solid.pos), np.concatenate(solid.tri), flights, curbs


def blocking(layout, slice_area, step_height):
    """The plan of the walls higher than the player can step, world (x, z)."""
    walls = [shape(f) for f in layout["features"] if f["kind"] in ("wall", "retaining") and f["height"] > step_height]
    return shapely.intersection(shapely.union_all(walls), modelled(layout, slice_area))


def linear(rgb):
    """sRGB 0-255 as linear 0-1."""
    c = np.asarray(rgb, float) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def tint(kind):
    """The vertex colour that turns its material's texture into this surface kind."""
    _, colour, texture_colour = KINDS[kind]
    return np.ones(3) if colour is None else np.minimum(linear(colour) / linear(texture_colour), 1.0)


def joints(f, region):
    """The saw cuts of a feature's concrete: across its line every `joints` m, or for a ring a grid of `joints` [along, across, degrees]; within region."""
    if "line" in f:
        line, half = shapely.LineString(f["line"]), f["width"] / 2 + 0.1
        at = np.arange(f["joints"], line.length, f["joints"])
        p, q = (shapely.get_coordinates(shapely.line_interpolate_point(line, at + d)) for d in (-0.05, 0.05))
        n = np.stack([-(q - p)[:, 1], (q - p)[:, 0]], 1) / 0.1 * half
        cuts = shapely.linestrings(np.stack([(p + q) / 2 - n, (p + q) / 2 + n], 1)) if len(at) else []
    else:
        along, across, turn = f["joints"]
        c, r = np.asarray(f["ring"], float).mean(0), shapely.minimum_bounding_radius(shape(f)) * 2
        u = np.array([np.cos(np.radians(turn)), np.sin(np.radians(turn))])
        v = np.array([-u[1], u[0]])
        grid = lambda a, b, pitch: [shapely.LineString([c + a * k - b * r, c + a * k + b * r]) for k in np.arange(-r, r, pitch)]
        cuts = grid(u, v, along) + grid(v, u, across)
    return shapely.intersection(shapely.multilinestrings(list(cuts)), region)


def ribbons(mesh, ground, lines, width, lift, rgb):
    """Narrow marks along lines: a strip whose height follows the ground within RIBBON_M, not one cut along every terrain triangle."""
    parts = shapely.get_parts(lines)
    for part in parts[(shapely.get_type_id(parts) == shapely.GeometryType.LINESTRING) & (shapely.length(parts) > width)]:
        points = shapely.get_coordinates(part)
        for a, b in zip(points, points[1:], strict=False):
            length = np.linalg.norm(b - a)
            if length < width:
                continue
            t = np.linspace(0, 1, 2 + int(length / 0.4))
            side = np.array([-(b - a)[1], (b - a)[0]]) / length * width / 2
            p = a + (b - a) * t[:, None]
            y = np.max([ground.height(*(p + k * side).T) for k in (-1, 0, 1)], 0)
            knots = shapely.get_coordinates(shapely.simplify(shapely.LineString(np.c_[t * length, y]), RIBBON_M))[:, 0]
            q, h = a + (b - a) * knots[:, None] / length, np.interp(knots, t * length, y) + lift
            left, right = (np.stack([v[:, 0], h, v[:, 1]], 1) for v in (q - side, q + side))
            mesh.quads(np.stack([left[:-1], left[1:], right[1:], right[:-1]], 1), np.tile(UP, (len(q) - 1, 1)), rgb)


def planting(f, region, ndsm, rng):
    """The plants of one bed, reed swale or row as (x, z, height, radius, index in PLANTS). A bed's mix grows in drifts, not salt and pepper; plants are
    taller where the lidar (ndsm(points), height above ground) saw growth."""
    mix = PLANTING[f.get("plants", "row" if f["kind"] == "row" else BED_MIX[sum(map(ord, f["id"])) % len(BED_MIX)])]
    out = [np.zeros((0, 5))]
    phase = rng.uniform(0, 2 * np.pi, (len(mix), 2))
    for k, (name, (lo, hi), slim) in enumerate(mix):
        pitch = (0.8 if f.get("plants") == "bank" else SPACING) * (lo + hi) * slim
        if f["kind"] == "row":
            line = shapely.LineString(f["line"])
            pts = shapely.get_coordinates(shapely.line_interpolate_point(line, np.arange(0, line.length, ROW_PITCH_M)))
        else:
            x0, z0, x1, z1 = region.bounds
            x, z = np.meshgrid(np.arange(x0, x1 + pitch, pitch), np.arange(z0, z1 + pitch, pitch * 0.87))
            x[1::2] += pitch / 2
            pts = np.c_[x.ravel(), z.ravel()] + rng.uniform(-0.22, 0.22, (x.size, 2)) * pitch
            wave = lambda i, p: np.sin(p[:, 0] * 2 * np.pi / DRIFT_M + phase[i, 0]) + np.sin(p[:, 1] * 2 * np.pi / (DRIFT_M * 1.3) + phase[i, 1])
            pts = pts[np.argmax([wave(i, pts) for i in range(len(mix))], 0) == k]
            pts = pts[shapely.contains_xy(region, *pts.T)]
        if len(pts):
            grown = np.clip(ndsm(pts) / hi, 0, 1)
            height = (lo + (hi - lo) * (0.35 + 0.65 * grown)) * rng.uniform(0.85, 1.0, len(pts))
            out.append(np.c_[pts, height, height * slim * rng.uniform(0.85, 1.0, len(pts)), np.full(len(pts), PLANTS.index(name))])
    return np.concatenate(out)


def canopy(dtm, dsm, T, pts):
    """Lidar height above ground at world plan points."""
    e, n, _ = frame.from_world(pts[:, 0], 0.0, pts[:, 1])
    gx, gy = terrain.bake_to_dtm(e, n)
    r, c = ((gy - T.f) / T.e).astype(int), ((gx - T.c) / T.a).astype(int)
    return (dsm - dtm)[r, c]


def build(layout, area, ground, ndsm, footprints=NOWHERE, crossings=NOWHERE, radius=0.0, inside=NOWHERE):
    """{material: Mesh}, the painted [(feature, region)], {flight id: Flight} and the plants (x, z, height, radius, index in PLANTS), which keep the
    player's radius off the crossings, the walkways. inside is the plan no one can see, inside the buildings."""
    features, meshes = layout["features"], {name: Mesh() for name in MATERIALS}
    hole = shapely.union(footing(layout, area), inside)
    painted = [(f, buildings.polygons(shapely.difference(g, hole))) for f, g in paint(features, area)]
    region = {kind: shapely.union_all([g for f, g in painted if f["kind"] == kind]) for kind in KINDS}
    for kind, g in region.items():
        if not g.is_empty:
            pos, nrm, tri = ground.drape(g, LIFT_M)
            meshes[KINDS[kind][0]].add(pos, nrm, tri, plaza_uv(pos), tint(kind))
    works, _, flights = structures(layout, area, ground, shapely.union_all([region[k] for k in ASPHALT]), crossings)
    slabs = shapely.union_all([region[k] for k in SLABS])
    open_area = shapely.difference(area, hole)
    drape_lift = lambda colour: LIFT_M + PAINT_LIFT_M + 0.001 * list(PAINT).index(colour)
    for f in features:
        if f["kind"] == "paint":
            # A joint is cut in concrete: it ends where the paving does.
            within = shapely.intersection(slabs, open_area) if f["colour"] == "joint" else open_area
            if "line" in f and f["width"] <= RIBBON_W_M:
                ribbons(works, ground, shapely.intersection(centreline(f), within), f["width"], drape_lift(f["colour"]), PAINT[f["colour"]])
            else:
                strip = buildings.polygons(shapely.intersection(shape(f), within))
                if not strip.is_empty:
                    works.add(*ground.drape(strip, drape_lift(f["colour"])), rgb=PAINT[f["colour"]])
    for f, g in painted:
        if "joints" in f and not g.is_empty:
            ribbons(works, ground, joints(f, g), JOINT_W_M, drape_lift("joint"), PAINT["joint"])
    meshes["works"] = works
    paved = [shapely.Polygon(g[[0, 0, -1, -1], [0, -1, -1, 0]][:, [0, 2]]) for f in flights.values() for g in f.landings]
    solid = shapely.union_all([footprints, *paved, *(shape(f) for f in features if f["kind"] in ("wall", *RISER_M))])
    clear = shapely.difference(shapely.union_all([region[k] for k in SOFT]), shapely.union(solid, crossings.buffer(radius)))
    beds = [(f, shapely.difference(g, solid)) for f, g in painted if f["kind"] == "mulch" or "plants" in f]
    beds += [(f, shape(f)) for f in features if f["kind"] == "row"]
    rng = np.random.default_rng(7)
    plants = np.concatenate([np.zeros((0, 5)), *(planting(f, g, ndsm, rng) for f, g in beds if not g.is_empty)])
    keep = shapely.contains_xy(clear, *plants[:, :2].T) & (shapely.distance(clear.boundary, shapely.points(plants[:, :2])) >= plants[:, 3])
    return {k: m for k, m in meshes.items() if m.count}, painted, flights, plants[keep]


def iou(a, b):
    return a.intersection(b).area / a.union(b).area


def check_flights(ground, flights):
    """The flights as built: every rise is the same and in RISER_M, a stair's first one from the paving drawn at its foot; the landings start level with the
    treads and end within END_M of the draped ground, which stays under each tread and landing. A seating tier's first face follows the slope along it. A
    free stair replaces the ground under it, so only its rises are checked here; check_stairs in collision.py walks onto it at both ends."""
    uneven, bad, buried, ends = {}, {}, {}, {}
    for i, f in flights.items():
        rise = np.diff(f.tops[:, 1])
        if f.kind == "steps":
            rise = np.concatenate([f.tops[0, 1] - f.landings[1][0, :, 1], rise])
        if f.kind == "stair":
            f = f._replace(landings=[], ends=f.ends[:1])
        lips = [g[-1, :, 1] - ground.height(g[-1, :, 0], g[-1, :, 2]) - LIFT_M for g in f.landings]
        lip = float(np.abs(np.concatenate([f.landings[0][0, :, 1] - f.tops[-1, 1], *lips])).max()) if lips else 0.0
        if lip > END_M:
            ends[i] = round(lip, 3)
        if np.ptp(rise) > RISER_TOL_M:
            uneven[i] = np.round(rise, 3).tolist()
        if rise.min() < RISER_M[f.kind][0] or rise.max() > RISER_M[f.kind][1]:
            bad[i] = round(float(rise.max()), 3)
        a, b, c, d = f.corners
        t, u = np.linspace(0, 1, 33), np.linspace(0, 1, 7)
        for y, s0, s1 in zip(f.tops[:, 1], f.ends[:-1], f.ends[1:], strict=False):
            s = (s0 + (s1 - s0) * u)[:, None, None]
            p = ((a + (d - a) * s) * (1 - t[:, None]) + (b + (c - b) * s) * t[:, None]).reshape(-1, 2)
            over = float(ground.height(*p.T).max()) + LIFT_M - y
            if over > 0:
                buried[i] = max(round(over, 4), buried.get(i, 0.0))
        for g in f.landings:
            # Halfway along both diagonals of every cell: between the points landing() put above the ground.
            for m in ((g[:-1, :-1] + g[1:, 1:]) / 2, (g[:-1, 1:] + g[1:, :-1]) / 2):
                x, y, z = m.reshape(-1, 3).T
                over = float((ground.height(x, z) + LIFT_M - y).max())
                if over > 0:
                    buried[i] = max(round(over, 4), buried.get(i, 0.0))
    return {
        "flights": len(flights),
        "uneven_m": uneven,
        "out_of_range_m": bad,
        "buried_m": buried,
        "ends_m": ends,
        "range_m": RISER_M,
        "pass": not (uneven or bad or buried or ends),
    }


def check(path, layout, area, ground, flights, osm_plan, inside=NOWHERE):
    """ground.glb read back against the terrain, the layout and the budget. osm_plan(ref) is an OSM way's polygon in world (x, z)."""
    data = {name.split("/")[1]: (pos.astype("float64"), tri) for name, pos, tri, _ in glb.read(path)}
    flat = {k: v for k, v in data.items() if k in {m for m, *_ in KINDS.values()}}
    pos = np.concatenate([p for p, _ in flat.values()])
    off = float(np.abs(pos[:, 1] - LIFT_M - ground.height(pos[:, 0], pos[:, 2])).max())
    faces = np.concatenate([np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])[:, 1] / 2 for p, t in flat.values()])
    outlines = [iou(shape(f), osm_plan(f["osm"])) for f in layout["features"] if "osm" in f]
    worst = float(min(outlines, default=1.0))
    covered = shapely.difference(area, shapely.union(footing(layout, area), inside)).area
    triangles, size = sum(len(t) for _, t in data.values()), os.path.getsize(path)
    return {
        "on_terrain": {"max_off_m": round(off, 6), "tolerance_m": HEIGHT_TOL_M, "pass": off <= HEIGHT_TOL_M},
        "tiling": {
            "surface_m2": round(float(faces.sum()), 1),
            "area_m2": round(covered, 1),
            "tolerance": TILING_TOL,
            "pass": bool(faces.min() > -1e-6) and abs(float(faces.sum()) / covered - 1) <= TILING_TOL,
        },
        "osm_outlines": {"features": len(outlines), "min_iou": round(worst, 3), "threshold": OSM_IOU, "pass": worst >= OSM_IOU},
        "risers": check_flights(ground, flights),
        "budget": {
            "nodes": len(data),
            "triangles": triangles,
            "bytes": size,
            "limit": BUDGET,
            "pass": len(data) <= BUDGET["nodes"] and triangles <= BUDGET["triangles"] and size <= BUDGET["bytes"],
        },
    }


def check_shrubs(plants, painted, ground, crossings, radius):
    """shrubs.bin read back: every plant whole on planted ground and at least the player's radius from the walkways, its base on the ground surface."""
    x, z, r = (plants[:, k].astype("float64") for k in (0, 2, 4))
    p = shapely.points(x, z)
    paved = shapely.union_all([g for f, g in painted if f["kind"] not in SOFT])
    over = shapely.distance(paved, p) < r - glb.GRID_M[0] if not paved.is_empty else np.zeros(len(p), bool)
    near = shapely.distance(crossings, p) < r + radius - glb.GRID_M[0] if not crossings.is_empty else np.zeros(len(p), bool)
    off = float(np.abs(plants[:, 1] - LIFT_M - ground.height(x, z)).max()) if len(p) else 0.0
    count = {"over_paving": int(over.sum()), "in_walkway": int(near.sum())}
    return {
        "placement": count | {"plants": len(p), "walkway_clearance_m": radius, "pass": not any(count.values())},
        "on_terrain": {"max_off_m": round(off, 6), "tolerance_m": HEIGHT_TOL_M, "pass": off <= HEIGHT_TOL_M},
    }


def to_plan(g):
    """An EPSG:2952 geometry in world (x, z)."""
    return shapely.transform(g, lambda c: np.stack(frame.to_world(c[:, 0], c[:, 1], np.zeros(len(c))), 1)[:, [0, 2]])


def from_plan(g):
    """A world (x, z) geometry in EPSG:2952."""
    return shapely.transform(g, lambda c: np.stack(frame.from_world(c[:, 0], np.zeros(len(c)), c[:, 1])[:2], 1))


def main(osm_path, crossval_path, agent_path, hrdem_dir, out_dir):
    inputs = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path)
    _, tpos, ttri, textras = glb.read(f"{out_dir}/terrain.glb")[0]
    if not terrain.same_inputs(textras, inputs):
        raise ValueError(f"stale {out_dir}/terrain.glb: baked from other inputs than this run; re-run make bake")
    layout, osm, player = json.load(open(LAYOUT)), osmgeom.load(osm_path), json.load(open(agent_path))["player"]
    slice_area = to_plan(shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"]))
    area = modelled(layout, slice_area)
    ground, crossings, footprints = (
        Ground(tpos, ttri, area),
        walkways(osm, layout, area),
        to_plan(shapely.union_all([g for _, g, _ in buildings.outlines(osm)])),
    )
    # The carved passages and CITE's walkway show the ground inside a footprint; the rest of it is behind solid walls.
    envelope = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    inside = to_plan(buildings.solids(osm, envelope, json.load(open(agent_path))["passage"])[0]).buffer(-INSIDE_M)
    lidar = buildings.load_lidar(hrdem_dir)
    height = lambda pts: canopy(*lidar, pts)
    meshes, painted, flights, plants = build(layout, area, ground, height, footprints, crossings, player["radius_m"], inside)
    pngs, nodes = {}, []
    for name, mesh in meshes.items():
        roughness, tex = MATERIALS[name]
        if tex:
            pngs[name] = glb.png(texture(name, tex[1]))
        extras = {
            "inputs": inputs,
            "shadow": False,
            "estimated": True,
            "height_source": "outlines: ground.json, verified or estimated per feature; heights: lidar terrain; curbs, walls and steps: estimated",
        }
        look = {"metallic": 0.0, "roughness": roughness, **({"texture": name, "tile": tex[0]} if tex else {})}
        pos = np.concatenate(mesh.pos)
        attrs = {"normal": np.concatenate(mesh.nrm), **({"uv": np.concatenate(mesh.uv)} if tex else {})}
        rgb = np.concatenate(mesh.rgb)
        if (rgb != 1).any():
            attrs["colour"] = np.c_[rgb, np.ones(len(rgb))]
        nodes.append((f"ground/{name}", pos, np.concatenate(mesh.tri), extras, (name, [1.0, 1.0, 1.0, 1.0], look), attrs))
    path, bin_path = f"{out_dir}/ground.glb", f"{out_dir}/shrubs.bin"
    glb.write(path, nodes, GENERATOR, textures=pngs, quantize=True)
    x, z, h, r, kind = plants.T
    instances.write(bin_path, x, ground.height(x, z) + LIFT_M, z, h, r, kind)
    checks = check(path, layout, area, ground, flights, lambda ref: to_plan(buildings.from_lonlat(osmgeom.way_geom(osm, ref.split("/")[1])[0])), inside)
    shrub_checks = check_shrubs(instances.read(bin_path), painted, ground, crossings, player["radius_m"])
    plan_m2 = lambda s: round(sum(g.area for f, g in painted if status(f) == s), 1)
    file = lambda p: {"file": os.path.basename(p), "bytes": os.path.getsize(p), "sha256": fetch.sha256([p])}
    report_path = f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    report["ground"] = {
        "sources": [terrain.SOURCE, "osm", "toronto_orthophoto", "toronto_parking", "toronto_sidewalks"],
        "contents": "render-only ground of the whole slice; its curbs, walls, seating, retaining walls and stair ramps are also in collision.glb",
        "plan_m2": {"verified": plan_m2("verified"), "estimated": plan_m2("estimated")},
        "features": {f["id"]: {"kind": f["kind"], "plan": status(f), "evidence": f["evidence"]} for f in layout["features"]},
        "risers_m": {k: round(float(np.diff(f.tops[:, 1]).mean()), 3) for k, f in flights.items()},
        "glb": file(path),
        "checks": checks,
    }
    report["shrubs"] = {
        "sources": [terrain.SOURCE, "osm", "toronto_orthophoto"],
        "inputs": inputs,
        "estimated": True,
        "count": len(plants),
        "count_is": "a planting pattern inside the traced beds, not surveyed plants",
        "fields": instances.FIELDS,
        "kinds": PLANTS,
        "record": "little-endian float32 per field (world frame; y is the plant's base on ground.glb; kind is an index into kinds)",
        "bin": file(bin_path),
        "checks": shrub_checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("ground", report["ground"]["plan_m2"], checks, "shrubs", len(plants), shrub_checks)
    return 0 if all(c["pass"] for c in (*checks.values(), *shrub_checks.values())) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
