"""The building exteriors' grammar: volumes, walls with real openings, roofs and signs, from pipeline/exteriors/*.json to coloured, textured triangles.

Coordinates are the runtime's: plan points are world (x, z), z south; heights are world y (CGVD2013 minus 160 m). A plan is a list of points,
counter-clockwise on a north-up map, so a wall's s runs from left to right for somebody who stands outside and looks at it. A plan point is [x, z] or
"r<i>", vertex i of the building's whole OSM footprint. Depth d is metres inward from the wall; negative d projects. A height is world y, or "ground", the
lidar terrain at that place. Colours are sRGB hex and multiply the material's texture.
"""

import functools
import math

import numpy as np
import shapely

UP = np.array([0.0, 1.0, 0.0])
CONFIDENCE = ("observed", "inferred", "estimated")


@functools.cache
def linear(colour):
    """glTF vertex colours are linear: an sRGB "#rrggbb" as RGBA."""
    c = np.array([int(colour[i : i + 2], 16) for i in (1, 3, 5)]) / 255
    return np.append(np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4), 1.0)


def noise(n, cells, rng):
    """Smooth tileable noise in 0-1: random values on a cells x cells grid, cosine-blended over n x n pixels."""
    grid = rng.random((cells, cells))
    t = np.arange(n) * cells / n
    i, f = t.astype(int), t % 1
    f = (1 - np.cos(np.pi * f)) / 2
    j = (i + 1) % cells
    rows = grid[i] * (1 - f[:, None]) + grid[j] * f[:, None]
    return rows[:, i] * (1 - f) + rows[:, j] * f


LAP_M = 0.003
OWN_COLOUR = ("brick", "wood", "sedum", "shingle")
RELIEF_MEAN = 242


def texture(name, spec):
    """A tileable size x size RGB image: near-white relief that the vertex colour tints, except those in OWN_COLOUR, which carry their own colour."""
    n, rng = spec["size"], np.random.default_rng(spec["seed"])
    y, x = np.mgrid[0:n, 0:n]
    grey = lambda v: np.repeat(np.asarray(v, "float64")[..., None], 3, -1)
    if name == "glass":
        img = grey(205 + 50 * noise(n, 4, rng))
    elif name == "concrete":  # vertical board marks, lift joints and stains
        boards = 16
        per = n // boards
        v = 214 + rng.integers(-9, 10, boards)[x // per] + 26 * noise(n, 8, rng) - 13
        v = np.where(x % per == 0, v - 20, v)
        img = grey(np.where(y % (n // 2) < 2, v - 34, v))
    elif name == "precast":  # smooth panels with joints
        v = 226 + 8 * noise(n, 8, rng) - 4
        img = grey(np.where((x % (n // 2) < 2) | (y < 2), v - 48, v))
    elif name == "panel":  # flat metal panels
        v = 226 + rng.integers(-6, 7, (2, 4))[(y * 2 // n), (x * 4 // n)] + 10 * noise(n, 4, rng) - 5
        img = grey(np.where((x % (n // 4) < 1) | (y % (n // 2) < 1), v - 60, v))
    elif name == "corrugated":  # horizontal ribs
        img = grey(214 + 30 * np.sin(2 * np.pi * y / (n // 16)))
    elif name == "seam":  # vertical standing seams
        k = x % (n // 8)
        img = grey(np.where(k < 2, 250, np.where(k < 4, 150, 222)) + 8 * noise(n, 4, rng))
    elif name == "brick":
        rows, cols = 16, 6
        row = y * rows // n
        bx = (x + (row % 2) * (n // cols // 2)) % n
        col = bx * cols // n
        tone = rng.integers(-16, 17, (rows, cols))[row, np.minimum(col, cols - 1)]
        img = np.stack([164 + tone, 84 + tone * 0.7, 62 + tone * 0.5], -1)
        img[(y % (n // rows) < 1) | (bx % (n // cols) < 1)] = (150, 112, 96)
    elif name == "wood":  # horizontal boards
        rows = 16
        row = y * rows // n
        tone = rng.integers(-20, 21, (rows, 3))[row, (x * 3 // n + row) % 3] + 10 * noise(n, 16, rng)
        img = np.stack([186 + tone, 112 + tone * 0.8, 72 + tone * 0.6], -1)
        img[y % (n // rows) < 1] = (104, 58, 36)
    elif name == "shingle":  # courses of light triangles on slate ones, each with a shadow line under it
        down, across = y % (n // 8) / (n // 8), np.abs(2 * ((x + 0.5) % (n // 4)) / (n // 4) - 1)
        light = down > across
        img = np.where(light[..., None], (188.0, 191.0, 194.0), (98.0, 105.0, 117.0)) + 8 * grey(noise(n, 8, rng)) - 4
        img[y % (n // 8) < 2] *= 0.7
    elif name == "roof":
        img = grey(196 + 44 * noise(n, 6, rng) + 12 * noise(n, 32, rng) - 28)
    elif name == "sedum":
        a, b = noise(n, 8, rng), noise(n, 48, rng)
        img = np.stack([96 + 60 * a + 24 * b, 70 + 34 * (1 - a) + 26 * b, 44 + 20 * b], -1)
    else:
        raise ValueError(f"no generator for texture {name}")
    if name not in OWN_COLOUR:  # the vertex colour is the measured one, so the relief must not darken it
        img = img + RELIEF_MEAN - img.mean()
    return np.clip(np.rint(img), 0, 255).astype("uint8")


class Mesh:
    """Triangles of one material: world positions, normals, texture coordinates in metres and linear colours."""

    def __init__(self):
        self.pos, self.nrm, self.uv, self.col, self.tri, self.count = [], [], [], [], [], 0

    def add(self, pos, normal, uv, colour, tri):
        k = len(pos)
        self.pos.append(pos)
        self.nrm.append(np.broadcast_to(normal, (k, 3)))
        self.uv.append(uv)
        self.col.append(np.broadcast_to(colour, (k, 4)))
        self.tri.append(np.asarray(tri) + self.count)
        self.count += k

    def arrays(self):
        cat = lambda v: np.concatenate(v)
        return cat(self.pos), cat(self.tri).astype("<u4"), {"normal": cat(self.nrm), "uv": cat(self.uv), "colour": np.minimum(cat(self.col), 1.0)}


class Path:
    """A wall line in plan, left to right seen from outside: pts (n, 2) world (x, z). s is the distance along it."""

    def __init__(self, pts):
        self.pts = np.asarray(pts, "float64")
        d = np.diff(self.pts, axis=0)
        length = np.hypot(*d.T)
        if (length < 1e-6).any():
            raise ValueError(f"a wall has two equal points: {self.pts.tolist()}")
        self.t = d / length[:, None]
        self.n = np.c_[-self.t[:, 1], self.t[:, 0]]
        self.s = np.r_[0.0, np.cumsum(length)]
        self.length = float(self.s[-1])

    def segment(self, s):
        return int(np.clip(np.searchsorted(self.s, s, "right") - 1, 0, len(self.t) - 1))

    def at(self, s, d, i=None):
        i = self.segment(s) if i is None else i
        return self.pts[i] + self.t[i] * (s - self.s[i]) - self.n[i] * d

    def ends(self, i, a, b, s0, s1, d):
        """The plan points at depth d of the piece [a, b] of [s0, s1] on segment i; at a bend inside [s0, s1] it is mitred, so set-back pieces meet."""
        out = []
        for s, bend in ((a, i if a > s0 else 0), (b, i + 1 if b < s1 else 0)):
            across = self.n[bend - 1] + self.n[bend] if bend else None
            square = across is None or across @ across < 0.4
            out.append(self.at(s, d, i) if square else self.pts[bend] - across * 2 * d / (across @ across))
        return out

    def pieces(self, s0, s1):
        """(segment, start, end) of [s0, s1] split at the bends; a stretch past either end continues the end segment."""
        cuts = [s0, *(c for c in self.s[1:-1] if s0 + 1e-6 < c < s1 - 1e-6), s1]
        return [(self.segment((a + b) / 2), a, b) for a, b in zip(cuts[:-1], cuts[1:], strict=True)]


def d3(v):
    return np.array([v[0], 0.0, v[1]])


class Builder:
    """Collects the meshes of every building; `ground(x, z)` gives the terrain's world y."""

    def __init__(self, ground):
        self.meshes, self.ground = {}, ground

    # -- primitives

    def poly(self, skin, corners, normal, uv, shade=1.0):
        """A convex planar polygon facing `normal`. skin is (material, "#rrggbb")."""
        c, normal = np.asarray(corners, "float64"), np.asarray(normal, "float64")
        if np.cross(c[1] - c[0], c[2] - c[0]) @ normal < 0:
            c, uv = c[::-1], np.asarray(uv)[::-1]
        k = len(c)
        tri = np.c_[np.zeros(k - 2, int), np.arange(1, k - 1), np.arange(2, k)]
        self.meshes.setdefault(skin[0], Mesh()).add(
            c, normal / np.linalg.norm(normal), np.asarray(uv, "float64"), linear(skin[1]) * [shade, shade, shade, 1], tri
        )

    def quad(self, path, s0, s1, z0, z1, d, skin, shade=1.0, back=False):
        """A vertical rectangle on the wall at depth d, following the wall's bends."""
        for i, a, b in path.pieces(s0, s1):
            p, q = path.ends(i, a, b, s0, s1, d)
            corners = [[p[0], z0, p[1]], [q[0], z0, q[1]], [q[0], z1, q[1]], [p[0], z1, p[1]]]
            self.poly(skin, corners, d3(path.n[i]) * (-1 if back else 1), [[a, z0], [b, z0], [b, z1], [a, z1]], shade)

    def shelf(self, path, s0, s1, d0, d1, z, up, skin, shade=1.0):
        """A horizontal rectangle from depth d0 to d1."""
        for i, a, b in path.pieces(s0, s1):
            (p, q), (r, t) = path.ends(i, a, b, s0, s1, d0), path.ends(i, a, b, s0, s1, d1)
            c = [p, q, t, r]
            self.poly(skin, [[p[0], z, p[1]] for p in c], UP * (1 if up else -1), [[a, d0], [b, d0], [b, d1], [a, d1]], shade)

    def cheek(self, path, s, d0, d1, z0, z1, sign, skin, shade=1.0):
        """A vertical rectangle square to the wall at station s, facing along s (sign 1) or against it (-1)."""
        i = path.segment(s - 1e-6 if sign > 0 else s + 1e-6)
        p, q = path.at(s, d0, i), path.at(s, d1, i)
        self.poly(
            skin,
            [[p[0], z0, p[1]], [q[0], z0, q[1]], [q[0], z1, q[1]], [p[0], z1, p[1]]],
            d3(path.t[i]) * sign,
            [[d0, z0], [d1, z0], [d1, z1], [d0, z1]],
            shade,
        )

    def box(self, path, s, d, z, skin, faces="ftblrk", shade=1.0):
        """A box between stations s, depths d and heights z. faces: front, top, bottom, left, right, back (k)."""
        (s0, s1), (d0, d1), (z0, z1) = s, d, z
        if "f" in faces:
            self.quad(path, s0, s1, z0, z1, d0, skin, shade)
        if "k" in faces:
            self.quad(path, s0, s1, z0, z1, d1, skin, shade, back=True)
        if "t" in faces:
            self.shelf(path, s0, s1, d0, d1, z1, True, skin, shade)
        if "b" in faces:
            self.shelf(path, s0, s1, d0, d1, z0, False, skin, shade * 0.8)
        if "l" in faces:
            self.cheek(path, s0, d0, d1, z0, z1, -1, skin, shade)
        if "r" in faces:
            self.cheek(path, s1, d0, d1, z0, z1, 1, skin, shade)

    def flat(self, plan, z, up, skin, shade=1.0):
        """A horizontal polygon (shapely, world x and z) at height z."""
        for p in shapely.get_parts(plan):
            if p.geom_type != "Polygon" or p.area < 1e-4:
                continue
            t = shapely.get_coordinates(shapely.get_parts(shapely.constrained_delaunay_triangles(p))).reshape(-1, 4, 2)[:, :3]
            # In (x, z) with z south, an upward triangle runs clockwise on the plan's own axes.
            area = (t[:, 1, 0] - t[:, 0, 0]) * (t[:, 2, 1] - t[:, 0, 1]) - (t[:, 1, 1] - t[:, 0, 1]) * (t[:, 2, 0] - t[:, 0, 0])
            flip = (area > 0) == up
            t[flip] = t[flip][:, ::-1]
            c = t.reshape(-1, 2)
            pts, index = np.unique(c, axis=0, return_inverse=True)
            pos = np.c_[pts[:, 0], np.full(len(pts), z), pts[:, 1]]
            self.meshes.setdefault(skin[0], Mesh()).add(pos, UP * (1 if up else -1), pts, linear(skin[1]) * [shade, shade, shade, 1], index.reshape(-1, 3))

    # -- walls

    def level(self, z, path, s0, s1):
        """A part's height: world y, or "ground", the highest terrain under [s0, s1]."""
        if z != "ground":
            return float(z)
        p = np.array([path.at(s, -0.3) for s in np.linspace(s0, s1, 5)])
        return float(np.max(self.ground(p[:, 0], p[:, 1])))

    def wall(self, path, z0, z1, skins, parts):
        """A wall from z0 to z1 with bands of skins [(from, to, skin)] and its parts; carving parts leave true holes in it."""
        skin_at = lambda z: next((k for lo, hi, k in skins if lo <= z < hi), None)
        rects = []
        for part in parts:
            if part["kind"] not in PARTS:
                raise ValueError(f"unknown part {part['kind']}: use one of {sorted(PARTS)}")
            for r in RECTS.get(part["kind"], lambda *_: [])(self, path, part):
                if r[0] < -1e-3 or r[1] > path.length + 1e-3 or r[0] >= r[1] or r[2] >= r[3]:
                    raise ValueError(f"{part['kind']} {[round(v, 2) for v in r]} is outside its wall (length {path.length:.2f}) or empty")
                rects.append((max(r[0], 0.0), min(r[1], path.length), max(r[2], z0), min(r[3], z1)))
        levels = sorted({z0, z1, *(v for r in rects for v in r[2:]), *(v for a, b, _ in skins for v in (a, b) if z0 < v < z1)})
        rows = []
        for a, b in zip(levels[:-1], levels[1:], strict=True):
            if b - a < 1e-6:
                continue
            mid, at, gaps = (a + b) / 2, 0.0, []
            for s0, s1 in sorted((r[0], r[1]) for r in rects if r[2] < mid < r[3]):
                if s0 > at + 1e-6:
                    gaps.append((at, s0))
                at = max(at, s1)
            if path.length > at + 1e-6:
                gaps.append((at, path.length))
            skin = skin_at(mid)
            if rows and rows[-1][1] == a and rows[-1][2] == gaps and rows[-1][3] == skin:
                rows[-1][1] = b
            else:
                rows.append([a, b, gaps, skin])
        # Neighbours meet at T-junctions, whose rounding lets single pixels of what is behind through: every piece laps LAP_M over the next one or the
        # opening beside it.
        for a, b, gaps, skin in rows:
            if skin is not None:
                lower, upper = a - LAP_M * (a > z0), b + LAP_M * (b < z1)
                for s0, s1 in gaps:
                    self.quad(path, s0 - LAP_M * (s0 > 0), s1 + LAP_M * (s1 < path.length), lower, upper, 0.0, skin)
        for part in parts:
            holes = RECTS[part["kind"]](self, path, part) if part["kind"] in RECTS else []
            PARTS[part["kind"]](self, path, part, skin_at((holes[0][2] + holes[0][3]) / 2 if holes else (z0 + z1) / 2))


def seed_of(*values):
    """A repeatable random generator for one pane or panel, from its place on the wall."""
    return np.random.default_rng([abs(round(v * 100)) for v in values])


def skin_of(value, default=None):
    """A part's skin: {"m": material, "c": "#rrggbb"}, or the default."""
    return default if value is None else (value["m"], value.get("c", "#ffffff"))


def window_rects(b, path, p):
    """[s0, s1, z0, z1] of every pane group: "rects" as given, or w wide at each start in "s" (a list, or {"from", "to", "pitch"}) times each row in "z"."""
    if "rects" in p:
        return [(s0, s1, b.level(z0, path, s0, s1), b.level(z1, path, s0, s1)) for s0, s1, z0, z1 in p["rects"]]
    s = p["s"]
    starts = np.arange(s["from"], s["to"] + 1e-6, s["pitch"]).tolist() if isinstance(s, dict) else s
    return [(a, a + p["w"], z0, z1) for z0, z1 in p["z"] for a in starts]


def door_rects(b, path, p):
    s0, s1 = p["s"]
    ground = b.level("ground", path, s0, s1)
    return [(s0, s1, ground - 0.15, ground + p.get("h", 2.4) + p.get("transom", 0.0))]


def windows(b, path, p, jamb):
    """Glazed openings: a pane behind each hole's reveal, with an optional frame, bars, blind and coloured panels.
    glass "#rrggbb"; reveal m; frame {"c", "t"}; v: vertical bars (a count of panes, or {"pitch"}); h: heights of horizontal bars above the sill;
    cap: how far the bars stand out in front of the pane; blind {"c", "share", "drop": [min, max]}; vary: 0-1 spread of pane brightness;
    panels [{"rect": [s0, s1, z0, z1], "c"}] behind the glass."""
    glass, reveal = p.get("glass", "#5f7378"), p.get("reveal", 0.15)
    frame, vary = p.get("frame"), p.get("vary", 0.25)
    jamb = skin_of(p.get("jamb"), jamb)
    for s0, s1, z0, z1 in window_rects(b, path, p):
        rng = seed_of(path.pts[0][0] + 500, path.pts[0][1] + 500, s0, z0)
        bars = p.get("v", 1)
        count = max(1, round((s1 - s0) / bars["pitch"])) if isinstance(bars, dict) else bars
        cuts = np.linspace(s0, s1, count + 1)
        for a, c in zip(cuts[:-1], cuts[1:], strict=True):
            b.quad(path, a, c, z0, z1, reveal, ("glass", glass), 1 + vary * (rng.random() - 0.5) * 2)
            blind = p.get("blind")
            if blind and rng.random() < blind["share"]:
                lo, hi = blind.get("drop", [0.4, 1.0])
                b.quad(path, a, c, z1 - (z1 - z0) * (lo + (hi - lo) * rng.random()), z1, reveal - 0.015, ("paint", blind["c"]), 0.9 + 0.1 * rng.random())
        for panel in p.get("panels", []):
            a, c, lo, hi = panel["rect"]
            if a < s1 and c > s0 and lo < z1 and hi > z0:
                b.quad(path, max(a, s0), min(c, s1), max(lo, z0), min(hi, z1), reveal - 0.02, ("gloss", panel["c"]))
        if reveal > 0:
            b.shelf(path, s0, s1, 0, reveal, z1, False, jamb, 0.55)
            b.shelf(path, s0, s1, 0, reveal, z0, True, jamb, 0.95)
            b.cheek(path, s0, 0, reveal, z0, z1, 1, jamb, 0.75)
            b.cheek(path, s1, 0, reveal, z0, z1, -1, jamb, 0.75)
        if frame:
            t, skin, cap = frame.get("t", 0.05), ("paint", frame["c"]), p.get("cap", 0.0)
            front = reveal - 0.03 - cap
            faces = "flr" if cap else "f"
            for c in cuts:
                a = min(max(c - t / 2, s0), s1 - t)
                b.box(path, (a, a + t), (front, reveal), (z0, z1), skin, faces)
            for z in [z0, z1 - t, *(z0 + h - t / 2 for h in p.get("h", []) if h < z1 - z0)]:
                b.box(path, (s0, s1), (front, reveal), (z, z + t), skin, "ftb" if cap else "f")


def door(b, path, p, jamb):
    """Glazed doors standing on the ground: leaves (count), h (leaf height), transom (glass above them), frame and glass colours, solid (opaque leaf colour)."""
    s0, s1, z0, z1 = door_rects(b, path, p)[0]
    z0 += 0.13
    top, reveal = z0 + p.get("h", 2.4), p.get("reveal", 0.12)
    frame, glass = ("paint", p.get("frame", "#c9ccce")), ("glass", p.get("glass", "#3d4a4e"))
    leaf = ("paint", p["solid"]) if "solid" in p else glass
    b.quad(path, s0, s1, z0 - 0.13, top, reveal, leaf)
    if z1 > top + 0.01:
        b.quad(path, s0, s1, top, z1, reveal, glass)
    b.shelf(path, s0, s1, 0, reveal, z1, False, jamb, 0.55)
    b.cheek(path, s0, 0, reveal, z0 - 0.13, z1, 1, jamb, 0.75)
    b.cheek(path, s1, 0, reveal, z0 - 0.13, z1, -1, jamb, 0.75)
    n = p.get("leaves", 2)
    t = 0.07
    for i, c in enumerate(np.linspace(s0, s1, n + 1)):
        a = min(max(c - t / 2, s0), s1 - t)
        b.box(path, (a, a + t), (reveal - 0.05, reveal), (z0, z1), frame, "flr")
        if i < n:
            x = c + (s1 - s0) / n * (0.82 if i % 2 == 0 else 0.18)
            b.box(path, (x - 0.02, x + 0.02), (reveal - 0.09, reveal - 0.05), (z0 + 0.8, z0 + 1.35), ("paint", "#d8dadb"), "flr")
    for z in (z0, top - t, *([z1 - t] if z1 > top + 0.01 else [])):
        b.box(path, (s0, s1), (reveal - 0.05, reveal), (z, z + (0.18 if z == z0 else t)), frame, "ftb")


def recess(b, path, p, jamb):
    """A niche: the wall set back `depth` between s and z, its own skin and parts on the back wall (same s and z as the wall). sides: which ends are
    closed ("lr"); one that runs on round the joint with the next wall leaves that end out."""
    (s0, s1), depth = p["s"], p["depth"]
    z0, z1 = b.level(p["z"][0], path, s0, s1) - (0.5 if p["z"][0] == "ground" else 0.0), b.level(p["z"][1], path, s0, s1)
    side = skin_of(p.get("side"), jamb)
    for end, s, facing in (("l", s0, 1), ("r", s1, -1)):
        if end in p.get("sides", "lr"):
            b.cheek(path, s, 0, depth, z0, z1, facing, side, 0.8)
    b.shelf(path, s0, s1, 0, depth, z1, False, side, 0.6)
    b.shelf(path, s0, s1, 0, depth, z0, True, side, 0.9)
    ends = [path.at(s0, depth, path.segment(s0 + 1e-6)), path.at(s1, depth, path.segment(s1 - 1e-6))]
    back = Path(ends)
    parts = [shift(q, -s0) for q in p.get("parts", [])]
    b.wall(back, z0, z1, [(z0 - 1, z1 + 1, skin_of(p.get("back"), jamb))], parts)


def recess_rects(b, path, p):
    s0, s1 = p["s"]
    return [(s0, s1, b.level(p["z"][0], path, s0, s1) - (0.5 if p["z"][0] == "ground" else 0.0), b.level(p["z"][1], path, s0, s1))]


def shift(part, ds):
    """A part moved ds along s."""
    q = dict(part)
    if "rects" in q:
        q["rects"] = [[a + ds, c + ds, *z] for a, c, *z in q["rects"]]
    if "panels" in q:
        q["panels"] = [{**x, "rect": [x["rect"][0] + ds, x["rect"][1] + ds, *x["rect"][2:]]} for x in q["panels"]]
    if isinstance(q.get("s"), dict):
        q["s"] = {**q["s"], "from": q["s"]["from"] + ds, "to": q["s"]["to"] + ds}
    elif isinstance(q.get("s"), list):
        q["s"] = [v + ds for v in q["s"]]
    elif "s" in q:
        q["s"] += ds
    if "at" in q:
        q["at"] = [v + ds for v in q["at"]]
    if "vision" in q:
        q["vision"] = [[[a + ds, c + ds] for a, c in row] for row in q["vision"]]
    return q


def box(b, path, p, jamb):
    """A solid box: s, d (negative stands out), z, skin; faces: letters of front, top, bottom, left, right, back (k). A pane on the wall may have a `frame`
    "#rrggbb": a border behind it and, when it is wide enough to be two sashes, a bar before it."""
    s0, s1 = p["s"]
    z = (b.level(p["z"][0], path, s0, s1) - (0.3 if p["z"][0] == "ground" else 0.0), b.level(p["z"][1], path, s0, s1))
    b.box(path, (s0, s1), p["d"], z, skin_of(p.get("skin"), jamb), p.get("faces", "ftblr"))
    if "frame" in p:
        skin, t = ("paint", p["frame"]), 0.06
        b.quad(path, s0 - t, s1 + t, z[0] - t, z[1] + t, p["d"][0] + 0.02, skin)
        if s1 - s0 > 0.9:
            middle = (s0 + s1) / 2
            b.quad(path, middle - t / 2, middle + t / 2, *z, p["d"][0] - 0.05, skin)


def columns(b, path, p, jamb):
    """Free-standing or engaged columns centred at stations "at" and depth d: w along the wall, t across it."""
    for s in p["at"]:
        z0 = b.level(p["z"][0], path, s, s) - (0.3 if p["z"][0] == "ground" else 0.0)
        b.box(path, (s - p["w"] / 2, s + p["w"] / 2), (p["d"] - p["t"] / 2, p["d"] + p["t"] / 2), (z0, p["z"][1]), skin_of(p.get("skin"), jamb), "flrk")


def louvre(b, path, p, jamb):
    """Horizontal blades: s, d (centre), z range, pitch, blade [depth, thickness]."""
    depth, thick = p["blade"]
    for z in np.arange(p["z"][0], p["z"][1] + 1e-9, p["pitch"]):
        b.box(path, p["s"], (p["d"] - depth / 2, p["d"] + depth / 2), (z, z + thick), skin_of(p.get("skin"), jamb), "ftbk")


def fins(b, path, p, jamb):
    """Vertical blades over s and z: every `pitch`, or at stations "at"; out m proud of the wall and t thick."""
    stations = p["at"] if "at" in p else np.arange(p["s"][0], p["s"][1] + 1e-6, p["pitch"])
    for s in stations:
        b.box(path, (s - p["t"] / 2, s + p["t"] / 2), (-p["out"], 0.0), p["z"], skin_of(p.get("skin"), jamb), "flr" + ("tb" if p.get("ends") else ""))


def glass_strip(b, path, p, jamb):
    """A curtain of narrow glass panels in rows, as on the re-clad concrete buildings: rows [[z0, z1], ...], module m, tints of the opaque panels, and per
    row the "vision" stretches [[s0, s1], ...] where the panels are clear glass; fin {"c", "out", "t", "share"} between panels; rail colour between rows."""
    s0, s1 = p["s"]
    count = max(1, round((s1 - s0) / p["module"]))
    cuts = np.linspace(s0, s1, count + 1)
    for (z0, z1), vision in zip(p["rows"], p["vision"], strict=True):
        for a, c in zip(cuts[:-1], cuts[1:], strict=True):
            mid, rng = (a + c) / 2, seed_of(path.pts[0][0] + 500, a, z0)
            if any(v0 <= mid <= v1 for v0, v1 in vision):
                b.quad(path, a, c, z0, z1, -0.02, ("glass", p["glass"]), 0.75 + 0.5 * rng.random())
                if rng.random() < p.get("blinds", 0.0):
                    b.quad(path, a, c, z1 - (z1 - z0) * (0.3 + 0.5 * rng.random()), z1, -0.03, ("gloss", "#c9d2cc"))
            else:
                b.quad(path, a, c, z0, z1, -0.02, ("gloss", p["tints"][int(rng.integers(len(p["tints"])))]))
            fin = p.get("fin")
            if fin and rng.random() < fin["share"]:
                b.box(path, (a - fin["t"] / 2, a + fin["t"] / 2), (-fin["out"], 0.0), (z0, z1), ("paint", fin["c"]), "flr")
    for z in sorted({v for row in p["rows"] for v in row}):
        b.box(path, (s0, s1), (-0.07, 0.0), (z - 0.05, z + 0.05), ("paint", p.get("rail", "#dfe5e4")), "ftb")


def railing(b, path, p, jamb):
    """A guard along s at depth d: h high on z, a top and a bottom rail, and balusters every `pitch` (or glass between posts)."""
    s0, s1 = p["s"]
    z = b.level(p["z"], path, s0, s1)
    skin, h, d = ("paint", p.get("c", "#a9adb0")), p.get("h", 1.07), p.get("d", 0.1)
    for lo in (0.1, h - 0.05):
        b.box(path, (s0, s1), (d - 0.025, d + 0.025), (z + lo, z + lo + 0.05), skin, "ftk")
    if p.get("glass"):
        b.quad(path, s0, s1, z + 0.15, z + h - 0.05, d, ("glass", p["glass"]))
        b.quad(path, s0, s1, z + 0.15, z + h - 0.05, d, ("glass", p["glass"]), back=True)
    for s in np.linspace(s0, s1, max(2, round((s1 - s0) / p.get("pitch", 0.15)) + 1)):
        b.box(path, (s - 0.012, s + 0.012), (d - 0.012, d + 0.012), (z, z + h), skin, "flrk")


# Strokes of a plain grotesque, drawn for this project: x to the right, y up, cap height 1, x-height 0.7. "o" arcs: [cx, cy, rx, ry, from, to] degrees.
A = lambda cx, cy, rx, ry, a, b: [
    (cx + rx * math.cos(math.radians(t)), cy + ry * math.sin(math.radians(t))) for t in np.linspace(a, b, max(3, int(abs(b - a) / 20) + 1))
]
GLYPHS = {
    " ": (0.35, []),
    "A": (0.78, [[(0.05, 0), (0.39, 1), (0.73, 0)], [(0.17, 0.33), (0.61, 0.33)]]),
    "B": (
        0.7,
        [[(0.1, 0), (0.1, 1), (0.36, 1), *A(0.36, 0.76, 0.24, 0.24, 90, -90), (0.1, 0.52)], [(0.36, 0.52), *A(0.36, 0.26, 0.27, 0.26, 90, -90), (0.1, 0)]],
    ),
    "C": (0.78, [A(0.42, 0.5, 0.34, 0.5, 48, 312)]),
    "D": (0.76, [[(0.1, 0), (0.1, 1), (0.3, 1), *A(0.3, 0.5, 0.38, 0.5, 90, -90), (0.1, 0)]]),
    "E": (0.64, [[(0.58, 1), (0.1, 1), (0.1, 0), (0.58, 0)], [(0.1, 0.52), (0.52, 0.52)]]),
    "I": (0.3, [[(0.15, 0), (0.15, 1)]]),
    "K": (0.72, [[(0.1, 0), (0.1, 1)], [(0.66, 1), (0.1, 0.4)], [(0.3, 0.6), (0.68, 0)]]),
    "R": (0.7, [[(0.1, 0), (0.1, 1), (0.36, 1), *A(0.36, 0.74, 0.25, 0.26, 90, -90), (0.1, 0.48)], [(0.36, 0.48), (0.64, 0)]]),
    "S": (0.68, [[*A(0.34, 0.74, 0.25, 0.26, 40, 270), *A(0.34, 0.25, 0.27, 0.25, 90, -140)]]),
    "T": (0.66, [[(0.03, 1), (0.63, 1)], [(0.33, 1), (0.33, 0)]]),
    "a": (0.6, [A(0.28, 0.35, 0.22, 0.35, 0, 360), [(0.5, 0.7), (0.5, 0)]]),
    "c": (0.54, [A(0.3, 0.35, 0.23, 0.35, 50, 310)]),
    "e": (0.6, [[(0.07, 0.36), (0.53, 0.36), *A(0.3, 0.35, 0.23, 0.35, 5, 315)]]),
    "f": (0.38, [[*A(0.3, 0.84, 0.14, 0.16, 70, 180), (0.16, 0)], [(0.02, 0.68), (0.34, 0.68)]]),
    "g": (0.6, [A(0.28, 0.35, 0.22, 0.35, 0, 360), [(0.5, 0.7), (0.5, -0.05), *A(0.28, -0.05, 0.22, 0.22, 0, -140)]]),
    "h": (0.58, [[(0.1, 0), (0.1, 1)], [(0.1, 0.42), *A(0.29, 0.45, 0.19, 0.25, 170, 0), (0.48, 0)]]),
    "i": (0.24, [[(0.12, 0), (0.12, 0.7)], [(0.12, 0.9), (0.12, 0.97)]]),
    "l": (0.24, [[(0.12, 0), (0.12, 1)]]),
    "n": (0.58, [[(0.1, 0), (0.1, 0.7)], [(0.1, 0.42), *A(0.29, 0.45, 0.19, 0.25, 170, 0), (0.48, 0)]]),
    "o": (0.6, [A(0.3, 0.35, 0.23, 0.35, 0, 360)]),
    "p": (0.6, [A(0.32, 0.35, 0.22, 0.35, 0, 360), [(0.1, 0.7), (0.1, -0.28)]]),
    "r": (0.4, [[(0.1, 0), (0.1, 0.7)], [(0.1, 0.42), *A(0.3, 0.42, 0.2, 0.27, 170, 80)]]),
    "s": (0.5, [[*A(0.25, 0.52, 0.17, 0.18, 40, 270), *A(0.25, 0.17, 0.18, 0.17, 90, -140)]]),
    "t": (0.38, [[(0.16, 0.92), (0.16, 0.14), *A(0.3, 0.14, 0.14, 0.14, 180, 270)], [(0.02, 0.68), (0.34, 0.68)]]),
    "u": (0.58, [[(0.1, 0.7), *A(0.29, 0.25, 0.19, 0.25, 180, 350), (0.48, 0.7)], [(0.48, 0.7), (0.48, 0)]]),
    "v": (0.52, [[(0.04, 0.7), (0.26, 0), (0.48, 0.7)]]),
    "y": (0.52, [[(0.04, 0.7), (0.26, 0.02)], [(0.48, 0.7), (0.18, -0.26), (0.06, -0.26)]]),
    ",": (0.24, [[(0.14, 0.06), (0.08, -0.12)]]),
    "&": (0.74, [[(0.7, 0), (0.2, 0.62), *A(0.34, 0.78, 0.17, 0.2, 200, -20), (0.16, 0.36), *A(0.31, 0.24, 0.22, 0.24, 150, 330), (0.66, 0.42)]]),
}


def lettering(string, weight):
    """(shapely geometry, width) of a line of text: cap height 1, baseline 0."""
    x, shapes = 0.0, []
    for ch in string:
        if ch not in GLYPHS:
            raise ValueError(f"no glyph for {ch!r}")
        width, strokes = GLYPHS[ch]
        shapes += [shapely.LineString([(x + px, py) for px, py in s]).buffer(weight / 2, cap_style="flat", join_style="round", quad_segs=2) for s in strokes]
        x += width
    return shapely.union_all(shapes), x


def flat(b, path, shape, p):
    """A shape given in wall coordinates (s, z), placed on the wall segment it starts on."""
    s = shape.bounds[0]
    on_wall(b, path, shapely.affinity.translate(shape, -s), s, 0.0, p.get("d", -0.02), skin_of(p["skin"]))


def on_wall(b, path, shape, s, z, d, skin, depth=0.0):
    """A flat shape (its x along the wall from s, its y up from z) at depth d, with sides when it has a depth."""
    i = path.segment(s)
    for p in shapely.get_parts(shape):
        if p.geom_type != "Polygon" or p.area < 1e-6:
            continue
        p = shapely.orient_polygons(p)
        t = shapely.get_coordinates(shapely.get_parts(shapely.constrained_delaunay_triangles(p))).reshape(-1, 4, 2)[:, :3]
        area = (t[:, 1, 0] - t[:, 0, 0]) * (t[:, 2, 1] - t[:, 0, 1]) - (t[:, 1, 1] - t[:, 0, 1]) * (t[:, 2, 0] - t[:, 0, 0])
        t[area < 0] = t[area < 0][:, ::-1]
        pts, index = np.unique(t.reshape(-1, 2), axis=0, return_inverse=True)
        world = lambda q, dd: np.array([[*(path.at(s + u, dd, i)[:1]), z + v, path.at(s + u, dd, i)[1]] for u, v in q])
        b.meshes.setdefault(skin[0], Mesh()).add(world(pts, d), d3(path.n[i]), pts + [s, z], linear(skin[1]), index.reshape(-1, 3))
        if depth:
            for ring in [p.exterior, *p.interiors]:
                c = np.asarray(ring.coords)
                for q, r in zip(c[:-1], c[1:], strict=True):
                    u, v = r - q
                    normal = d3(path.t[i]) * v - UP * u
                    f = world([q, r], d)
                    k = world([r, q], d + depth)
                    b.poly(skin, [*f, *k], normal, np.zeros((4, 2)), 0.8)


def text(b, path, p, jamb):
    """Letters: text, s (left end) or centre, z (baseline), h (cap height), weight (stroke / h), skin, d, depth (raised letters)."""
    shape, width = lettering(p["text"], p.get("weight", 0.16))
    shape = shapely.affinity.scale(shape, p["h"], p["h"], origin=(0, 0))
    s = p["s"] if "s" in p else p["centre"] - width * p["h"] / 2
    on_wall(b, path, shape, s, p["z"], p.get("d", -0.03), skin_of(p["skin"]), p.get("depth", 0.0))


def strokes(b, path, p, jamb):
    """Line art on the wall: lines [[[s, z], ...], ...] w metres wide."""
    lines = shapely.union_all([shapely.LineString(line).buffer(p["w"] / 2, cap_style="flat", quad_segs=1) for line in p["lines"]])
    flat(b, path, lines, p)


def shape(b, path, p, jamb):
    """A flat polygon on the wall: points [[s, z], ...]."""
    flat(b, path, shapely.Polygon(p["points"]), p)


PARTS = {
    f.__name__: f for f in (windows, door, recess, box, columns, louvre, fins, glass_strip, railing, text, strokes, shape)
}  # fmt: skip
RECTS = {"windows": window_rects, "door": door_rects, "recess": recess_rects}


# -- buildings


def plan_of(points, ring):
    """World (x, z) points of a plan; "r12" is vertex 12 of the OSM footprint ring, "r12+0.5,-1" the same moved by (x, z)."""
    out = []
    for p in points:
        if isinstance(p, str):
            name, _, move = p[1:].partition("+")
            q = ring[int(name)]
            out.append(q + ([float(v) for v in move.split(",")] if move else 0.0))
        else:
            out.append(np.array(p, "float64"))
    return np.array(out)


def ccw(plan, name):
    """The plan, refused unless it is a simple polygon counter-clockwise on a north-up map (clockwise on its own x and z axes, z being south)."""
    poly = shapely.Polygon(plan)
    if not poly.is_valid:
        raise ValueError(f"{name}: the plan is not a simple polygon: {shapely.is_valid_reason(poly)}")
    if poly.exterior.is_ccw:
        raise ValueError(f"{name}: list the plan counter-clockwise on a north-up map")
    return poly


def rectangle(item):
    """The plan of a box given by centre, size [along, across] and yaw (degrees, counter-clockwise from east on a north-up map)."""
    (cx, cz), (w, d), a = item["centre"], item["size"], math.radians(item.get("yaw", 0.0))
    u, v = np.array([math.cos(a), -math.sin(a)]), np.array([math.sin(a), math.cos(a)])
    c = np.array([cx, cz])
    return np.array([c - u * w / 2 + v * d / 2, c + u * w / 2 + v * d / 2, c + u * w / 2 - v * d / 2, c - u * w / 2 - v * d / 2])


def volume(b, v, ring, name):
    """One prism: walls with their parts, roof with an optional parapet, and an underside when it does not stand on the ground.
    Keys: plan (or centre, size, yaw), top (the roof surface), bottom (default: below the ground), skin, bands [{"z": [from, to], "skin"}],
    roof skin, parapet {"h", "t", "skin"}, soffit skin, walls [{"from", "to", "skin", "bands", "parts", "open", "confidence", "basis"}]."""
    pts = plan_of(v["plan"], ring) if "plan" in v else rectangle(v)
    poly = ccw(pts, name)
    top, n = v["top"], len(pts)
    grounded = v.get("bottom", "ground") == "ground"
    bottom = float(np.min(b.ground(pts[:, 0], pts[:, 1]))) - 1.0 if grounded else v["bottom"]
    skin = skin_of(v["skin"])
    parapet = v.get("parapet")
    crown = top + (parapet["h"] if parapet else 0.0)

    def skins(entry):
        base = skin_of(entry.get("skin"), skin)
        bands = [(x["z"][0], x["z"][1], skin_of(x["skin"])) for x in entry.get("bands", v.get("bands", []))]
        return [*bands, (-1e9, 1e9, base)]

    covered = set()
    for w in v.get("walls", []):
        i, j = w["from"], w["to"]
        edges = [(i + k) % n for k in range((j - i) % n or n)]
        if covered & set(edges):
            raise ValueError(f"{name}: wall {i}-{j} repeats an edge of another wall")
        covered |= set(edges)
        if w.get("open"):
            continue
        path = Path([pts[e] for e in edges] + [pts[j % n]])
        try:
            b.wall(path, bottom, crown, skins(w), w.get("parts", []))
        except (ValueError, KeyError) as e:
            raise ValueError(f"{name}, wall {i}-{j}: {e!r}") from e
    for i in set(range(n)) - covered:
        b.wall(Path([pts[i], pts[(i + 1) % n]]), bottom, crown, skins({}), [])
    roof = skin_of(v.get("roof"), ("roof", "#8c8a84"))
    if parapet:
        inner = poly.buffer(-parapet["t"], join_style="mitre", mitre_limit=3)
        cap = skin_of(parapet.get("skin"), skin)
        b.flat(poly.difference(inner), crown, True, cap)
        for p in shapely.get_parts(shapely.orient_polygons(inner)):
            c = np.asarray(p.exterior.coords)
            for q, r in zip(c[:-1], c[1:], strict=True):
                b.quad(Path([q, r]), 0, float(np.hypot(*(r - q))), top, crown, 0.0, cap, 0.85)
        b.flat(inner, top, True, roof)
    else:
        b.flat(poly, top, True, roof)
    if not grounded:
        b.flat(poly, bottom, False, skin_of(v.get("soffit"), skin), 0.7)


def pyramid(b, it, ring, name):
    """A hipped roof from a plan at height z up to a point: apex [x, z] (default the centroid) at height top."""
    pts = plan_of(it["plan"], ring) if "plan" in it else rectangle(it)
    poly = ccw(pts, name)
    ax, az = it.get("apex", [poly.centroid.x, poly.centroid.y])
    apex = np.array([ax, it["top"], az])
    for p, q in zip(pts, np.roll(pts, -1, 0), strict=True):
        a, c = np.array([p[0], it["z"], p[1]]), np.array([q[0], it["z"], q[1]])
        w = float(np.hypot(*(q - p)))
        normal = np.cross(c - a, apex - a)
        slope = float(np.linalg.norm(normal)) / w
        b.poly(skin_of(it["skin"]), [a, c, apex], normal if normal[1] > 0 else -normal, [[0, 0], [w, 0], [w / 2, slope]])


def cylinder(b, it, ring, name):
    """An upright drum: centre, r, z [from, to]."""
    (cx, cz), (z0, z1), r, sides = it["centre"], it["z"], it["r"], it.get("sides", 10)
    a = np.linspace(0, 2 * np.pi, sides + 1)[:-1]
    pts = np.c_[cx + r * np.cos(a), cz - r * np.sin(a)]
    for p, q in zip(pts, np.roll(pts, -1, 0), strict=True):
        path = Path([p, q])
        b.quad(path, 0, path.length, z0, z1, 0, skin_of(it["skin"]))
    b.flat(shapely.Polygon(pts), z1, True, skin_of(it["skin"]))


def vault(b, it, ring, name):
    """A curved shell swept along a plan line: line (left to right seen from outside), s [from, to] on it, profile [[d, z], ...] from the outer edge up and
    over (d inward from the line), skin, under {"t", "skin"} (its lower face and edges), and caps [{"s", "d": [from, to], "z", "skin"}]: upright walls
    square to the line at s, from z up to the shell."""
    path, prof = Path(plan_of(it["line"], ring)), np.array(it["profile"], "float64")
    (s0, s1), skin = it["s"], skin_of(it["skin"])
    stations = [s0, *(float(v) for v in path.s[1:-1] if s0 + 1e-6 < v < s1 - 1e-6), s1]
    rows = []
    for v in stations:
        i, j = path.segment(v - 1e-6), path.segment(v + 1e-6)
        inward = -(path.n[i] + path.n[j]) / (1 + path.n[i] @ path.n[j])
        rows.append((path.at(v, 0.0, j), inward))
    step = np.diff(prof, axis=0)
    run = np.r_[0.0, np.cumsum(np.hypot(*step.T))]
    face = np.c_[-step[:, 1], step[:, 0]] / np.hypot(*step.T)[:, None]
    face = np.r_[face[:1], face[:-1] + face[1:], face[-1:]]
    face /= np.linalg.norm(face, axis=1)[:, None]

    def surface(q):
        return np.array([[[o[0] + m[0] * d, z, o[1] + m[1] * d] for d, z in q] for o, m in rows])

    k, w = len(prof), len(rows)
    a = (np.arange(w - 1)[:, None] * k + np.arange(k - 1)).ravel()
    tri = np.r_[np.c_[a, a + k, a + k + 1], np.c_[a, a + k + 1, a + 1]]
    normal = np.array([[[m[0] * d, z, m[1] * d] for d, z in face] for _, m in rows])
    normal /= np.linalg.norm(normal, axis=2)[..., None]
    uv = np.array([[[v, r] for r in run] for v in stations]).reshape(-1, 2)
    outer = surface(prof)
    b.meshes.setdefault(skin[0], Mesh()).add(outer.reshape(-1, 3), normal.reshape(-1, 3), uv, linear(skin[1]), tri)
    if "under" in it:
        t, low = it["under"]["t"], skin_of(it["under"]["skin"])
        inner = surface(prof - face * t)
        b.meshes.setdefault(low[0], Mesh()).add(inner.reshape(-1, 3), -normal.reshape(-1, 3), uv, linear(low[1]) * [0.7, 0.7, 0.7, 1], tri[:, ::-1])
        for q, r, away in ((outer[0], inner[0], outer[0, 0] - outer[1, 0]), (outer[-1], inner[-1], outer[-1, 0] - outer[-2, 0])):
            for j in range(k - 1):
                b.poly(skin, [q[j], q[j + 1], r[j + 1], r[j]], away, [[run[j], 0], [run[j + 1], 0], [run[j + 1], t], [run[j], t]])
        for j, away in ((0, prof[0] - prof[1]), (-1, prof[-1] - prof[-2])):
            for i in range(w - 1):
                m = rows[i][1]
                c = [outer[i, j], outer[i + 1, j], inner[i + 1, j], inner[i, j]]
                b.poly(skin, c, [m[0] * away[0], away[1], m[1] * away[0]], [[stations[i], 0], [stations[i + 1], 0], [stations[i + 1], t], [stations[i], t]])
    for c in it.get("caps", []):
        i, (d0, d1), z = path.segment(c["s"]), c["d"], c["z"]
        o, m = path.at(c["s"], 0.0), -path.n[i]
        under = shapely.Polygon([(prof[0, 0], z), *prof, (prof[-1, 0], z)]).intersection(shapely.box(d0, z, d1, 1e4))
        if c["s"] > (s0 + s1) / 2:
            on_wall(b, Path([o, o + m]), under, 0.0, 0.0, 0.0, skin_of(c["skin"]))
        else:
            on_wall(b, Path([o + m, o]), shapely.affinity.scale(under, -1, 1, origin=(0.5, 0)), 0.0, 0.0, 0.0, skin_of(c["skin"]))


def decal(b, it, ring, name):
    """A flat patch on a roof: plan at height z (keep it 0.03 m above the roof it lies on)."""
    b.flat(shapely.Polygon(plan_of(it["plan"], ring) if "plan" in it else rectangle(it)), it["z"], True, skin_of(it["skin"]))


def cube(b, it, ring, name):
    """A cube sign with a letter on its four sides: centre, size (edge, m), z (its underside), yaw, letter, skin, ink."""
    pts = rectangle({**it, "size": [it["size"]] * 2})
    z0, e = it["z"], it["size"]
    b.flat(shapely.Polygon(pts), z0 + e, True, skin_of(it["skin"]))
    b.flat(shapely.Polygon(pts), z0, False, skin_of(it["skin"]), 0.7)
    for p, q in zip(pts, np.roll(pts, -1, 0), strict=True):
        path = Path([p, q])
        b.quad(path, 0, e, z0, z0 + e, 0, skin_of(it["skin"]))
        text(b, path, {"text": it["letter"], "centre": e / 2, "z": z0 + e * 0.22, "h": e * 0.56, "weight": 0.2, "skin": it["ink"], "d": -0.02}, None)


def rail(b, it, ring, name):
    """A free-standing guard along a plan line: line, z ("ground" or world y), the rest as the wall part `railing`."""
    path = Path(plan_of(it["line"], ring))
    railing(b, path, {"s": [0.0, path.length], "d": 0.0, **{k: v for k, v in it.items() if k in ("z", "h", "c", "pitch", "glass")}}, None)


ITEMS = {f.__name__: f for f in (volume, pyramid, cylinder, vault, decal, cube, rail)}


def dress(b, spec, ring):
    """Adds one building (an exteriors/*.json entry) to the builder: its volumes, then its items (ITEMS)."""
    for v in spec["volumes"]:
        name = f"{spec['label']}: {v['id']}"
        for entry in (v, *v.get("walls", [])):
            if entry.get("confidence") not in CONFIDENCE or not entry.get("basis"):
                raise ValueError(f"{name}: every volume and wall says how it is known: confidence ({', '.join(CONFIDENCE)}) and basis")
        volume(b, v, ring, name)
    for it in spec.get("items", []):
        ITEMS[it["kind"]](b, it, ring, f"{spec['label']}: {it['kind']}")
