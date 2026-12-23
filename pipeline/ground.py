"""Stage 7c, ground: paving, roads, lawns, planting beds, curbs, seat walls and steps along the K/CITE walk as render geometry, ground.glb, and the bed
shrubs as instances, shrubs.bin.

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
import os
import sys
from typing import NamedTuple

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely
from shapely.ops import substring

import buildings
import facades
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
SHRUB_PITCH_M = 1.0
ROW_PITCH_M = 0.7
SHRUB_H_M = (0.2, 0.65)
SHRUB_R_M = (0.2, 0.42)
# Ornamental grasses stand in rows, narrower than they are tall.
TUFT_R = 0.45
# Curbs drop where a mapped walkway crosses them.
CROSSING_M = 3.0
WALKWAYS = {"footway", "path", "pedestrian", "steps", "cycleway"}
# Lawn that fades out over the bare terrain around the modelled area.
FADE_M = 4.0
# Lawn does not fade up a slope steeper than this (the up component of its normal): there the lidar smears a wall.
FADE_UP = 0.8
# A tier to climb and a tier to sit on, both flights of equal steps.
RISER_M = {"steps": (0.05, 0.2), "seating": (0.25, 0.5)}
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
# surface or solid material: (linear RGB, roughness, texture (tile_m, size_px) or None)
MATERIALS = {
    "grass": ((1, 1, 1), 1.0, (9.0, 512)),
    "asphalt": ((1, 1, 1), 0.95, (3.0, 256)),
    "concrete": ((1, 1, 1), 0.9, (6.0, 512)),
    "concrete_old": ((1, 1, 1), 0.92, (6.0, 512)),
    "concrete_red": ((1, 1, 1), 0.92, (6.0, 512)),
    "pavers": ((1, 1, 1), 0.92, (1.2, 256)),
    "pavers_grey": ((1, 1, 1), 0.92, (1.2, 256)),
    "pavers_red": ((1, 1, 1), 0.92, (1.2, 256)),
    "gravel": ((1, 1, 1), 1.0, (1.5, 256)),
    "mulch": ((1, 1, 1), 1.0, (3.0, 256)),
    "paint_white": ((0.72, 0.72, 0.70), 0.8, None),
    "paint_yellow": ((0.68, 0.42, 0.05), 0.8, None),
    "paint_joint": ((0.24, 0.23, 0.21), 0.95, None),
    "works": ((0.56, 0.55, 0.52), 0.9, None),
    "nosing": ((0.06, 0.065, 0.07), 0.8, None),
    "lawn_edge": ((1, 1, 1), 1.0, (9.0, 512)),
}
SOFT = ("grass", "mulch")
SURFACES = (*SOFT, "asphalt", "concrete", "concrete_old", "concrete_red", "pavers", "pavers_grey", "pavers_red", "gravel")
SETTS = {"pavers_grey": (118, 118, 120), "pavers_red": (150, 92, 78)}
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
        # Broom-finished and weathered; the joints are layout features, because no two bays of the plaza have the same ones.
        tone = 6 * noise(rng, n, 4) + 4 * noise(rng, n, 11) + 3 * grain + 2 * ((x + y // 7) % 4 == 0)
        img = np.asarray(CONCRETE[name], float) + tone[..., None]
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
    elif name in SETTS:
        # 0.2 x 0.1 m blocks in running bond, their long side along the texture's x.
        cols, rows = 6, 12
        row = y * rows // n
        across = x * cols / n + (row % 2) / 2
        img = np.asarray(SETTS[name], float) + (rng.integers(-11, 12, (rows, cols))[row, across.astype(int) % cols] + 4 * grain)[..., None]
        img[(y * rows % n < rows) | (across % 1 < cols / n)] -= 30
    elif name == "asphalt":
        img = np.asarray((92, 92, 93), float) + (7 * noise(rng, n, 5) + 9 * grain + 16 * (rng.random((n, n)) > 0.97))[..., None]
    elif name in ("grass", "lawn_edge"):
        # Green with worn, dry patches, as the orthophoto shows the lawns in summer.
        rng = np.random.default_rng(103)
        blade = noise(rng, n, 128)
        dry = np.clip(0.35 + 0.55 * noise(rng, n, 4) + 0.35 * noise(rng, n, 11) + 0.15 * blade, 0, 1)[..., None]
        img = (1 - dry) * (92, 116, 60) + dry * (138, 134, 84) + blade[..., None] * (15, 16, 10)
    elif name == "mulch":
        chip = noise(rng, n, 64) + 0.6 * noise(rng, n, 100)
        img = np.stack([84 + 24 * chip, 62 + 19 * chip, 46 + 15 * chip], -1)
    elif name == "gravel":
        stone = noise(rng, n, 28) + 0.5 * noise(rng, n, 60)
        img = np.asarray((186, 180, 166), float) + (30 * stone)[..., None]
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


def surfaces(layout, slice_area, footprints):
    """(paved, planted) plan regions of the layout outside the buildings: what a trunk may not and may stand on."""
    painted = paint(layout["features"], modelled(layout, slice_area))
    built = shapely.union_all([footprints, *(shape(f) for f in layout["features"] if f["kind"] in ("wall", *RISER_M))])
    part = lambda soft: shapely.difference(shapely.union_all([g for f, g in painted if (f["kind"] in SOFT) == soft]), built)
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
        near = shapely.intersects(plan, area.buffer(FADE_M + 1.0))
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
    """Triangles of one material: positions, normals and UVs."""

    def __init__(self):
        self.pos, self.nrm, self.uv, self.tri, self.count = [], [], [], [], 0

    def add(self, pos, nrm, tri, uv=None):
        self.pos.append(pos)
        self.nrm.append(nrm)
        self.uv.append(np.zeros((len(pos), 2)) if uv is None else uv)
        self.tri.append(tri + self.count)
        self.count += len(pos)

    def extend(self, other):
        if other.count:
            self.add(np.concatenate(other.pos), np.concatenate(other.nrm), np.concatenate(other.tri), np.concatenate(other.uv))

    def quads(self, corners, normal):
        """(n, 4, 3) corners in order around each quad, wound to face its normal."""
        c, nrm = np.array(corners, "float64").reshape(-1, 4, 3), np.array(normal, "float64").reshape(-1, 3)
        back = (np.cross(c[:, 1] - c[:, 0], c[:, 2] - c[:, 0]) * nrm).sum(1) < 0
        c[back] = c[back][:, ::-1]
        k = np.arange(len(c))[:, None] * 4
        self.add(c.reshape(-1, 3), np.repeat(nrm, 4, 0), np.concatenate([k + [0, 1, 2], k + [0, 2, 3]]))


def plaza_uv(pos):
    """Texture coordinates in metres along and across the plaza's grid."""
    along, across = pos[:, 0] * PLAZA[0] + pos[:, 2] * PLAZA[1], pos[:, 2] * PLAZA[0] - pos[:, 0] * PLAZA[1]
    return np.stack([along, across], 1)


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


def flight(works, nosing, ramps, ground, f):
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
        nosing.quads([[at(v, top + 0.006) for v in lip]], UP)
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
    """The plan of the curbs. asphalt is the visible road region; curbs drop where a line of crossings meets them."""
    curbs = [shape(f).boundary for f in layout["features"] if "curb" in f]
    # A curb stands beside the road, never on it, and not where an outline is only the end of the modelled area.
    edge = shapely.union_all(curbs).buffer(CURB_W_M, join_style="mitre")
    strip = shapely.difference(edge, asphalt).intersection(area.buffer(-0.3)).difference(crossings.buffer(CROSSING_M / 2, cap_style="flat"))
    return buildings.polygons(strip)


def curb_height(layout):
    return max((f["curb"] for f in layout["features"] if "curb" in f), default=0.0)


def structures(layout, area, ground, asphalt, crossings):
    """Everything that stands up from the ground: the drawn concrete (works) and stair nosings, the solid mesh the player meets, and {flight id: Flight}.
    asphalt and crossings: see curb_strip."""
    features, works, nosing, solid = layout["features"], Mesh(), Mesh(), Mesh()
    extrude(works, ground, curb_strip(layout, area, asphalt, crossings), curb_height(layout))
    for f in features:
        if f["kind"] == "wall":
            extrude(works, ground, buildings.polygons(shapely.intersection(shape(f), area)), f["height"])
    flights = {}
    drawn = {"steps": Mesh(), "seating": Mesh()}
    for f in features:
        if f["kind"] in RISER_M and shapely.covers(area, shape(f)):
            flights[f["id"]] = flight(drawn[f["kind"]], nosing, solid, ground, f)
    for m in (works, drawn["seating"]):
        solid.extend(m)
    for m in drawn.values():
        works.extend(m)
    return works, nosing, solid, flights


def solids(layout, slice_area, tpos, ttri, osm):
    """The solid mesh of structures() as positions and triangles, its flights and the plan of its curbs, for collision.py."""
    area = modelled(layout, slice_area)
    asphalt = shapely.union_all([g for f, g in paint(layout["features"], area) if f["kind"] == "asphalt"])
    crossings = walkways(osm, layout, area)
    _, _, solid, flights = structures(layout, area, Ground(tpos, ttri, area), asphalt, crossings)
    curbs = curb_strip(layout, area, asphalt, crossings)
    if not solid.count:
        return np.zeros((0, 3)), np.zeros((0, 3), int), flights, curbs
    return np.concatenate(solid.pos), np.concatenate(solid.tri), flights, curbs


def blocking(layout, slice_area, step_height):
    """The plan of the walls higher than the player can step, world (x, z)."""
    walls = [shape(f) for f in layout["features"] if f["kind"] == "wall" and f["height"] > step_height]
    return shapely.intersection(shapely.union_all(walls), modelled(layout, slice_area))


def dashes(line, on, off):
    starts = np.arange(0, line.length, on + off)
    return [substring(line, s, min(line.length, s + on)) for s in starts]


def shrubs(beds, rows, clear, ndsm, rng):
    """The bed plants as (x, z, height, radius): jittered grid points in the beds and evenly spaced grasses along the rows, each kept only if its whole
    radius is inside clear, the planted ground off the walkways. ndsm(points) is the lidar height above ground."""
    x0, z0, x1, z1 = beds.bounds if not beds.is_empty else (0, 0, 0, 0)
    x, z = np.meshgrid(np.arange(x0, x1, SHRUB_PITCH_M), np.arange(z0, z1, SHRUB_PITCH_M))
    grid = np.c_[x.ravel(), z.ravel()] + rng.uniform(-0.35, 0.35, (x.size, 2))
    grid = grid[shapely.contains_xy(beds, *grid.T)]
    row = [shapely.get_coordinates(shapely.line_interpolate_point(r, np.arange(0, r.length, ROW_PITCH_M))) for r in rows]
    pts = np.concatenate([grid, *row])
    if not len(pts):
        return np.zeros((0, 4))
    height = np.clip(ndsm(pts), *SHRUB_H_M) * rng.uniform(0.8, 1.1, len(pts))
    radius = np.clip(height * rng.uniform(0.7, 1.0, len(pts)), *SHRUB_R_M)
    radius[len(grid) :] = TUFT_R * height[len(grid) :]
    keep = shapely.contains_xy(clear, *pts.T) & (shapely.distance(clear.boundary, shapely.points(pts)) >= radius)
    return np.c_[pts, height, radius][keep]


def canopy(dtm, dsm, T, pts):
    """Lidar height above ground at world plan points."""
    e, n, _ = frame.from_world(pts[:, 0], 0.0, pts[:, 1])
    gx, gy = terrain.bake_to_dtm(e, n)
    r, c = ((gy - T.f) / T.e).astype(int), ((gx - T.c) / T.a).astype(int)
    return (dsm - dtm)[r, c]


def build(layout, area, ground, ndsm, footprints=NOWHERE, crossings=NOWHERE, radius=0.0, outside=NOWHERE):
    """{material: Mesh}, the painted [(feature, region)], {flight id: Flight} and the shrubs (x, z, height, radius). Shrubs keep the player's radius off the
    crossings, the walkways; outside is the open ground around the area, which the lawn fades into."""
    features, meshes = layout["features"], {name: Mesh() for name in MATERIALS}
    painted = paint(features, area)
    region = {kind: shapely.union_all([g for f, g in painted if f["kind"] == kind]) for kind in SURFACES}
    for kind, g in region.items():
        if not g.is_empty:
            pos, nrm, tri = ground.drape(g, LIFT_M)
            meshes[kind].add(pos, nrm, tri, plaza_uv(pos))
    meshes["works"], meshes["nosing"], _, flights = structures(layout, area, ground, region["asphalt"], crossings)
    for f in features:
        if f["kind"] == "paint":
            line = shapely.LineString(f["line"])
            marks = dashes(line, *f["dash"]) if "dash" in f else [line]
            strip = shapely.union_all([m.buffer(f["width"] / 2, cap_style="flat") for m in marks])
            if f["colour"] == "joint":
                # A joint is cut in concrete: it ends where the paving does.
                strip = shapely.intersection(strip, shapely.union_all([region[k] for k in CONCRETE]))
            strip = buildings.polygons(shapely.intersection(strip, area))
            if not strip.is_empty:
                meshes[f"paint_{f['colour']}"].add(*ground.drape(strip, LIFT_M + PAINT_LIFT_M))
    edge = buildings.polygons(shapely.intersection(shapely.difference(area.buffer(FADE_M), area), outside))
    if not edge.is_empty:
        pos, nrm, tri = ground.drape(edge, LIFT_M)
        meshes["lawn_edge"].add(pos, nrm, tri[nrm[tri, 1].min(1) > FADE_UP], plaza_uv(pos))
    paved = [shapely.Polygon(g[[0, 0, -1, -1], [0, -1, -1, 0]][:, [0, 2]]) for f in flights.values() for g in f.landings]
    solid = shapely.union_all([footprints, *paved, *(shape(f) for f in features if f["kind"] in ("wall", *RISER_M))])
    beds = shapely.difference(region["mulch"], solid)
    clear = shapely.difference(shapely.union_all([region[k] for k in SOFT]), shapely.union(solid, crossings.buffer(radius)))
    rows = [shapely.LineString(f["line"]) for f in features if f["kind"] == "row"]
    plants = shrubs(beds, rows, clear, ndsm, np.random.default_rng(7))
    return {k: m for k, m in meshes.items() if m.count}, painted, flights, plants


def iou(a, b):
    return a.intersection(b).area / a.union(b).area


def check_flights(ground, flights):
    """The flights as built: every rise is the same and in RISER_M, a stair's first one from the paving drawn at its foot; the landings start level with the
    treads and end within END_M of the draped ground, which stays under each tread and landing. A seating tier's first face follows the slope along it."""
    uneven, bad, buried, ends = {}, {}, {}, {}
    for i, f in flights.items():
        rise = np.diff(f.tops[:, 1])
        if f.kind == "steps":
            rise = np.concatenate([f.tops[0, 1] - f.landings[1][0, :, 1], rise])
        lips = [g[-1, :, 1] - ground.height(g[-1, :, 0], g[-1, :, 2]) - LIFT_M for g in f.landings]
        lip = float(np.abs(np.concatenate([f.landings[0][0, :, 1] - f.tops[-1, 1], *lips])).max())
        if lip > END_M:
            ends[i] = round(lip, 3)
        if np.ptp(rise) > RISER_TOL_M:
            uneven[i] = np.round(rise, 3).tolist()
        if rise.min() < RISER_M[f.kind][0] or rise.max() > RISER_M[f.kind][1]:
            bad[i] = round(float(rise.max()), 3)
        a, b, c, d = f.corners
        t, u = np.linspace(0, 1, 33), np.linspace(0, 1, 7)
        for y, s0, s1 in zip(f.tops[:, 1], f.ends, f.ends[1:], strict=False):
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


def check(path, layout, area, ground, flights, osm_plan):
    """ground.glb read back against the terrain, the layout and the budget. osm_plan(ref) is an OSM way's polygon in world (x, z)."""
    data = {name.split("/")[1]: (pos.astype("float64"), tri) for name, pos, tri, _ in glb.read(path)}
    flat = {k: v for k, v in data.items() if k in SURFACES}
    pos = np.concatenate([p for p, _ in flat.values()])
    off = float(np.abs(pos[:, 1] - LIFT_M - ground.height(pos[:, 0], pos[:, 2])).max())
    faces = np.concatenate([np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])[:, 1] / 2 for p, t in flat.values()])
    outlines = [iou(shape(f), osm_plan(f["osm"])) for f in layout["features"] if "osm" in f]
    worst = float(min(outlines, default=1.0))
    triangles, size = sum(len(t) for _, t in data.values()), os.path.getsize(path)
    return {
        "on_terrain": {"max_off_m": round(off, 6), "tolerance_m": HEIGHT_TOL_M, "pass": off <= HEIGHT_TOL_M},
        "tiling": {
            "surface_m2": round(float(faces.sum()), 1),
            "area_m2": round(area.area, 1),
            "tolerance": TILING_TOL,
            "pass": bool(faces.min() > -1e-6) and abs(float(faces.sum()) / area.area - 1) <= TILING_TOL,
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


def main(osm_path, crossval_path, agent_path, hrdem_dir, out_dir):
    inputs = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path)
    _, tpos, ttri, textras = glb.read(f"{out_dir}/terrain.glb")[0]
    if not terrain.same_inputs(textras, inputs):
        raise ValueError(f"stale {out_dir}/terrain.glb: baked from other inputs than this run; re-run make bake")
    layout, osm, player = json.load(open(LAYOUT)), osmgeom.load(osm_path), json.load(open(agent_path))["player"]
    slice_area = to_plan(shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"]))
    # Under the buildings too: the carved passages and CITE's walkway show the ground inside a footprint.
    area = modelled(layout, slice_area)
    ground, crossings, footprints = (
        Ground(tpos, ttri, area),
        walkways(osm, layout, area),
        to_plan(shapely.union_all([g for _, g, _ in buildings.outlines(osm)])),
    )
    outside = shapely.difference(slice_area, shapely.union(footprints, to_plan(buildings.construction(osm))))
    lidar = buildings.load_lidar(hrdem_dir)
    height = lambda pts: canopy(*lidar, pts)
    meshes, painted, flights, plants = build(layout, area, ground, height, footprints, crossings, player["radius_m"], outside)
    pngs, nodes = {}, []
    for name, mesh in meshes.items():
        rgb, roughness, tex = MATERIALS[name]
        source = "grass" if name == "lawn_edge" else name
        if tex:
            pngs[source] = facades.png(texture(source, tex[1]))
        extras = {
            "inputs": inputs,
            "shadow": False,
            "estimated": True,
            "height_source": "outlines: ground.json, verified or estimated per feature; heights: lidar terrain; curbs, walls and steps: estimated",
        }
        look = {"metallic": 0.0, "roughness": roughness, "blend": name == "lawn_edge", **({"texture": source, "tile": tex[0]} if tex else {})}
        pos = np.concatenate(mesh.pos)
        attrs = {"normal": np.concatenate(mesh.nrm), **({"uv": np.concatenate(mesh.uv)} if tex else {})}
        if name == "lawn_edge":
            fade = 1 - np.clip(shapely.distance(area, shapely.points(pos[:, 0], pos[:, 2])) / FADE_M, 0, 1)
            attrs["colour"] = np.c_[np.ones((len(pos), 3)), fade]
        nodes.append((f"ground/{name}", pos, np.concatenate(mesh.tri), extras, (name, [*rgb, 1.0], look), attrs))
    path, bin_path = f"{out_dir}/ground.glb", f"{out_dir}/shrubs.bin"
    glb.write(path, nodes, GENERATOR, textures=pngs, quantize=True)
    x, z, h, r = plants.T
    instances.write(bin_path, x, ground.height(x, z) + LIFT_M, z, h, r)
    checks = check(path, layout, area, ground, flights, lambda ref: to_plan(buildings.from_lonlat(osmgeom.way_geom(osm, ref.split("/")[1])[0])))
    shrub_checks = check_shrubs(instances.read(bin_path), painted, ground, crossings, player["radius_m"])
    plan_m2 = lambda s: round(sum(g.area for f, g in painted if status(f) == s), 1)
    file = lambda p: {"file": os.path.basename(p), "bytes": os.path.getsize(p), "sha256": fetch.sha256([p])}
    report_path = f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    report["ground"] = {
        "sources": [terrain.SOURCE, "osm", "toronto_orthophoto", "toronto_parking", "toronto_sidewalks"],
        "contents": "render-only ground along the K/CITE walk; its curbs, walls, seating and stair ramps are also in collision.glb",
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
        "record": "little-endian float32 x, y, z, height, radius (world frame; y is the plant's base on ground.glb)",
        "bin": file(bin_path),
        "checks": shrub_checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("ground", report["ground"]["plan_m2"], checks, "shrubs", len(plants), shrub_checks)
    return 0 if all(c["pass"] for c in (*checks.values(), *shrub_checks.values())) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
