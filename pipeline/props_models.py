"""The props.glb models (props.py places them), each built from its real dimensions in metres: x to its right, y up from the ground, +z its front.

A model is a Shape: triangles with smooth normals and vertex colours per material class (MATERIALS). `level` models stand plumb and reach below the ground
under them; the others lie on its slope. Vertex colours of the class `body` are multiplied by the placed object's paint."""

import functools
import math

import numpy as np
import shapely
from shapely import affinity

from exterior import lettering, linear

# class: (metallic, roughness, base colour), as the web app's lights show them; vertex colours multiply the base colour.
MATERIALS = {
    "matte": (0.0, 0.7, (1.0, 1.0, 1.0, 1.0)),
    "metal": (0.0, 0.38, (1.0, 1.0, 1.0, 1.0)),
    "glass": (0.35, 0.08, (1.0, 1.0, 1.0, 1.0)),
    "clear": (0.1, 0.08, (1.0, 1.0, 1.0, 0.3)),
    "body": (0.0, 0.25, (1.0, 1.0, 1.0, 1.0)),
}
UP = np.array([0.0, 1.0, 0.0])
CREASE = math.cos(math.radians(38))
STEEL, GALV, DARK, BLACK, WHITE = "#acaeac", "#a5aaac", "#3a3d3f", "#1d1f20", "#e6e7e4"
RED, CONCRETE, TIMBER, RUBBER = "#c8141e", "#b7b3a9", "#8d6b4c", "#1a1b1c"
GLASS, SMOKED = "#1c2a30", "#11181c"
BURY, WHEEL_R_M = 0.35, 0.345
RAIL_M, POST_PITCH_M = 0.92, 1.4
THIN_M = 0.11


def rgba(colour):
    return linear(colour) if isinstance(colour, str) else np.asarray(colour, "float64")


def turn(yaw=0.0, pitch=0.0, roll=0.0):
    """Rotation matrix, degrees: roll about z, then pitch about x, then yaw about y."""
    a, b, c = np.radians([yaw, pitch, roll])
    y = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
    x = np.array([[1, 0, 0], [0, math.cos(b), -math.sin(b)], [0, math.sin(b), math.cos(b)]])
    z = np.array([[math.cos(c), -math.sin(c), 0], [math.sin(c), math.cos(c), 0], [0, 0, 1]])
    return y @ x @ z


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


class Shape:
    """Triangles per material class: position, normal and colour of each vertex. fixed: [(model, at, yaw)] of other models that are part of this one."""

    def __init__(self, level=False):
        self.level, self.parts, self.fixed = level, {}, []

    def add(self, m, pos, nrm, tri, colour):
        """Triangles are wound to face their vertices' normals."""
        pos, nrm, tri = np.asarray(pos, "float64"), unit(np.asarray(nrm, "float64")), np.asarray(tri, int)
        a, b, c = pos[tri[:, 0]], pos[tri[:, 1]], pos[tri[:, 2]]
        face = np.cross(b - a, c - a)
        solid = np.linalg.norm(face, axis=1) > 1e-9
        back = (face * nrm[tri].sum(1)).sum(1) < 0
        tri[back] = tri[back][:, ::-1]
        self.parts.setdefault(m, []).append((pos, nrm, tri[solid], np.broadcast_to(rgba(colour), (len(pos), 4)).copy()))
        return self

    def put(self, other, at=(0, 0, 0), yaw=0.0, pitch=0.0, roll=0.0, scale=(1, 1, 1)):
        r, s = turn(yaw, pitch, roll), np.asarray(scale, "float64")
        for m, parts in other.parts.items():
            for pos, nrm, tri, colour in parts:
                self.add(m, (pos * s) @ r.T + at, (nrm / s) @ r.T, tri.copy(), colour)
        return self

    def mesh(self, m):
        """pos, normal, tri, colour of one class."""
        count, out = 0, []
        for pos, nrm, tri, colour in self.parts[m]:
            out.append((pos, nrm, tri + count, colour))
            count += len(pos)
        return tuple(np.concatenate(v) for v in zip(*out, strict=True))

    def box(self, m, centre, size, colour, bevel=0.01, **turned):
        """A box with rounded-looking edges: bevel faces share the normals of the sides they join. Thin slats and bars keep plain edges."""
        half = np.asarray(size, "float64") / 2
        bevel = 0 if half.min() < THIN_M / 2 else min(bevel, half.min() * 0.8)
        s = np.array([[i, j, k] for i in (-1, 1) for j in (-1, 1) for k in (-1, 1)], "float64")
        pos = np.repeat(s * (half - bevel), 3, 0)
        nrm = np.tile(np.eye(3), (8, 1)) * np.repeat(s, 3, 0)
        pos += nrm * bevel
        at = lambda c, axis: 3 * int(np.flatnonzero((s == c).all(1))[0]) + axis
        tri = []
        for a in range(3):
            b, c = (a + 1) % 3, (a + 2) % 3
            corner = lambda sa, sb, sc, a=a, b=b, c=c: [v for _, v in sorted([(a, sa), (b, sb), (c, sc)])]
            for sa in (-1, 1):
                q = [at(corner(sa, i, j), a) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
                tri += [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]
                if bevel > 0:
                    for sb in (-1, 1):
                        q = [at(corner(sa, sb, -1), a), at(corner(sa, sb, 1), a), at(corner(sa, sb, 1), b), at(corner(sa, sb, -1), b)]
                        tri += [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]
        if bevel > 0:
            tri += [[3 * i, 3 * i + 1, 3 * i + 2] for i in range(8)]
        r = turn(**turned)
        return self.add(m, pos @ r.T + centre, nrm @ r.T, tri, colour)

    def lathe(self, m, profile, colour, n=16, at=(0, 0, 0), smooth=True, **turned):
        """A profile [(radius, y), ...] turned about the y axis; colour may be one per span."""
        p = np.asarray(profile, "float64")
        if tuple(p[-1] * [-1, 1])[::-1] <= tuple(p[0] * [-1, 1])[::-1]:
            raise ValueError(f"lathe profile {profile} is inside out: it must run upward, or inward if flat")
        a = np.linspace(0, 2 * np.pi, n + 1)
        ring = np.stack([np.cos(a), np.zeros(n + 1), np.sin(a)], 1)
        d = np.diff(p, axis=0)
        # An upward profile faces outward; whatever its order, a span's normal is its direction turned a quarter.
        face = unit(np.c_[d[:, 1], -d[:, 0]])
        r = turn(**turned)
        colours = colour if isinstance(colour, list) else [colour] * len(d)
        for i in range(len(d)):
            ends = []
            for _, other in ((i, i - 1), (i + 1, i + 1)):
                bend = smooth and 0 <= other < len(d) and (face[i] * face[other]).sum() > CREASE
                ends.append(unit(face[i] + face[other]) if bend else face[i])
            pos = np.concatenate([ring * p[k, 0] + UP * p[k, 1] for k in (i, i + 1)])
            nrm = np.concatenate([ring * v[0] + UP * v[1] for v in ends])
            k = np.arange(n)
            tri = np.concatenate([np.stack([k, k + 1, k + n + 2], 1), np.stack([k, k + n + 2, k + n + 1], 1)])
            self.add(m, pos @ r.T + at, nrm @ r.T, tri, colours[i])
        return self

    def post(self, m, x, z, y0, y1, r, colour, n=8, top=None):
        """An upright round post with a flat cap; top is its radius there."""
        return self.lathe(m, [(r, y0), (top or r, y1), (0, y1)], colour, n, (x, 0, z))

    def tube(self, m, points, r, colour, n=6, closed=False):
        """A round tube along a polyline."""
        p = np.asarray(points, "float64")
        step = unit(np.diff(np.vstack([p, p[:1]]) if closed else p, axis=0))
        t = unit(step + np.roll(step, 1, 0)) if closed else unit(np.vstack([step[:1], step[:-1] + step[1:], step[-1:]]))
        side = unit(np.cross(t[0], UP if abs(t[0][1]) < 0.9 else np.array([1.0, 0, 0])))
        rings, normals = [], []
        a = np.linspace(0, 2 * np.pi, n, endpoint=False)
        for q, v in zip(p, t, strict=True):
            side = unit(side - v * (side @ v))
            nrm = np.cos(a)[:, None] * side + np.sin(a)[:, None] * np.cross(v, side)
            rings.append(q + r * nrm)
            normals.append(nrm)
        k, count = np.arange(n), len(p)
        tri = []
        for i in range(count if closed else count - 1):
            u, v = i * n, ((i + 1) % count) * n
            tri += [np.stack([u + k, u + (k + 1) % n, v + (k + 1) % n], 1), np.stack([u + k, v + (k + 1) % n, v + k], 1)]
        self.add(m, np.concatenate(rings), np.concatenate(normals), np.concatenate(tri), colour)
        if not closed:
            for ring, v in ((rings[0], -t[0]), (rings[-1], t[-1])):
                self.add(m, ring, np.tile(v, (n, 1)), [[0, i, i + 1] for i in range(1, n - 1)], colour)
        return self

    def extrude(self, m, shape, z0, z1, colour, at=(0, 0, 0), side=None, back=True, walls=True, **turned):
        """A flat shape (x, y) with thickness from z0 to z1 (its front); sides turn smoothly where the outline does."""
        r = turn(**turned)
        put = lambda pos, nrm, tri, c: self.add(m, pos @ r.T + at, nrm @ r.T, tri, c)
        for part in shapely.get_parts(shape):
            part = shapely.orient_polygons(part)
            t = shapely.get_coordinates(shapely.get_parts(shapely.constrained_delaunay_triangles(part))).reshape(-1, 4, 2)[:, :3]
            flat, tri = np.unique(t.reshape(-1, 2), axis=0, return_inverse=True)
            tri = tri.reshape(-1, 3)
            for z, n in ((z1, 1.0), (z0, -1.0)) if back else ((z1, 1.0),):
                put(np.c_[flat, np.full(len(flat), z)], np.tile([0.0, 0.0, n], (len(flat), 1)), tri.copy(), colour)
            for ring in (part.exterior, *part.interiors) if walls else ():
                c = np.asarray(ring.coords)[:-1]
                step = unit(np.roll(c, -1, 0) - c)
                out = np.c_[step[:, 1], -step[:, 0]]
                bend = (out * np.roll(out, 1, 0)).sum(1) > CREASE
                mid = unit(out + np.roll(out, 1, 0))
                first, last = np.where(bend[:, None], mid, out), np.where(np.roll(bend, -1)[:, None], np.roll(mid, -1, 0), out)
                d, k = np.roll(c, -1, 0), np.arange(len(c)) * 4
                pos = np.stack([np.c_[c, np.full(len(c), z0)], np.c_[d, np.full(len(c), z0)], np.c_[d, np.full(len(c), z1)], np.c_[c, np.full(len(c), z1)]], 1)
                nrm = np.stack([first, last, last, first], 1)
                nrm = np.concatenate([nrm, np.zeros((*nrm.shape[:2], 1))], 2)
                quads = np.concatenate([np.stack([k, k + 1, k + 2], 1), np.stack([k, k + 2, k + 3], 1)])
                put(pos.reshape(-1, 3), nrm.reshape(-1, 3), quads, side or colour)
        return self

    def prism(self, m, shape, y0, y1, colour, **more):
        """A plan shape (x, z) standing from y0 to y1."""
        return self.extrude(m, affinity.scale(shape, 1, -1, origin=(0, 0)), y0, y1, colour, pitch=-90, **more)

    def patch(self, m, grid, colour, outward, lift=0.0):
        """A curved (a, b, 3) grid with smooth normals towards `outward` (a point grid or one vector)."""
        g = np.asarray(grid, "float64")
        du, dv = np.gradient(g, axis=0), np.gradient(g, axis=1)
        nrm = unit(np.cross(du, dv))
        if len(g) > 3 and np.allclose(g[0], g[-1]):
            nrm[0] = nrm[-1] = unit(nrm[0] + nrm[-1])
        nrm *= np.where((nrm * outward).sum(-1, keepdims=True) < 0, -1.0, 1.0)
        # Where a row of the grid closes to a point there is no cross product.
        nrm = np.where(np.abs(nrm).sum(-1, keepdims=True) > 0.5, nrm, unit(np.broadcast_to(outward, nrm.shape)))
        a, b = g.shape[:2]
        i = (np.arange(a - 1)[:, None] * b + np.arange(b - 1)).ravel()
        tri = np.concatenate([np.stack([i, i + 1, i + b + 1], 1), np.stack([i, i + b + 1, i + b], 1)])
        return self.add(m, (g + lift * nrm).reshape(-1, 3), nrm.reshape(-1, 3), tri, colour)


def arc(cx, cy, rx, ry, a, b, n=10):
    t = np.radians(np.linspace(a, b, n))
    return [(cx + rx * math.cos(v), cy + ry * math.sin(v)) for v in t]


def rounded(w, h, r, cx=0.0, cy=0.0):
    return shapely.box(cx - w / 2 + r, cy - h / 2 + r, cx + w / 2 - r, cy + h / 2 - r).buffer(r, quad_segs=3)


def brush(points, thick, thin, nib=0.0):
    """A stroke of a broad pen: `thick` across a vertical stroke and `thin` across a horizontal one, with ends cut square to the stroke."""
    p = np.asarray(points, "float64")
    step = unit(np.diff(p, axis=0))
    t = unit(np.vstack([step[:1], step[:-1] + step[1:], step[-1:]]))
    lean = np.abs(t[:, 1] * math.cos(nib) - t[:, 0] * math.sin(nib))
    w = (thin + (thick - thin) * lean**1.3)[:, None] / 2
    side = np.c_[-t[:, 1], t[:, 0]]
    left, right = p + side * w, p - side * w
    quads = [shapely.MultiPoint([left[i], left[i + 1], right[i + 1], right[i]]).convex_hull for i in range(len(p) - 1)]
    return shapely.union_all([*quads, *(shapely.Point(q).buffer(float(r[0]) * 0.98, quad_segs=6) for q, r in zip(p[1:-1], w[1:-1], strict=True))])


def seneca():
    """The word as the plaza letters draw it: x-height 1, baseline 0, heavy and slightly flared, each letter close to the next."""
    cut = lambda g, x0, y0, x1, y1: g.intersection(shapely.box(x0, y0, x1, y1))
    s = brush(
        [
            *arc(0.66, 1.08, 0.46, 0.32, 38, 180, 14),
            *arc(0.62, 1.0, 0.42, 0.28, 195, 258, 6),
            *arc(0.6, 0.43, 0.41, 0.3, 82, -90, 16),
            (0.4, 0.15),
            (0.1, 0.24),
        ],
        0.4,
        0.27,
    )
    s = shapely.union_all(
        [
            cut(s, 0.08, 0, 1.06, 1.5),
            shapely.Polygon([(0.86, 1.36), (1.04, 1.44), (1.04, 1.02), (0.93, 1.04)]),
            shapely.Polygon([(0.08, 0.46), (0.22, 0.38), (0.34, 0.03), (0.08, 0.1)]),
        ]
    )
    ring = lambda: brush([*arc(0.5, 0.5, 0.35, 0.4, 0, 300, 26), (0.8, 0.22)], 0.36, 0.2)
    e = shapely.union_all([ring(), shapely.box(0.3, 0.46, 0.99, 0.63)]).difference(shapely.Polygon([(0.62, 0.46), (1.1, 0.46), (1.1, 0.26), (0.7, 0.33)]))
    n = shapely.union_all(
        [
            shapely.box(0.12, 0, 0.46, 0.96),
            shapely.Polygon([(0.02, 0.96), (0.02, 0.86), (0.2, 0.8), (0.2, 0.96)]),
            brush([(0.4, 0.62), *arc(0.66, 0.6, 0.23, 0.29, 150, 0, 12), (0.89, 0.0)], 0.34, 0.22),
            shapely.box(0.04, 0, 0.54, 0.09),
            shapely.box(0.64, 0, 1.12, 0.09),
        ]
    )
    c = brush([*arc(0.52, 0.5, 0.36, 0.4, 42, 318, 26)], 0.36, 0.2).union(shapely.Polygon([(0.74, 0.9), (0.9, 0.86), (0.9, 0.58), (0.76, 0.62)]))
    a = shapely.union_all(
        [
            brush([(0.2, 0.74), *arc(0.5, 0.66, 0.26, 0.25, 130, 0, 10), (0.76, 0.12)], 0.34, 0.2),
            brush([(0.72, 0.52), *arc(0.4, 0.28, 0.22, 0.2, 100, 330, 14), (0.74, 0.3)], 0.3, 0.17),
            shapely.Polygon([(0.6, 0.0), (1.02, 0.0), (1.02, 0.1), (0.93, 0.16), (0.6, 0.2)]),
        ]
    )
    clean = lambda g: shapely.simplify(cut(g, -0.1, 0, 1.4, 1.5).buffer(0.012).buffer(-0.012), 0.009)
    return [clean(g) for g in (s, e, n, e, c, a)]


def letters():
    """The red SENECA letters: their centres are 1.32 m apart in the orthophoto, 0.85 m deep, on an 8 m plinth with a timber bench along its back."""
    m, base, xh = Shape(level=True), 0.42, 1.17
    m.box("matte", (0, (base - BURY) / 2, 0.23), (8.0, base + BURY, 0.99), CONCRETE, 0.015)
    m.box("matte", (0, (base - 0.06 - BURY) / 2, -0.495), (8.0, base - 0.06 + BURY, 0.46), CONCRETE, 0.01)
    for i in range(3):
        m.box("matte", (0, base - 0.028, -0.34 - 0.152 * i), (7.96, 0.055, 0.14), "#8a6a50", 0.006)
    for i in range(3):
        m.box("matte", (-4.0, base / 2 - 0.02, -0.34 - 0.152 * i), (0.05, base - 0.1, 0.14), "#8a6a50", 0.006)
    x = -3.12
    for g in seneca():
        g = affinity.scale(g, xh, xh, origin=(0, 0))
        x0, _, x1, _ = g.bounds
        m.extrude("matte", affinity.translate(g, x - (x0 + x1) / 2 - 0.05), -0.24, 0.6, RED, at=(0, base, 0))
        x += 1.32
    return m


def letter_k(size):
    k = shapely.union_all(
        [
            shapely.box(0, 0, 0.22, 1),
            shapely.Polygon([(0.2, 0.36), (0.58, 1), (0.84, 1), (0.36, 0.3)]),
            shapely.Polygon([(0.3, 0.6), (0.62, 0), (0.9, 0), (0.46, 0.68)]),
        ]
    )
    return affinity.scale(k, size, size, origin=(0, 0))


def pylon():
    """Building pylon: a grey aluminium pillar with a red cube bearing the building's letter, 1 m square and 3.5 m high."""
    m = Shape(level=True)
    m.box("matte", (0, (2.5 - BURY) / 2, 0), (0.96, 2.5 + BURY, 0.96), "#96999a", 0.012)
    m.box("matte", (0, 3.0, 0), (1.0, 1.0, 1.0), RED, 0.012)
    k = affinity.translate(letter_k(0.62), -0.28, -0.31)
    for yaw in (0, 90, 180, 270):
        c, s = math.cos(math.radians(yaw)), math.sin(math.radians(yaw))
        m.extrude("matte", k, 0.0, 0.012, WHITE, at=(0.5 * s, 3.0, 0.5 * c), back=False, walls=False, yaw=yaw)
    return m


def footing(m, r, top):
    m.lathe("matte", [(r, -BURY), (r, top - 0.03), (r - 0.03, top), (0, top)], CONCRETE, 10)
    m.box("matte", (0, top + 0.012, 0), (r * 1.1, 0.025, r * 1.1), GALV, 0)
    return m


def lamp_slot():
    """Plaza light column: a steel tube on a square collar whose upper part is two flat bars with a slot between, 4.2 m high."""
    m = Shape(level=True)
    m.box("matte", (0, (0.3 - BURY) / 2, 0), (0.27, 0.3 + BURY, 0.27), "#b4b7b8", 0.015)
    m.lathe("matte", [(0.085, 0.3), (0.085, 2.35), (0.062, 2.42), (0, 2.42)], "#b4b7b8", 12)
    for s in (-1, 1):
        m.box("matte", (s * 0.05, 3.25, 0), (0.024, 1.75, 0.08), "#b4b7b8", 0.005)
    m.box("matte", (0, 2.6, 0), (0.08, 0.4, 0.06), "#b4b7b8", 0.004)
    m.lathe("matte", [(0.07, 4.08), (0.07, 4.2), (0, 4.2)], "#b4b7b8", 12)
    return m


def lamp_flat():
    """Path light: a white square pole on a round concrete base with a flat LED head on one side, 4.3 m high."""
    m = footing(Shape(level=True), 0.24, 0.3)
    m.box("matte", (0, 2.3, 0), (0.12, 4.0, 0.12), WHITE, 0.01)
    m.box("matte", (0, 4.22, 0.13), (0.07, 0.07, 0.2), WHITE, 0.005)
    m.box("matte", (0, 4.25, 0.42), (0.34, 0.075, 0.46), WHITE, 0.015, pitch=6)
    m.extrude("matte", shapely.box(-0.13, -0.17, 0.13, 0.17), 0, 0.005, "#23282b", at=(0, 4.2, 0.43), back=False, walls=False, pitch=96)
    return m


def lamp_disc():
    """Older path light: a slim pole with a white disc head, 3.3 m high."""
    m = Shape(level=True)
    m.post("matte", 0, 0, -BURY, 3.0, 0.05, WHITE)
    m.lathe("matte", [(0.05, 2.9), (0.12, 3.02), (0.36, 3.12), (0.36, 3.17), (0.2, 3.26), (0, 3.29)], WHITE, 14)
    m.lathe("matte", [(0.0, 3.035), (0.24, 3.075)], "#f1ecd8", 14)
    return m


def lot_light(height, heads, colour, spread=0.45):
    m = footing(Shape(level=True), 0.3, 0.75)
    m.lathe("matte", [(0.1, 0.75), (0.062, height), (0, height)], colour, 8)
    for k in range(heads):
        head = Shape()
        head.box("matte", (0, 0, 0.18), (0.05, 0.05, 0.36), colour, 0)
        head.box("matte", (0, 0.01, spread + 0.12), (0.34, 0.1, 0.56), colour, 0.02)
        head.box("matte", (0, -0.044, spread + 0.14), (0.26, 0.012, 0.42), "#d9dad2", 0)
        m.put(head, (0, height - 0.12, 0), yaw=360 * k / heads)
    return m


def lot_tall():
    """Parking-lot light: a dark pole with two heads on a concrete base, 13 m high (its shadow is 8.1 m long)."""
    return lot_light(13.0, 2, "#33373a")


def lot_quad():
    """Drop-off light with four square heads, 7.4 m high."""
    return lot_light(7.4, 4, WHITE)


def lot_single():
    """Stall light with one head, 6.4 m high."""
    return lot_light(6.4, 1, WHITE)


def lamp_street():
    """Street light: a tapered pole with a 2 m arm and a cobra head, 8.5 m high."""
    m = Shape(level=True)
    m.lathe("matte", [(0.16, -BURY), (0.15, 0.5), (0.075, 8.0), (0, 8.0)], GALV, 8)
    m.tube("matte", [(0, 7.7, 0), (0, 8.2, 0.5), (0, 8.42, 1.2), (0, 8.5, 1.9)], 0.035, GALV)
    m.lathe("matte", [(0, -0.36), (0.12, -0.28), (0.16, 0), (0.1, 0.3), (0, 0.36)], "#c3c7c8", 8, (0, 8.5, 2.2), pitch=90, roll=0)
    m.box("matte", (0, 8.36, 2.22), (0.18, 0.03, 0.36), "#efece0", 0)
    return m


def flagpole(flag=None):
    m = Shape(level=True)
    m.lathe("matte", [(0.16, -BURY), (0.16, 0.03), (0.075, 0.1), (0.04, 10.6), (0, 10.6)], WHITE, 12)
    m.lathe("matte", [(0, 10.58), (0.07, 10.65), (0, 10.74)], "#c9b06a", 10)
    m.tube("matte", [(0.06, 1.2, 0.02), (0.05, 10.4, 0.02)], 0.006, "#d8d8d4", 3)
    if flag:
        # A light wind from the west: the cloth hangs in folds from its hoist.
        hang = lambda a, b: (0.06 + 1.62 * a, 10.35 - 0.95 * b - 0.32 * a**1.4, (0.05 + 0.11 * a) * math.sin(9 * a + 1.3 * b))
        for lo, hi, band in ((0, 0.25, flag[0]), (0.25, 0.75, flag[1]), (0.75, 1, flag[0])):
            g = np.array([[hang(a, b) for b in np.linspace(0, 1, 4)] for a in np.linspace(lo, hi, round(12 * (hi - lo)) + 1)])
            for side in (1, -1):
                m.patch("matte", g, band, np.array([0, 0, side]), 0.004)
        if len(flag) > 2:
            leaf = shapely.Polygon(
                [
                    (0, -0.5),
                    (0.04, -0.2),
                    (0.3, -0.24),
                    (0.25, -0.12),
                    (0.5, 0.1),
                    (0.42, 0.14),
                    (0.46, 0.3),
                    (0.3, 0.27),
                    (0.26, 0.34),
                    (0.12, 0.2),
                    (0.17, 0.46),
                    (0.09, 0.42),
                    (0, 0.6),
                    (-0.09, 0.42),
                    (-0.17, 0.46),
                    (-0.12, 0.2),
                    (-0.26, 0.34),
                    (-0.3, 0.27),
                    (-0.46, 0.3),
                    (-0.42, 0.14),
                    (-0.5, 0.1),
                    (-0.25, -0.12),
                    (-0.3, -0.24),
                    (-0.04, -0.2),
                ]
            )
            for side in (0, 180):
                m.extrude(
                    "matte",
                    affinity.scale(leaf, 0.6, 0.62, origin=(0, 0)),
                    0,
                    0.004,
                    flag[2],
                    at=(0.87, 9.74, 0.17 if side == 0 else -0.17),
                    back=False,
                    yaw=side,
                )
    return m


def flagpole_canada():
    """The pole that flies the Canadian flag in the orthophoto."""
    return flagpole(("#c4161c", "#f2f1ec", "#c4161c"))


def bollard():
    """Steel bollard, 0.17 m across and 1 m high."""
    m = Shape(level=True)
    return m.lathe("matte", [(0.085, -BURY), (0.085, 0.95), (0.06, 1.0), (0, 1.0)], "#a6a8a7", 10)


def bollard_dark():
    """Low black bollard light beside a path, 0.9 m high."""
    m = Shape(level=True)
    m.lathe(
        "matte",
        [(0.08, -BURY), (0.08, 0.72), (0.05, 0.72), (0.05, 0.82), (0.08, 0.82), (0.08, 0.9), (0, 0.91)],
        ["#26292b", "#26292b", "#f0ead2", "#26292b", "#26292b", "#26292b"],
        8,
    )
    return m


def bollard_yellow():
    """Yellow protective post, 1.1 m high."""
    m = Shape(level=True)
    return m.lathe("matte", [(0.08, -BURY), (0.08, 1.06), (0.05, 1.1), (0, 1.11)], "#d9a514", 12)


def signpost(height, colour=GALV):
    m = Shape(level=True)
    m.box("matte", (0, (height - BURY) / 2, 0), (0.05, height + BURY, 0.05), colour, 0)
    return m


def plate(m, w, h, y, colour, back="#9da2a4", z=0.034, shape=None):
    m.extrude("matte", affinity.translate(rounded(w, h, 0.02) if shape is None else shape, 0, y), z, z + 0.004, colour, side=back)
    return m


def wheelchair():
    """The accessible symbol in a unit square around 0."""
    ring = shapely.Point(-0.04, -0.14).buffer(0.27).difference(shapely.Point(-0.04, -0.14).buffer(0.2)).difference(shapely.box(-0.02, -0.02, 0.5, 0.5))
    bars = shapely.LineString([(-0.05, 0.24), (-0.02, -0.06), (0.2, -0.06), (0.3, -0.34)]).buffer(0.045, quad_segs=2)
    arm = shapely.LineString([(-0.04, 0.1), (0.16, 0.1)]).buffer(0.035, quad_segs=2)
    return shapely.union_all([ring, bars, arm, shapely.Point(-0.06, 0.36).buffer(0.075, quad_segs=3)])


def sign_accessible():
    """Accessible-stall sign: a blue symbol over a red-ringed permit plate, 2.1 m high."""
    m = signpost(2.1)
    plate(m, 0.3, 0.45, 1.84, "#eceeec")
    m.extrude("matte", affinity.translate(rounded(0.26, 0.26, 0.015), 0, 1.9), 0.044, 0.045, "#1d4f9e", back=False, walls=False)
    m.extrude(
        "matte", affinity.translate(affinity.scale(shapely.simplify(wheelchair(), 0.01), 0.27, 0.27, origin=(0, 0)), 0, 1.9), 0.054, 0.055, WHITE, back=False
    )
    return m


def sign_stall():
    """Reserved-stall sign, white with a red band, 1.6 m high."""
    m = signpost(1.6)
    plate(m, 0.3, 0.4, 1.38, "#eceeec")
    m.extrude("matte", affinity.translate(rounded(0.26, 0.1, 0.01), 0, 1.5), 0.044, 0.045, RED, back=False, walls=False)
    for i in range(3):
        m.extrude("matte", shapely.box(-0.1, 1.36 - 0.06 * i, 0.1, 1.375 - 0.06 * i), 0.044, 0.045, "#4a4d4f", back=False, walls=False)
    return m


def sign_large():
    """Lot sign, 0.6 x 0.75 m on a post 2.3 m high."""
    m = signpost(2.3)
    plate(m, 0.6, 0.75, 1.9, "#eceeec")
    m.extrude("matte", affinity.translate(rounded(0.54, 0.16, 0.01), 0, 2.16), 0.044, 0.045, RED, back=False, walls=False)
    for i in range(4):
        m.extrude("matte", shapely.box(-0.22, 1.94 - 0.09 * i, 0.22 - 0.08 * (i % 2), 1.965 - 0.09 * i), 0.044, 0.045, "#4a4d4f", back=False, walls=False)
    return m


def sign_round():
    """Traffic sign: a red no-entry disc on a white square, 2.3 m high."""
    m = signpost(2.3)
    plate(m, 0.6, 0.6, 1.98, "#eceeec")
    m.extrude(
        "matte", shapely.Point(0, 1.98).buffer(0.27, quad_segs=6).difference(shapely.box(-0.18, 1.94, 0.18, 2.02)), 0.044, 0.045, RED, back=False, walls=False
    )
    return m


def wayfinder():
    """Red directory pylon with white lettering, 0.75 x 2.4 m and 0.2 m thick."""
    m = Shape(level=True)
    m.box("matte", (0, (2.4 - BURY) / 2, 0), (0.75, 2.4 + BURY, 0.2), "#b5121b", 0.008)
    say = lambda text: affinity.scale(lettering(text, 0.16)[0].simplify(0.04), 0.11, 0.11, origin=(0, 0))
    stroke = lambda *lines: shapely.MultiLineString(lines).buffer(0.009, cap_style="flat", join_style="round", quad_segs=1)
    stem, top, mid = [(0.01, 0), (0.01, 0.11)], [(0.001, 0.101), (0.065, 0.101)], [(0.001, 0.057), (0.055, 0.057)]
    e, f = stroke(stem, top, mid, [(0.001, 0.009), (0.065, 0.009)]), stroke(stem, top, mid)
    g = stroke([*arc(0.045, 0.055, 0.036, 0.046, 50, 330, 9), (0.079, 0.055), (0.046, 0.055)])
    efg = shapely.union_all([e, affinity.translate(f, 0.085), affinity.translate(g, 0.165)])
    word = shapely.union_all([affinity.translate(affinity.scale(g.simplify(0.09), 0.088, 0.088, origin=(0, 0)), 0.097 * i) for i, g in enumerate(seneca())])
    lines = [(word, -0.3, 2.2), (say("ABCD"), -0.12, 1.86), (efg, -0.12, 1.51), (say("K"), -0.12, 1.16)]
    arrow = shapely.Polygon([(-0.5, 0), (0, 0.45), (0, 0.13), (0.5, 0.13), (0.5, -0.13), (0, -0.13), (0, -0.45)])
    for yaw in (0, 180):
        front = 0.1 if yaw == 0 else -0.1
        for text, x, y in lines:
            m.extrude("matte", affinity.translate(text, x, y), 0, 0.012, WHITE, at=(0, 0, front), back=False, walls=False, yaw=yaw)
        for y, angle in ((1.92, 0), (1.57, -90), (1.22, 180)):
            shape = affinity.translate(affinity.rotate(affinity.scale(arrow, 0.13, 0.11, origin=(0, 0)), angle, origin=(0, 0)), -0.24, y)
            m.extrude("matte", shape, 0, 0.012, WHITE, at=(0, 0, front), back=False, walls=False, yaw=yaw)
    return m


def along(points, spacing):
    """Points on a polyline at its ends, its bends and at most `spacing` apart between them."""
    p = np.asarray(points, "float64")
    out = [p[:1]]
    for a, b in zip(p, p[1:], strict=False):
        n = max(1, math.ceil(np.linalg.norm((b - a)[[0, 2]]) / spacing))
        out.append(a + np.linspace(0, 1, n + 1)[1:, None] * (b - a))
    return np.concatenate(out)


def handrail(points, tubes, reach=0.3):
    """The tubes of a stainless handrail over ground points (world), one at each height, with level ends that reach past the first and last post."""
    m, p = Shape(), np.asarray(points, "float64")
    level = lambda a, b: a + reach * unit((a - b) * [1, 0, 1])
    p = np.vstack([level(p[0], p[1]), p, level(p[-1], p[-2])])
    for h in tubes:
        m.tube("metal", p + [0, h, 0], 0.024, STEEL)
    return m


def rail_post():
    """Handrail post: its top is in the tube, and it is long enough to stand in any tread below."""
    return Shape(level=True).lathe("metal", [(0.021, -0.25), (0.021, RAIL_M)], STEEL, 6)


def fence(points, foot, heights):
    """Chain-link fence over ground points (world): galvanized posts and top rail with a see-through mesh panel. foot(x, z) is what the posts stand on."""
    m, p, height = Shape(), along(points, 2.4), heights[0]
    m.tube("matte", p + [0, height, 0], 0.021, GALV)
    for x, y, z in p:
        m.post("matte", x, z, foot(x, z) - 0.2, y + height + 0.04, 0.03, GALV, 8)
    for a, b in zip(p, p[1:], strict=False):
        nrm = np.cross(b - a, UP)
        for s in (1, -1):
            m.add("clear", [a, b, b + [0, height, 0], a + [0, height, 0]], np.tile(s * nrm, (4, 1)), [[0, 1, 2], [0, 2, 3]], "#8f9698")
    return m


def bench_slat():
    """Slatted bench with a back on steel legs, 1.8 m long."""
    m = Shape()
    for i in range(4):
        m.box("matte", (0, 0.45 - 0.006 * i, 0.2 - 0.115 * i), (1.8, 0.035, 0.1), TIMBER, 0.006)
    for i in range(3):
        m.box("matte", (0, 0.58 + 0.12 * i, -0.24 - 0.028 * i), (1.8, 0.1, 0.03), TIMBER, 0.006, pitch=-13)
    for x in (-0.75, 0.75):
        m.tube("matte", [(x, 0, 0.24), (x, 0.42, 0.2), (x, 0.41, -0.2), (x, 0.88, -0.33)], 0.022, DARK)
        m.tube("matte", [(x, 0.41, -0.16), (x, 0, -0.26)], 0.022, DARK)
    return m


def bench_backless():
    """Backless slatted bench, 1.9 m long."""
    m = Shape()
    for i in range(5):
        m.box("matte", (0, 0.45, 0.23 - 0.115 * i), (1.9, 0.04, 0.1), "#6f5641", 0.006)
    for x in (-0.7, 0.7):
        m.box("matte", (x, 0.215, 0), (0.06, 0.43, 0.42), DARK, 0.006)
    return m


def block_seat():
    """A concrete seat block, 2.0 x 0.8 x 0.48 m."""
    m = Shape(level=True)
    return m.box("matte", (0, (0.48 - BURY) / 2, 0), (2.0, 0.48 + BURY, 0.8), CONCRETE, 0.02)


def picnic(length=1.85):
    m = Shape()
    grey = "#7f878b"
    for i in range(5):
        m.box("matte", (0, 0.74, 0.3 - 0.15 * i), (length, 0.035, 0.135), grey, 0.006)
    for s in (-1, 1):
        for i in range(2):
            m.box("matte", (0, 0.44, s * (0.62 + 0.14 * i)), (length, 0.035, 0.125), grey, 0.006)
    for x in np.linspace(-length / 2 + 0.35, length / 2 - 0.35, 2 if length < 2.5 else 3):
        for s in (-1, 1):
            m.tube("matte", [(x, 0, s * 0.72), (x, 0.72, s * 0.22)], 0.025, DARK)
        m.tube("matte", [(x, 0.41, -0.78), (x, 0.41, 0.78)], 0.022, DARK)
    return m


def picnic_table():
    """Grey steel picnic table with two attached benches, 1.85 m long."""
    return picnic()


def picnic_long():
    """The long table of the B court, 3.4 m."""
    return picnic(3.4)


def rack_wave():
    """Red wave bicycle rack, 2.4 m long and 0.85 m high."""
    m, pts, w = Shape(level=True), [], 0.24
    for i in range(5):
        x = -1.2 + 2 * w * i
        pts += [(x, 0.0 if i == 0 else 0.3, 0)] if i == 0 else []
        pts += [(a, b, 0) for a, b in arc(x + w / 2, 0.73, w / 2, 0.12, 180, 0, 6)]
        if i < 4:
            pts += [(a, b, 0) for a, b in arc(x + 1.5 * w, 0.3, w / 2, 0.12, 180, 360, 6)]
    pts.append((pts[-1][0], 0.0, 0))
    pts[0], pts[-1] = (pts[0][0], -0.15, 0), (pts[-1][0], -0.15, 0)
    return m.tube("matte", pts, 0.03, "#b3161e")


def bicycle(frame="#2c4a63"):
    m = Shape()
    for x in (-0.52, 0.52):
        m.tube(
            "matte",
            [(x + 0.33 * math.cos(a), 0.345 + 0.33 * math.sin(a), 0) for a in np.linspace(0, 2 * np.pi, 18, endpoint=False)],
            0.017,
            RUBBER,
            5,
            closed=True,
        )
        for a in np.linspace(0, np.pi, 5, endpoint=False):
            d = 0.32 * np.array([math.cos(a), math.sin(a), 0])
            m.tube("matte", [np.array([x, 0.345, 0]) - d, np.array([x, 0.345, 0]) + d], 0.0025, GALV, 3)
        m.lathe("matte", [(0, -0.05), (0.025, -0.05), (0.025, 0.05), (0, 0.05)], GALV, 6, (x, 0.345, 0), pitch=90)
    crank, seat, head = (-0.08, 0.3, 0), (-0.22, 0.82, 0), (0.32, 0.86, 0)
    for path in ([crank, seat], [crank, head], [(-0.19, 0.74, 0), (0.31, 0.8, 0)]):
        m.tube("matte", path, 0.018, frame)
    for s in (-0.045, 0.045):
        m.tube("matte", [(-0.1, 0.3, s), (-0.52, 0.345, s), (-0.2, 0.74, s / 3)], 0.01, frame, 5)
        m.tube("matte", [(0.33, 0.78, s / 2), (0.52, 0.345, s)], 0.012, frame, 5)
    m.tube("matte", [(0.32, 0.86, 0), (0.3, 0.98, 0)], 0.014, DARK)
    m.tube("matte", [(0.18, 0.98, -0.29), (0.3, 0.99, -0.12), (0.3, 0.99, 0.12), (0.18, 0.98, 0.29)], 0.014, BLACK)
    m.tube("matte", [seat, (-0.245, 0.93, 0)], 0.013, GALV)
    m.box("matte", (-0.24, 0.95, 0), (0.26, 0.05, 0.13), BLACK, 0.02)
    m.lathe("matte", [(0, -0.01), (0.09, -0.01), (0.09, 0.01), (0, 0.01)], DARK, 12, (-0.08, 0.3, 0.05), pitch=90)
    m.tube("matte", [(-0.08, 0.3, 0.07), (0.05, 0.19, 0.07), (0.05, 0.19, 0.15)], 0.01, DARK, 5)
    m.tube("matte", [(-0.08, 0.3, -0.05), (-0.21, 0.41, -0.05), (-0.21, 0.41, -0.13)], 0.01, DARK, 5)
    return m


def bin_litter():
    """Stainless litter bin with a dark lid over wide openings, 0.56 m square and 1.1 m high."""
    m = Shape(level=True)
    m.box("metal", (0, 0.42 - BURY / 2, 0), (0.56, 0.84 + BURY, 0.56), "#a6a9ab", 0.012)
    m.box("matte", (0, 0.93, 0), (0.48, 0.2, 0.48), "#0b0c0c", 0)
    for x in (-0.255, 0.255):
        for z in (-0.255, 0.255):
            m.box("metal", (x, 0.93, z), (0.05, 0.2, 0.05), "#a6a9ab", 0.004)
    m.box("metal", (0, 0.4, 0.284), (0.44, 0.7, 0.008), "#989c9e", 0.003)
    m.box("matte", (0, 1.06, 0), (0.58, 0.08, 0.58), "#3b3f41", 0.02)
    return m


def recycling():
    """Three-stream recycling station with a sloped lid, 2.1 x 0.75 m."""
    m = Shape(level=True)
    side = shapely.Polygon([(-0.375, -BURY), (0.375, -BURY), (0.375, 0.98), (-0.375, 1.28)])
    m.extrude("metal", side, -1.05, 1.05, "#8b949b", yaw=-90)
    lid = shapely.Polygon([(-0.41, 1.25), (0.41, 0.93), (0.41, 0.97), (-0.41, 1.32)])
    m.extrude("metal", lid, -1.08, 1.08, "#a3b2c1", yaw=-90)
    for x, c in ((-0.68, "#2f6fb0"), (0.0, "#3f8a4a"), (0.68, "#53585b")):
        m.box("matte", (x, 0.42, 0.378), (0.6, 0.62, 0.012), "#dfe3e2", 0.004)
        m.box("matte", (x, 0.62, 0.386), (0.52, 0.16, 0.008), c, 0.002)
        m.box("matte", (x, 0.84, 0.378), (0.4, 0.13, 0.012), "#0c0d0d", 0)
    return m


def planter():
    """A black bowl 1.1 m across with purple fountain grass over lime sweet-potato vine that hangs over the rim, and a few red leaves."""
    m, rng = Shape(level=True), np.random.default_rng(5)
    m.lathe("matte", [(0.3, -0.03), (0.34, 0.0), (0.5, 0.28), (0.55, 0.5), (0.55, 0.55), (0.5, 0.55), (0.49, 0.5), (0, 0.5)], "#1b1c1d", 16)
    for k in range(76):
        a, t = 2 * np.pi * k * 0.618, math.sqrt((k + 0.5) / 76)
        d, side = np.array([math.cos(a), 0, math.sin(a)]), np.array([-math.sin(a), 0, math.cos(a)])
        size, over = rng.uniform(0.075, 0.12), max(0.0, t - 0.8) / 0.2
        root = d * (0.1 + 0.47 * t) + UP * (0.63 - 0.05 * t - 0.12 * over + rng.uniform(-0.03, 0.03))
        tip = unit(d * 1.0 + side * rng.uniform(-0.7, 0.7) - UP * (0.25 + 0.8 * over))
        across = unit(np.cross(tip, UP)) * size * 0.75
        leaf = np.array([root - 0.4 * size * tip, root + across, root + 1.3 * size * tip, root - across])
        nrm = unit(np.cross(tip, across))
        nrm = nrm * np.sign(nrm[1]) + 0.35 * d
        c = linear("#8f2028" if k % 11 == 0 else "#93a52c") * rng.uniform(0.6, 1.2)
        for face in (1, -1):
            m.add("matte", leaf, np.tile(face * nrm, (4, 1)), [[0, 1, 2], [0, 2, 3]], (*c[:3], 1.0))
    for _ in range(32):
        a, lean, h = 2 * np.pi * rng.random(), rng.uniform(0.12, 0.62), rng.uniform(0.5, 0.85)
        d, side = np.array([math.cos(a), 0, math.sin(a)]), np.array([-math.sin(a), 0, math.cos(a)])
        t = np.array([0, 0.6, 1.0])
        mid = 0.06 * d + np.outer(t**1.6 * lean, d) + np.outer(0.5 + h * (t - 0.42 * lean * t**2.6), UP)
        w = np.array([0.015, 0.014, 0.001])[:, None]
        g = np.stack([mid - side * w, mid + side * w], 1)
        c = linear("#4a2230") * (0.75 + 0.6 * rng.random())
        for s in (1, -1):
            m.patch("matte", g, (*c[:3], 1.0), s * (UP - 0.5 * d), 0.001)
    return m


def frame_red():
    """Red picture frame visitors pose in: a 1.1 x 1.9 m frame on a weighted base."""
    m = Shape()
    m.box("matte", (0, 0.09, 0), (1.2, 0.18, 0.6), RED, 0.02)
    for x in (-0.5, 0.5):
        m.box("matte", (x, 1.13, 0), (0.09, 1.92, 0.07), RED, 0.01)
    for y in (0.62, 2.05):
        m.box("matte", (0, y, 0), (1.09, 0.09, 0.07), RED, 0.01)
    return m


def corrugated(m, length, height, width, colour, y0=0.15, pitch=0.36):
    """The four ribbed walls, floor and roof of a freight container."""
    for s in (-1, 1):
        for size, at, yaw in ((length, width / 2, 0 if s > 0 else 180), (width, length / 2, 90 * s)):
            n = max(3, round(size / pitch))
            u = np.linspace(-size / 2 + 0.08, size / 2 - 0.08, n + 1)
            wave = [(a + f * (b - a), d) for a, b in zip(u, u[1:], strict=False) for f, d in ((0, 0), (0.36, 0), (0.5, -0.035), (0.86, -0.035))]
            wave.append((u[-1], 0))
            w = Shape()
            for (a, p), (b, q) in zip(wave, wave[1:], strict=False):
                nrm = np.array([p - q, 0, b - a])
                # The recesses are drawn darker: in the shade of a wall their relief alone does not show.
                shaded = rgba(colour) * [*[0.72 if p + q < -0.05 else 1.0 if p == q else 0.85] * 3, 1]
                w.add("matte", [(a, y0, p), (b, y0, q), (b, y0 + height, q), (a, y0 + height, p)], np.tile(nrm, (4, 1)), [[0, 1, 2], [0, 2, 3]], shaded)
            m.put(w, (0, 0, s * (at - 0.02)) if yaw % 180 == 0 else (s * (at - 0.02), 0, 0), yaw=yaw)
    for x in (-1, 1):
        for z in (-1, 1):
            m.box("matte", (x * (length / 2 - 0.05), y0 + height / 2, z * (width / 2 - 0.05)), (0.11, height, 0.11), colour, 0.008)
    for y in (y0, y0 + height):
        for z in (-1, 1):
            m.box("matte", (0, y, z * (width / 2 - 0.05)), (length, 0.12, 0.11), colour, 0.008)
        for x in (-1, 1):
            m.box("matte", (x * (length / 2 - 0.05), y, 0), (0.11, 0.12, width), colour, 0.008)
    m.box("matte", (0, y0 + height, 0), (length - 0.1, 0.05, width - 0.1), colour, 0)
    m.box("matte", (0, (y0 - 0.2) / 2, 0), (length - 0.3, y0 + 0.2, width - 0.3), "#3b3b39", 0)
    return m


def container():
    """White freight container, 6.9 x 2.2 m: ribbed sides, a pair of doors with their lock rods at one end, code plates, rust at the sills."""
    m, end = corrugated(Shape(level=True), 6.9, 2.4, 2.2, "#dcdedb", pitch=0.69), -3.45

    def plate(at, u, w, h, colour):
        """A flat rectangle around `at`, w along the unit vector u, facing away from the container's middle."""
        at, u = np.asarray(at, "float64"), np.asarray(u, "float64") * w / 2
        up = UP * h / 2
        m.add(
            "matte",
            [at - u - up, at + u - up, at + u + up, at - u + up],
            np.tile(at * (abs(u[2]) > 0, 0, abs(u[0]) > 0), (4, 1)),
            [[0, 1, 2], [0, 2, 3]],
            colour,
        )

    for s in (-1, 1):
        plate((end - 0.012, 1.35, s * 0.52), (0, 0, 1), 1.0, 2.18, "#cfd2ce")
        for z in (0.24, 0.76):
            m.box("matte", (end - 0.05, 1.35, s * z), (0.035, 2.16, 0.035), "#8b9092", 0)
        m.box("matte", (end - 0.07, 1.05, s * 0.36), (0.03, 0.05, 0.28), "#5c6163", 0)
        plate((s * 2.2, 2.12, s * 1.112), (1, 0, 0), 1.3, 0.2, "#2d3a48")
        plate((0, 0.26, s * 1.112), (1, 0, 0), 6.7, 0.1, "#8a6f5b")
    plate((end - 0.02, 2.05, 0.52), (0, 0, 1), 0.4, 0.26, "#2d3a48")
    return m


def farm_container():
    """The Urban Farm: a white container with a greenhouse on its roof and a red name panel, 6.06 x 2.44 m and 4.1 m high."""
    m = corrugated(Shape(level=True), 6.06, 2.45, 2.44, "#e4e6e4", pitch=0.8)
    m.box("matte", (1.75, 1.3, 1.225), (1.7, 1.8, 0.02), RED, 0.004)
    for i, w in enumerate((0.7, 1.1, 0.8)):
        m.box("matte", (1.1 + w / 2, 1.9 - 0.16 * i, 1.237), (w, 0.07, 0.02), WHITE, 0)
    y0, y1, x1, z1 = 2.66, 4.05, 2.95, 1.14
    for x in np.linspace(-x1, x1, 6):
        for z in (-z1, z1):
            m.box("matte", (x, (y0 + y1) / 2, z), (0.06, y1 - y0, 0.06), WHITE, 0.004)
        m.box("matte", (x, y1, 0), (0.06, 0.07, 2 * z1), WHITE, 0.004)
    for z in (-z1, 0, z1):
        m.box("matte", (0, y1, z), (2 * x1 + 0.06, 0.07, 0.06), WHITE, 0.004)
    for s in (-1, 1):
        m.box("glass", (0, (y0 + y1) / 2, s * z1), (2 * x1, y1 - y0, 0.02), "#6f8a92", 0)
        m.box("glass", (s * x1, (y0 + y1) / 2, 0), (0.02, y1 - y0, 2 * z1), "#6f8a92", 0)
    m.box("glass", (0, y1, 0), (2 * x1, 0.02, 2 * z1), "#33444b", 0)
    return m


def shelter_glass():
    """Glazed waiting shelter with three roof panes, 3.9 x 1.7 m and 2.45 m high."""
    m, w, d, h = Shape(level=True), 3.9, 1.7, 2.45
    x = np.linspace(-w / 2 + 0.04, w / 2 - 0.04, 4)
    for a in x:
        m.box("matte", (a, (h - BURY) / 2, -d / 2 + 0.04), (0.07, h + BURY, 0.07), WHITE, 0.005)
        m.box("matte", (a, h, 0), (0.07, 0.08, d), WHITE, 0.005)
    for a in (x[0], x[-1]):
        m.box("matte", (a, (h - BURY) / 2, d / 2 - 0.04), (0.07, h + BURY, 0.07), WHITE, 0.005)
        m.box("clear", (a, 1.2, 0), (0.012, 2.0, d - 0.16), "#c9dcdc", 0)
    for z in (-d / 2 + 0.04, 0, d / 2 - 0.04):
        m.box("matte", (0, h, z), (w, 0.08, 0.07), WHITE, 0.005)
    m.box("matte", (0, 0.2, -d / 2 + 0.04), (w, 0.05, 0.05), WHITE, 0)
    m.box("glass", (0, h + 0.02, 0), (w - 0.08, 0.014, d - 0.08), "#2b3a42", 0)
    m.box("clear", (0, 1.25, -d / 2 + 0.04), (w - 0.1, 2.05, 0.012), "#c9dcdc", 0)
    m.box("matte", (0, 0.45, -d / 2 + 0.35), (w - 0.5, 0.05, 0.36), TIMBER, 0.008)
    for a in (-1.2, 1.2):
        m.box("matte", (a, 0.2, -d / 2 + 0.35), (0.05, 0.48, 0.3), DARK, 0)
    return m


def shelter_white():
    """Open shelter with a white ribbed roof, 3.3 m square and 2.4 m high."""
    m, w = Shape(level=True), 3.3
    for x in (-1, 1):
        for z in (-1, 1):
            m.box("matte", (x * (w / 2 - 0.15), (2.3 - BURY) / 2, z * (w / 2 - 0.15)), (0.1, 2.3 + BURY, 0.1), "#c9cccb", 0.006)
        m.box("matte", (x * (w / 2 - 0.15), 2.25, 0), (0.1, 0.14, w - 0.1), "#c9cccb", 0.006)
        m.box("matte", (0, 2.25, x * (w / 2 - 0.15)), (w - 0.1, 0.14, 0.1), "#c9cccb", 0.006)
    m.box("matte", (0, 2.37, 0), (w, 0.09, w), "#ecedea", 0.012)
    for x in np.linspace(-w / 2 + 0.15, w / 2 - 0.15, 7):
        m.box("matte", (x, 2.425, 0), (0.05, 0.03, w - 0.04), "#e0e2df", 0.006)
    return m


def tent():
    """White event tent with a hipped roof, 3 m square."""
    m, h, e = Shape(level=True), 1.5, 2.15
    for x in (-1, 1):
        for z in (-1, 1):
            m.box("matte", (x * (h - 0.05), (e - 0.1) / 2, z * (h - 0.05)), (0.05, e + 0.1, 0.05), GALV, 0)
    for k in range(4):
        r = turn(yaw=90 * k)
        a, b, top = np.array([-h, e, h]), np.array([h, e, h]), np.array([0, 3.15, 0])
        n = np.cross(b - a, top - a)
        for s in (1, -1):
            m.add("matte", np.array([a, b, top]) @ r.T, np.tile(s * n, (3, 1)) @ r.T, [[0, 1, 2]], "#eeefec")
        m.box("matte", np.array([0, e - 0.13, h]) @ r.T, (2 * h, 0.26, 0.012), "#eeefec", 0, yaw=90 * k)
    m.box("matte", (0, 1.05, -h), (2 * h - 0.1, 1.9, 0.02), "#4c7fa8", 0)
    return m


def boulder(w, h, d, seed, colour):
    m, rng = Shape(level=True), np.random.default_rng(seed)
    a, b = np.linspace(0, 2 * np.pi, 13), np.linspace(-0.55, 1, 7) * np.pi / 2
    wave = rng.uniform(-1, 1, (3, 3))
    g = np.zeros((13, 7, 3))
    for i, u in enumerate(a):
        for j, v in enumerate(b):
            p = np.array([math.cos(u) * math.cos(v), math.sin(v), math.sin(u) * math.cos(v)])
            p = np.sign(p) * np.abs(p) ** 0.62
            lump = 1 + 0.13 * sum(math.sin(2.6 * wave[k] @ p + k) for k in range(3))
            g[i, j] = p * lump * np.array([w / 2, h, d / 2])
    return m.patch("matte", g, colour, g - [0, 0.1 * h, 0])


def boulder_large():
    """Limestone boulder, about 1.4 x 1.1 m."""
    return boulder(1.4, 0.62, 1.1, 2, "#b9b2a2")


def boulder_small():
    """Garden stone, about 0.5 m."""
    return boulder(0.55, 0.3, 0.45, 7, "#aaa496")


def catch_basin():
    """Square cast-iron grate, 0.6 m."""
    m = Shape()
    m.box("matte", (0, 0.0, 0), (0.62, 0.024, 0.62), "#4a4846", 0.004)
    for i in range(7):
        m.box("matte", (0, 0.0125, -0.24 + 0.08 * i), (0.5, 0.003, 0.035), "#0b0b0b", 0)
    return m


def manhole():
    """Round cast-iron cover, 0.72 m."""
    m = Shape()
    m.lathe(
        "matte",
        [(0.36, -0.02), (0.36, 0.011), (0.33, 0.013), (0.33, 0.008), (0.24, 0.008), (0.24, 0.013), (0.12, 0.013), (0.12, 0.008), (0, 0.009)],
        "#5b4a3f",
        20,
        smooth=False,
    )
    return m


def shed():
    """White storage shed with a low gable, 5.4 x 2.9 m."""
    m, h = Shape(level=True), 2.3
    m.box("matte", (0, (h - 0.2) / 2, 0), (5.4, h + 0.2, 2.9), "#dfe1de", 0.01)
    gable = shapely.Polygon([(-1.6, h - 0.04), (1.6, h - 0.04), (1.6, h + 0.03), (0, h + 0.42), (-1.6, h + 0.03)])
    m.extrude("matte", gable, -2.8, 2.8, "#e9ebe8", yaw=90)
    for x in np.linspace(-2.6, 2.6, 9):
        for yaw in (0, 180):
            m.extrude("matte", shapely.box(x - 0.02, 0.05, x + 0.02, h - 0.05), 0, 1.462, "#c3c7c3", back=False, walls=False, yaw=yaw)
    m.box("matte", (0.9, 1.0, 1.46), (1.7, 2.0, 0.03), "#c6cac8", 0.006)
    m.box("matte", (0.9, 1.0, 1.48), (0.015, 1.96, 0.006), "#6c6f6e", 0)
    return m


def tank():
    """White vertical storage tank, 2.6 m across, on a pad, with a lid, an outlet valve and a fill pipe."""
    m = Shape(level=True)
    ribs = [(1.3, 0.12)]
    for i in range(2):
        y = 0.7 + 0.75 * i
        ribs += [(1.3, y), (1.33, y + 0.05), (1.33, y + 0.1), (1.3, y + 0.15)]
    m.lathe("matte", [*ribs, (1.3, 2.2), (1.15, 2.42), (0.35, 2.62)], "#e3e5e1", 16)
    m.lathe("matte", [(1.36, -0.2), (1.36, 0.12), (1.28, 0.12)], "#a3a29c", 12, smooth=False)
    m.lathe("matte", [(0.36, 2.55), (0.36, 2.76), (0, 2.8)], "#2c2f30", 10, smooth=False)
    m.box("matte", (0, 0.42, 1.34), (0.12, 0.12, 0.2), "#54595b", 0)
    m.box("matte", (0, 0.42, 1.44), (0.26, 0.05, 0.04), "#b3261e", 0)
    m.box("matte", (0.94, 1.3, 0.94), (0.05, 2.1, 0.05), "#8b9092", 0)
    return m


def dumpster(colour, w=1.9, k=1.0):
    """k: depth, as a share of the usual 1.5 m."""
    m = Shape()
    side = shapely.Polygon([(-0.7, 0.16), (0.55, 0.16), (0.72, 0.6), (0.72, 1.05), (-0.7, 1.32)])
    side = affinity.scale(side, k, 1, origin=(0, 0))
    m.extrude("matte", side, -w / 2, w / 2, colour, yaw=-90)
    lid = shapely.Polygon([(-0.74, 1.31), (0.76, 1.03), (0.76, 1.08), (-0.74, 1.37)])
    lid = affinity.scale(lid, k, 1, origin=(0, 0))
    for s in (-1, 1):
        m.extrude("matte", lid, -w / 4 + 0.02, w / 4 - 0.02, "#26292a", at=(s * w / 4, 0, 0), yaw=-90)
        m.box("matte", (s * (w / 2 + 0.04), 0.86, 0.05), (0.08, 0.12, 0.9 * k), colour, 0.01)
    for x in np.linspace(-w / 2 + 0.2, w / 2 - 0.2, 4):
        m.box("matte", (x, 0.8, 0.735 * k), (0.05, 0.5, 0.05), colour, 0.008)
    for x in (-w / 2 + 0.2, w / 2 - 0.2):
        for z in (-0.5 * k, 0.42 * k):
            m.lathe("matte", [(0, -0.03), (0.08, -0.03), (0.08, 0.03), (0, 0.03)], RUBBER, 6, (x, 0.08, z), roll=90)
    return m


def dumpster_green():
    """Front-load waste bin, green, 1.9 m wide."""
    return dumpster("#4c8a36")


def dumpster_grey():
    """Front-load waste bin, grey, 1.9 m wide and 1.15 m deep."""
    return dumpster("#6d7375", k=0.77)


def cart():
    """Wheeled grey tilt cart, 1.2 m."""
    m = Shape()
    m.extrude("matte", shapely.Polygon([(-0.42, 0.18), (0.4, 0.18), (0.52, 0.95), (-0.52, 0.95)]), -0.6, 0.6, "#7c8285")
    m.box("matte", (0, 0.97, 0), (1.1, 0.05, 1.26), "#4b5052", 0.015)
    for x in (-0.3, 0.3):
        for z in (-0.45, 0.45):
            m.lathe("matte", [(0, -0.03), (0.1, -0.03), (0.1, 0.03), (0, 0.03)], RUBBER, 8, (x, 0.1, z), pitch=90)
    return m


def cabinet():
    """Utility cabinet on a pad, 0.9 x 0.6 m."""
    m = Shape(level=True)
    m.box("matte", (0, -0.08, 0), (1.05, 0.3, 0.75), CONCRETE, 0.01)
    m.box("matte", (0, 0.58, 0), (0.9, 1.02, 0.6), "#7f8f7f", 0.02)
    m.box("matte", (0, 1.11, 0), (0.96, 0.05, 0.66), "#76867a", 0.012)
    m.box("matte", (0, 0.6, 0.303), (0.012, 0.9, 0.004), "#2f3632", 0)
    m.box("matte", (0.06, 0.62, 0.31), (0.03, 0.14, 0.02), GALV, 0.004)
    return m


def noticeboard():
    """Black display case with a sloped, glazed campus map, 1.9 x 1.15 m."""
    m = Shape(level=True)
    side = shapely.Polygon([(-0.5, 1.45), (0.5, 0.85), (0.55, 0.95), (-0.45, 1.56)])
    m.extrude("matte", side, -0.95, 0.95, "#222526", yaw=-90)
    m.box("glass", (0, 1.263, 0.058), (1.7, 0.012, 1.0), "#587066", 0, pitch=31)
    for x in (-0.7, 0.7):
        m.box("matte", (x, (1.12 - BURY) / 2, 0), (0.1, 1.12 + BURY, 0.1), "#2b2e30", 0.008)
    return m


def barricade():
    """Red and white sidewalk barricade, 1.5 m long."""
    m = Shape()
    for y in (0.55, 0.92):
        m.box("matte", (0, y, 0.03), (1.5, 0.2, 0.025), WHITE)
        for i in range(3):
            for yaw in (0, 180):
                m.extrude("matte", shapely.box(-0.125, -0.1, 0.125, 0.1), 0, 0.02, RED, at=(-0.5 + 0.5 * i, y, 0.03), back=False, walls=False, yaw=yaw)
    for x in (-0.6, 0.6):
        m.tube("matte", [(x, 0.005, 0.32), (x, 1.05, 0.0), (x, 0.005, -0.32)], 0.02, GALV)
    return m


def toilet():
    """Blue portable toilet, 1.15 m square and 2.3 m high."""
    m = Shape(level=True)
    m.box("matte", (0, 1.02, 0), (1.12, 2.1, 1.14), "#27588f", 0.03)
    m.box("matte", (0, 1.06, 0.575), (0.72, 1.86, 0.02), "#336aa6", 0.01)
    m.box("matte", (0, 2.14, 0), (1.2, 0.14, 1.22), "#dfe4e6", 0.05)
    m.box("matte", (0, -0.05, 0), (1.2, 0.24, 1.25), "#26282a", 0.01)
    return m


def light_trailer():
    """Solar light tower on a trailer, mast up."""
    m = Shape()
    m.box("matte", (0, 0.62, 0), (2.0, 0.5, 1.2), "#d8dad7", 0.02)
    m.box("matte", (0, 0.36, 0), (2.4, 0.08, 1.3), DARK, 0.01)
    for s in (-1, 1):
        m.fixed.append(("wheel", (0, WHEEL_R_M, s * 0.74), 0 if s > 0 else 180))
        m.box("glass", (0, 1.25, s * 0.72), (2.0, 0.04, 1.15), "#1a2740", 0.004, pitch=32 * s)
        for x in (-1.0, 1.0):
            m.box("matte", (x, 0.18, s * 0.7), (0.06, 0.36, 0.06), DARK, 0)
    m.box("matte", (1.5, 0.36, 0), (0.7, 0.06, 0.06), DARK, 0)
    m.box("matte", (0, 2.6, 0), (0.12, 3.6, 0.12), GALV, 0.008)
    m.box("matte", (0, 4.4, 0), (1.1, 0.06, 0.06), GALV, 0)
    for x in (-0.42, 0.42):
        m.box("matte", (x, 4.42, 0.1), (0.4, 0.3, 0.1), "#e9e9e1", 0.01, pitch=25)
    return m


def rolloff():
    """Blue open-top roll-off bin, 7.0 x 2.4 m."""
    m, h = Shape(), 1.6
    blue = "#2a6da0"
    for s in (-1, 1):
        m.box("matte", (0, 0.2 + h / 2, s * 1.17), (7.0, h, 0.06), blue, 0.01)
        m.box("matte", (0, 0.2 + h, s * 1.19), (7.06, 0.12, 0.14), blue, 0.012)
        m.box("matte", (s * 3.47, 0.2 + h / 2, 0), (0.06, h, 2.34), blue, 0.01)
        for x in np.linspace(-3.2, 3.2, 9):
            m.box("matte", (x, 0.2 + h / 2, s * 1.23), (0.09, h, 0.08), blue, 0.01)
        for x in (-2.6, 2.6):
            m.lathe("matte", [(0, -0.08), (0.12, -0.08), (0.12, 0.08), (0, 0.08)], DARK, 10, (x, 0.12, s * 0.7), pitch=90)
    m.box("matte", (0, 0.45, 0), (6.9, 0.6, 2.3), "#6b5a49", 0)
    return m


def track(length, height, width):
    m = Shape()
    outline = shapely.LineString([(-length / 2 + height / 2, height / 2), (length / 2 - height / 2, height / 2)]).buffer(height / 2, quad_segs=3)
    m.extrude("matte", outline, -width / 2, width / 2, "#2b2a29")
    m.extrude("matte", outline.buffer(-0.12), -width / 2 - 0.02, width / 2 + 0.02, "#494744")
    n = int(outline.exterior.length / 0.8)
    for i in range(n):
        p, q = (outline.exterior.interpolate((i + d) / n, normalized=True) for d in (0, 0.1))
        m.box("matte", (p.x, p.y, 0), (0.07, 0.05, width), "#363432", 0, roll=math.degrees(math.atan2(q.y - p.y, q.x - p.x)))
    return m


def excavator():
    """Tracked excavator with its boom out, about 9 m from counterweight to bucket; its arm points along +x."""
    m, y = Shape(), "#d99a1b"
    for s in (-1, 1):
        m.put(track(3.8, 0.85, 0.55), (0, 0.02, s * 1.05))
    m.box("matte", (0, 0.62, 0), (2.4, 0.4, 1.6), "#35332f", 0.02)
    m.lathe("matte", [(0.6, 0.8), (0.6, 1.02)], "#2a2927", 16)
    m.box("matte", (-0.75, 1.55, 0), (2.7, 1.05, 2.5), y, 0.05)
    m.lathe("matte", [(1.25, 1.02), (1.3, 1.3), (1.3, 1.9), (1.2, 2.06), (0, 2.06)], y, 20, (-1.0, 0, 0))
    m.box("matte", (-1.4, 2.11, -0.4), (0.9, 0.06, 0.8), "#33312e", 0.01)
    m.post("matte", -1.3, 0.5, 2.0, 2.45, 0.05, DARK, 8)
    m.box("matte", (0.75, 1.95, 0.78), (1.5, 1.85, 0.92), "#3a3b3a", 0.05)
    m.box("glass", (0.8, 2.25, 1.245), (1.25, 0.95, 0.02), GLASS, 0)
    m.box("glass", (0.8, 2.25, 0.315), (1.25, 0.95, 0.02), GLASS, 0)
    m.box("glass", (1.505, 2.1, 0.78), (0.02, 1.35, 0.78), GLASS, 0)
    m.box("matte", (0.75, 2.9, 0.78), (1.56, 0.08, 0.98), y, 0.03)
    boom = shapely.Polygon([(0.7, 1.3), (1.1, 1.15), (3.2, 3.7), (5.6, 3.42), (5.65, 3.69), (3.3, 4.3), (2.7, 4.2)])
    m.extrude("matte", boom, -0.2, 0.2, y, at=(0, 0, -0.12))
    arm = shapely.Polygon([(5.0, 4.22), (5.35, 4.32), (5.75, 3.72), (6.35, 1.22), (6.1, 1.12), (5.35, 3.37)])
    m.extrude("matte", arm, -0.15, 0.15, y, at=(0, 0, -0.12))
    for a, b in (((1.5, 1.45), (3.0, 3.4)), ((3.3, 4.3), (5.1, 4.27)), ((5.7, 3.37), (6.45, 1.67))):
        for z in (-0.12,):
            p, q = np.array([*a, z]), np.array([*b, z])
            m.tube("matte", [p, p + 0.6 * (q - p)], 0.075, "#2f2e2c", 8)
            m.tube("matte", [p + 0.55 * (q - p), q], 0.04, "#c9cccd", 8)
    bucket = shapely.Polygon([(6.05, 1.27), (6.5, 1.22), (6.75, 0.67), (6.55, 0.17), (6.0, 0.02), (5.45, 0.32), (5.4, 0.47), (5.95, 0.42), (6.2, 0.77)])
    m.extrude("matte", bucket, -0.5, 0.5, "#4a4540", at=(0, 0, -0.12))
    for z in np.linspace(-0.42, 0.42, 5):
        m.box("matte", (5.36, 0.39, z - 0.12), (0.18, 0.05, 0.07), "#8b8780", 0.004, roll=-20)
    return m


def bulldozer():
    """Tracked bulldozer, 4.6 m long with its blade; the blade faces +x."""
    m, y = Shape(), "#d99a1b"
    for s in (-1, 1):
        m.put(track(2.9, 0.95, 0.5), (-0.2, 0.02, s * 0.85))
        m.box("matte", (0.9, 0.5, s * 1.18), (2.4, 0.16, 0.1), y, 0.01)
    m.box("matte", (0.45, 1.25, 0), (1.7, 0.85, 0.95), y, 0.05)
    m.box("matte", (-0.6, 0.95, 0), (1.9, 0.5, 1.2), "#35332f", 0.02)
    m.box("matte", (-0.85, 1.95, 0), (1.35, 1.3, 1.3), "#343534", 0.04)
    for s in (-1, 1):
        m.box("glass", (-0.85, 2.05, s * 0.66), (1.1, 0.85, 0.02), GLASS, 0)
        m.box("glass", (-0.85 + s * 0.685, 2.05, 0), (0.02, 0.85, 1.08), GLASS, 0)
    m.box("matte", (-0.85, 2.66, 0), (1.55, 0.1, 1.5), y, 0.03)
    m.post("matte", 0.6, 0.25, 1.6, 2.3, 0.05, DARK, 8)
    blade = [*arc(3.0, 0.62, 0.8, 0.62, 140, 235, 8)]
    m.extrude("matte", shapely.LineString(blade).buffer(0.05, cap_style="flat"), -1.5, 1.5, y)
    return m


# ---- vehicles: +x is the front


def wheel():
    """A tyre and a ten-spoke rim, its outer face on +z."""
    m, r, w = Shape(), WHEEL_R_M, 0.1125
    m.lathe("matte", [(r - 0.05, -w), (r, -w + 0.03), (r, w - 0.03), (r - 0.03, w), (r - 0.11, w - 0.012)], RUBBER, 14, pitch=90)
    m.lathe("matte", [(r - 0.12, w - 0.05), (0, w - 0.05)], "#17181a", 14, pitch=90, smooth=False)
    m.lathe("metal", [(r - 0.14, w - 0.03), (r - 0.125, w - 0.004), (r - 0.105, w - 0.012)], "#7e8387", 14, pitch=90)
    spokes = shapely.union_all(
        [
            affinity.rotate(shapely.Polygon([(-0.03, 0), (0.03, 0), (0.021, r - 0.12), (-0.021, r - 0.12)]), 72 * k + s, origin=(0, 0))
            for k in range(5)
            for s in (-13, 13)
        ]
    )
    m.extrude("metal", spokes.union(shapely.Point(0, 0).buffer(0.065, quad_segs=2)), w - 0.045, w - 0.018, "#7e8387", back=False, walls=False)
    return m


class Body:
    """The lower body of a car: a rounded plan outline (q metres from its front centre, + on the left) whose sides lean in with height."""

    def __init__(self, length, width, ys, tops, power):
        self.a, self.b, self.ys, self.tops = length / 2, width / 2, ys, tops
        t = np.linspace(0, np.pi, 2001)
        fold = lambda v: np.sign(v) * np.abs(v) ** (2 / power)
        self.x, self.z = self.a * fold(np.cos(t)), self.b * np.abs(fold(np.sin(t)))
        self.q = np.r_[0, np.cumsum(np.hypot(np.diff(self.x), np.diff(self.z)))]

    def top(self, x):
        return np.interp(x, self.ys, self.tops)

    def at(self, q, y):
        """World points of the side at q and height y."""
        q, y = np.broadcast_arrays(np.asarray(q, "float64"), np.asarray(y, "float64"))
        x, z = np.interp(np.abs(q), self.q, self.x), np.sign(q) * np.interp(np.abs(q), self.q, self.z)
        rise = y / self.top(x)
        lean = 0.05 * np.clip((0.42 - rise) / 0.3, 0, 1) ** 2 + 0.075 * np.clip((rise - 0.62) / 0.38, 0, 1) ** 2
        nose = 0.035 * np.clip((0.42 - rise) / 0.3, 0, 1) ** 2 + np.where(x > 0, 0.13, 0.06) * np.clip((rise - 0.55) / 0.45, 0, 1) ** 2
        return np.stack([x * (1 - nose * (np.abs(x) / self.a) ** 6 / self.a), y, z * (1 - lean / self.b)], -1)

    def beside(self, x):
        """q of the left side at x."""
        return np.interp(-x, -self.x, self.q)


def car(length, width, height, base, cowl, glasshouse, tops, power, roof_in, rails=False):
    """glasshouse: the side view of the windows' outline, (x, y) of windshield foot, roof front, roof rear, rear window foot. tops: (x, y) of the
    hood, belt and deck line. base: the wheelbase, centred `cowl` ahead of the middle."""
    m = Shape()
    ys, ts = np.array(tops).T
    body = Body(length, width, ys, ts, power)
    a, b, sill, tyre, arch = length / 2, width / 2, 0.2, WHEEL_R_M, WHEEL_R_M + 0.055
    axles = (cowl + base / 2, cowl - base / 2)
    xs = np.unique(np.round(np.concatenate([np.linspace(-0.93 * a, 0.93 * a, 11), *(x + arch * np.cos(np.linspace(0, np.pi, 9)) for x in axles)]), 3))
    # Stations beside an arch but not on it would bend its circle.
    on = np.array(
        [
            any(abs(abs(x - c) - arch * abs(math.cos(t))) < 2e-3 for c in axles for t in np.linspace(0, np.pi, 9)) or all(abs(x - c) > arch for c in axles)
            for x in xs
        ]
    )
    side_q = body.beside(xs[on])
    corner = np.linspace(0, side_q.min(), 6)[:-1]
    tail = np.linspace(side_q.max(), body.q[-1], 6)[1:]
    half = np.sort(np.concatenate([corner, side_q, tail]))
    q = np.concatenate([-half[::-1][:-1], half])
    x = np.interp(np.abs(q), body.q, body.x)
    low = np.full(len(q), sill)
    for c in axles:
        d = np.abs(x - c)
        under = (d <= arch + 1e-3) & (np.abs(q) > corner[-1])
        low[under] = np.maximum(sill, tyre + np.sqrt(np.maximum(arch**2 - d[under] ** 2, 0)))
    v = np.array([0, 0.16, 0.42, 0.66, 0.84, 0.95, 1.0])
    y = low[:, None] + (body.top(x) - low)[:, None] * v
    skin = body.at(q[:, None], y)
    # The shoulder rolls over into the hood: the last row turns in by 3 cm.
    skin[:, -1, 2] *= 1 - 0.03 / b
    m.patch("body", skin, WHITE_PAINT, skin * [0.35, 0, 1] + [0, 0.02, 0])
    edge = skin[len(half) - 1 :, -1]
    s = np.linspace(-1, 1, 5)
    crown = 0.045 * np.clip((a - np.abs(edge[:, 0])) / 0.5, 0, 1)[:, None] * (1 - s**2)
    deck = np.stack([np.repeat(edge[:, [0]], 5, 1), edge[:, [1]] + crown, edge[:, [2]] * s], -1)
    m.patch("body", deck, WHITE_PAINT, UP)
    windows(m, body, height, glasshouse, roof_in, rails)
    m.box("matte", (0, 0.3, 0), (length - 0.5, 0.24, width - 0.5), "#121314", 0)
    # Shadows are drawn from back faces, and the game's shadow bias loses those less than 0.24 m above the ground.
    floor = sill + 0.12
    rim = np.r_[[[0, floor, 0]], skin[:, 0] * [1, 0, 1] + [0, floor, 0]]
    k = np.arange(1, len(rim))
    m.add("matte", rim, np.tile(-UP, (len(rim), 1)), np.c_[np.zeros(len(k), int), k, np.roll(k, -1)], "#121314")
    for c in axles:
        for side in (-1, 1):
            t = np.radians(np.linspace(-20, 200, 12))
            z = np.array([b - 0.035, b - 0.3]) * side
            liner = np.stack([np.repeat((c + arch * np.cos(t))[:, None], 2, 1), np.repeat((tyre + arch * np.sin(t))[:, None], 2, 1), np.tile(z, (12, 1))], -1)
            m.patch("matte", liner, "#0e0f10", np.array([c, tyre, 0]) - liner * [1, 1, 0])
            m.fixed.append(("wheel", (c, WHEEL_R_M, side * (b - 0.14)), 0 if side > 0 else 180))
    trim(m, body, axles, glasshouse, sill)
    return m


WHITE_PAINT = (1.0, 1.0, 1.0, 1.0)


def windows(m, body, height, outline, roof_in, rails):
    """Windshield, roof, rear window and the glazed sides between the belt line and the roof."""
    (ax, ay), (bx, by), (cx, cy), (dx, dy) = outline
    belt, roof = body.b - 0.085, body.b - roof_in
    s = np.linspace(-1, 1, 9)
    wide = lambda y: belt + (roof - belt) * np.clip((y - min(ay, dy)) / (height - min(ay, dy)), 0, 1) ** 1.25
    sweep_f, sweep_r = lambda y: -0.17 * s**2, lambda y: 0.09 * s**2
    front = [(ax + (bx - ax) * t, ay + (by - ay) * (t + 0.09 * math.sin(math.pi * t))) for t in np.linspace(0, 1, 5)]
    back = [(dx + (cx - dx) * t, dy + (cy - dy) * (t + 0.12 * math.sin(math.pi * t))) for t in np.linspace(0, 1, 5)]
    t = np.linspace(0, 1, 9)
    top = np.c_[bx + (cx - bx) * t, by + (cy - by) * t + 4 * (height - (by + cy) / 2) * t * (1 - t)]
    row = lambda x, y, sweep, drop: np.stack([x + sweep(y), y - drop * s**4, s * wide(y)], -1)
    pane_f = np.array([row(x, y, sweep_f, 0.03 * i / 4) for i, (x, y) in enumerate(front)])
    pane_r = np.array([row(x, y, sweep_r, 0.03 * i / 4) for i, (x, y) in enumerate(back)])
    mix = lambda i: lambda y: (1 - i / 8) * sweep_f(y) + i / 8 * sweep_r(y)
    m.patch("glass", pane_f, GLASS, np.array([1.0, 0.6, 0]))
    m.patch("glass", pane_r, GLASS, np.array([-1.0, 0.6, 0]))
    cap = np.array([row(x, y, mix(i), 0.03) for i, (x, y) in enumerate(top)])
    m.patch("body", cap, WHITE_PAINT, UP)
    for pane, out in ((pane_f, np.array([1.0, 0.6, 0])), (pane_r, np.array([-1.0, 0.6, 0]))):
        for lo, hi in ((0, 1), (7, 8)):
            u = np.array([0.0, 0.55]) if lo == 0 else np.array([0.45, 1.0])
            strip = pane[:, [lo]] * (1 - u[None, :, None]) + pane[:, [hi]] * u[None, :, None]
            m.patch("body", strip, WHITE_PAINT, out, 0.004)
    rim = np.concatenate([pane_f[:, 0, :2], cap[1:-1, 0, :2], pane_r[::-1, 0, :2]])
    side = shapely.Polygon(rim)
    split = bx + (cx - bx) * 0.42
    glass = side.buffer(-0.05, join_style="mitre").difference(shapely.box(split - 0.04, 0, split + 0.04, 3))
    for shape, cls, colour, lift in ((side, "body", WHITE_PAINT, 0.0), (glass, "glass", SMOKED, 0.005)):
        for part in shapely.get_parts(shape):
            tri = shapely.get_coordinates(shapely.get_parts(shapely.constrained_delaunay_triangles(shapely.segmentize(part, 0.25)))).reshape(-1, 4, 2)[:, :3]
            p, k = np.unique(tri.reshape(-1, 2), axis=0, return_inverse=True)
            for z in (-1, 1):
                m.add(cls, np.c_[p, z * (wide(p[:, 1]) + lift)], np.tile([0, (belt - roof) / (height - ay), z], (len(p), 1)), k.reshape(-1, 3), colour)
    if rails:
        for z in (-1, 1):
            path = [(x, y + (0.0 if i in (0, 6) else 0.05), z * (roof - 0.05)) for i, (x, y) in enumerate(top[1:8])]
            m.tube("matte", path, 0.016, "#8f9496", 5)


def trim(m, body, axles, outline, sill):
    """What sits on the painted skin: lamps, grille, bumper openings, plates, door gaps, handles and mirrors."""
    end = body.q[-1]

    def on(cls, q0, q1, y0, y1, colour, n=5, k=2, lift=0.006):
        g = body.at(np.linspace(q0, q1, n)[:, None], np.linspace(y0, y1, k)[None, :])
        m.patch(cls, g, colour, g * [0.5, 0, 1], lift)

    front, rear = body.top(body.a), body.top(-body.a)
    b = body.b
    for s in (-1, 1):
        on("glass", s * 0.62 * b, s * (b + 0.12), front - 0.17, front - 0.06, "#c9d2d6", 7, 3)
        on("glass", s * 0.70 * b, s * (b - 0.02), front - 0.135, front - 0.095, "#f3f5f4", 4, 2, 0.011)
        on("glass", s * (end - b - 0.16), s * (end - 0.5 * b), rear - 0.24, rear - 0.1, "#8e0f14", 7, 3)
        on("matte", s * (body.beside(axles[0] - 0.42)), s * body.beside(axles[1] + 0.42), sill, sill + 0.07, "#141516", 6)
        ax, dx = outline[0][0], outline[3][0]
        doors = (ax - 0.12, (ax + dx) / 2 + 0.1, max(dx + 0.25, axles[1] + 0.32))
        for x in doors:
            q = float(body.beside(x))
            on("matte", s * (q - 0.004), s * (q + 0.004), sill + 0.09, float(body.top(x)) - 0.02, "#0c0c0d", 2, 5, 0.004)
        for x in doors[1:]:
            p = body.at(s * float(body.beside(x + 0.16)), float(body.top(x)) - 0.13)
            m.box("matte", p + [0, 0, s * 0.012], (0.17, 0.028, 0.03), "#8a8f92", 0.008)
        p = np.array([ax - 0.32, float(body.top(ax - 0.3)) + 0.06, s * (b + 0.03)])
        m.box("body", p, (0.12, 0.13, 0.2), WHITE_PAINT, 0.035, yaw=s * -12)
        m.box("glass", p - [0.062, 0, 0], (0.006, 0.1, 0.16), "#8fa1a8", 0, yaw=s * -12)
        m.box("matte", p - [0, 0.05, s * 0.1], (0.07, 0.04, 0.1), BLACK, 0)
    on("matte", -0.58 * b, 0.58 * b, front - 0.2, front - 0.09, "#101112", 7, 3)
    on("matte", -0.72 * b, 0.72 * b, sill + 0.06, sill + 0.17, "#101112", 7, 2)
    for y, s in ((front - 0.3, 1), (rear - 0.34, -1)):
        p = body.at(0.0 if s > 0 else end, y)
        m.extrude("matte", shapely.box(-0.155, -0.065, 0.155, 0.065), 0, 0.012, "#dfe3e8", at=p, back=False, walls=False, yaw=s * 90)


def sedan():
    """Mid-size sedan, 4.75 x 1.83 x 1.45 m."""
    tops = [(-2.375, 0.93), (-2.1, 1.0), (-1.4, 0.985), (0.0, 0.94), (0.95, 0.93), (1.6, 0.84), (2.2, 0.73), (2.375, 0.68)]
    return car(4.75, 1.83, 1.45, 2.8, 0.05, [(1.05, 0.93), (0.2, 1.39), (-1.0, 1.385), (-1.78, 0.985)], tops, 6.0, 0.29)


def suv():
    """Compact SUV, 4.65 x 1.87 x 1.68 m."""
    tops = [(-2.325, 1.05), (-2.0, 1.12), (-1.0, 1.09), (0.4, 1.05), (1.0, 1.05), (1.6, 0.98), (2.15, 0.88), (2.325, 0.82)]
    return car(4.65, 1.87, 1.68, 2.7, 0.03, [(1.12, 1.04), (0.42, 1.61), (-1.62, 1.6), (-2.12, 1.1)], tops, 6.5, 0.25, rails=True)


def box_truck():
    """White cab-over box truck, 7.6 x 2.3 m and 3.1 m high."""
    m, w = Shape(), 2.15
    m.box("matte", (-0.95, 1.95, 0), (5.7, 2.3, 2.3), "#e2e4e2", 0.03)
    for s in (-1, 1):
        m.box("metal", (-0.95, 0.82, s * 1.14), (5.7, 0.08, 0.04), GALV, 0.005)
        m.box("metal", (-0.95, 3.08, s * 1.14), (5.7, 0.07, 0.05), GALV, 0.005)
        for x in (-3.78, 1.88):
            m.box("metal", (x, 1.95, s * 1.13), (0.07, 2.3, 0.06), GALV, 0.005)
    m.box("metal", (-3.8, 1.92, 0), (0.03, 2.1, 2.1), "#c5c9c9", 0.004)
    for y in np.linspace(1.1, 2.8, 6):
        m.box("metal", (-3.82, y, 0), (0.02, 0.02, 2.06), "#8f9496", 0)
    cab = shapely.Polygon([(1.98, 0.5), (3.72, 0.5), (3.8, 0.75), (3.76, 1.3), (3.42, 2.2), (3.2, 2.32), (1.98, 2.36)])
    m.extrude("matte", cab.buffer(-0.04).buffer(0.04, quad_segs=3), -w / 2, w / 2, "#dfe1df")
    door = shapely.Polygon([(2.25, 1.32), (3.52, 1.32), (3.28, 2.1), (2.25, 2.14)])
    for s in (-1, 1):
        m.extrude("glass", door, -0.012, 0.012, SMOKED, at=(0, 0, s * w / 2))
        m.box("matte", (2.2, 1.3, s * (w / 2 + 0.002)), (0.012, 1.5, 0.006), "#2b2d2e", 0)
        m.box("glass", (3.785, 0.86, s * 0.82), (0.05, 0.18, 0.32), "#cfd7da", 0.01)
        m.box("matte", (3.5, 1.6, s * (w / 2 + 0.17)), (0.09, 0.42, 0.2), BLACK, 0.03)
        for x in (2.75, -2.3):
            m.fixed.append(("wheel", (x, WHEEL_R_M, s * 0.98), 0 if s > 0 else 180))
        m.box("matte", (-2.3, 0.88, s * 1.0), (1.1, 0.05, 0.3), "#1b1c1d", 0.01)
        m.box("glass", (-3.83, 0.66, s * 0.85), (0.03, 0.12, 0.28), "#8e0f14", 0)
    pane = np.array([[(3.775 - 0.36 * t, 1.32 + 0.86 * t, z * (0.98 - 0.05 * t)) for z in np.linspace(-1, 1, 5)] for t in (0, 0.5, 1)])
    m.patch("glass", pane, GLASS, np.array([1.0, 0.3, 0]), 0.012)
    m.box("matte", (3.76, 0.58, 0), (0.12, 0.24, w), "#2a2c2d", 0.03)
    m.box("matte", (3.785, 1.05, 0), (0.02, 0.2, 1.1), "#1a1b1c", 0)
    m.box("matte", (-0.6, 0.62, 0), (6.4, 0.24, 0.9), "#202122", 0.01)
    m.box("matte", (3.83, 0.56, 0), (0.01, 0.13, 0.31), "#dfe3e8", 0)
    return m


NAMES = (
    letters, pylon, lamp_slot, lamp_flat, lamp_disc, rail_post, lot_tall, lot_quad, lot_single, lamp_street, flagpole, flagpole_canada, bollard,
    bollard_dark, bollard_yellow, sign_accessible, sign_stall, sign_large, sign_round, wayfinder, bench_slat, bench_backless, block_seat,
    picnic_table, picnic_long, rack_wave, bicycle, bin_litter, recycling, planter, frame_red, container, farm_container, shelter_glass, shelter_white,
    tent, boulder_large, boulder_small, catch_basin, manhole, shed, tank, dumpster_green, dumpster_grey, cart, cabinet, noticeboard, barricade,
    toilet, light_trailer, rolloff, excavator, bulldozer, wheel, sedan, suv, box_truck,
)  # fmt: skip
BUILDERS = {f.__name__: f for f in NAMES}


@functools.cache
def build(name):
    return BUILDERS[name]()
