"""Stage 7b, facades: the CITE south wall as render-only geometry, facades.glb (role render, estimated).

python -I facades.py <campus.osm> <crossval.json> <agent.json> <hrdem_dir> <out_dir>

Reads terrain.glb and buildings.glb from out_dir (both must record the bake inputs of this run, facades.json included) and facades.json (terrain.FACADES).
The massing (recess, columns, canopy) is the one buildings.py baked into buildings.glb and collision.glb; this stage only dresses it and writes nothing
the player collides with.

Grammar, per wall in facades.json: wall -> parts, in the wall frame (s along the chord from the west end, d inward from it, z in metres above the ground at
s = 0, or "ground" / "soffit"). Parts: `canopy_edge` (fascia box on the slab front), `soffit`, `plane` and `glazing` (quads on the glass line, bottom edge
following the terrain), `box` (a projecting panel box), `louvre` (a band of thin blades), plus the massing's columns. Each is merged into one node per
building and material. Every vertex carries a normal and a UV in tile units: metres divided by the texture's tile_m. The textures are generated here,
deterministically, and embedded in the GLB.
The checks read facades.glb back: column centres against the stations, every vertex inside the wall's box, and the draw-call and triangle budgets.
The result is merged into <out_dir>/bake_report.json; a failed check exits 1.
"""

import hashlib
import json
import os
import struct
import sys
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely

import buildings
import collision
import frame
import glb
import osmgeom
import terrain

# Decoration sits this far off the surface it dresses, so no face is coplanar with a massing face (no z-fighting at 100 m).
OFFSET_M = 0.04
SINK_M = 0.1
STATION_TOL_M = 0.5
BUDGET = {"nodes": 8, "triangles": 30_000}
GENERATOR = "seneca-simulator pipeline/facades.py"
UP = np.array([0.0, 1.0, 0.0])


def png(rgb):
    """An 8-bit RGB PNG of an (h, w, 3) uint8 array: every row Up-filtered, zlib level 9, no metadata, so equal pixels always give equal bytes."""
    h, w, _ = rgb.shape
    rows = rgb.reshape(h, w * 3).astype(np.int16)
    up = rows.copy()
    up[1:] -= rows[:-1]
    data = np.concatenate([np.full((h, 1), 2, np.uint8), (up % 256).astype(np.uint8)], 1).tobytes()
    chunk = lambda kind, body: struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(data, 9)) + chunk(b"IEND", b"")


def texture(name, spec):
    """A tileable size x size image (RGB uint8). glass: sky-blue reflection, mullion lines on two edges; terracotta: vertical wood-look boards; metal:
    blue-grey standing seams."""
    n, rng = spec["size"], np.random.default_rng(spec["seed"])
    y, x = np.mgrid[0:n, 0:n].astype("float64")
    if name == "glass":
        sheen = 0.5 + 0.5 * np.cos(2 * np.pi * y / n)
        img = np.stack([52 + 18 * sheen, 82 + 26 * sheen, 108 + 30 * sheen], -1)
        img[(x < 5) | (y < 5)] = (150, 158, 162)
    elif name == "terracotta":
        boards = 4
        per = n // boards
        tone = rng.integers(-14, 15, boards)[(x // per).astype(int)]
        grain = rng.integers(-4, 5, n)[x.astype(int)]
        img = np.stack([178 + tone + grain, 104 + tone + grain, 68 + tone // 2 + grain], -1)
        img[(x % per) < 2] = (88, 52, 36)
    elif name == "metal":
        wave = 10 * np.cos(2 * np.pi * y / n)
        img = np.stack([96 + wave, 112 + wave, 132 + wave], -1)
        img[(x % (n // 5)) < 3] += 34
    else:
        raise ValueError(f"no generator for texture {name}")
    return np.clip(np.rint(img), 0, 255).astype("uint8")


class Mesh:
    """Triangles of one material in world positions, with a normal and a UV per vertex."""

    def __init__(self):
        self.pos, self.nrm, self.uv, self.tri, self.count = [], [], [], [], 0

    def face(self, corners, normal, axes, tile):
        """A convex planar polygon (world corners) facing `normal`, UV = (corner . axes[0], corner . axes[1]) / tile."""
        c, nrm = np.asarray(corners, "float64"), np.asarray(normal, "float64")
        nrm = nrm / np.linalg.norm(nrm)
        if np.cross(c[1] - c[0], c[2] - c[0]) @ nrm < 0:
            c = c[::-1]
        k = len(c)
        self.pos.append(c)
        self.nrm.append(np.tile(nrm, (k, 1)))
        self.uv.append(np.c_[c @ axes[0], c @ axes[1]] / np.asarray(tile, "float64"))
        self.tri.append(np.c_[np.zeros(k - 2, int), np.arange(1, k - 1), np.arange(2, k)] + self.count)
        self.count += k

    def arrays(self):
        return (
            np.concatenate(self.pos).astype("<f4"),
            np.concatenate(self.tri).astype("<u4"),
            {"normal": np.concatenate(self.nrm).astype("<f4"), "uv": np.concatenate(self.uv).astype("<f4")},
        )


def world(e, n, h):
    """World position (x, y, z) of EPSG:2952 east, north and a CGVD2013 height."""
    return np.stack(frame.to_world(*np.broadcast_arrays(*(np.asarray(v, "float64") for v in (e, n, h)))), -1)


def horizontal(plan):
    """World direction of an EPSG:2952 plan vector (east, north)."""
    return np.array([plan[0], 0.0, -plan[1]])


class Wall:
    """One wall of a footprint: its chord frame, the terrain under it, and the heights of its covered walkway."""

    def __init__(self, poly, spec, rec, walkway, ground):
        self.spec, self.rec, self.ground = spec, rec, ground
        self.a, self.u, self.n, self.length = rec["frame"]
        self.depth = spec["massing"]["recess"]["depth_m"]
        self.roof, self.ceiling = walkway["roof_m"], walkway["ceiling_m"]
        self.bend = buildings.wall_bend(poly, spec["wall"], rec["frame"])
        self.true_wall = np.asarray(poly.exterior.coords)[:-1][spec["wall"]["vertices"]]
        self.u3, self.n3 = horizontal(self.u), horizontal(self.n)
        self.datum = float(self.ground(*self.at(0.0, 0.0))[0])

    def at(self, s, d):
        """EPSG:2952 (east, north) arrays of chord station s and depth d (metres inward)."""
        p = self.a[:, None] + self.u[:, None] * np.atleast_1d(s) - self.n[:, None] * np.atleast_1d(d)
        return p[0], p[1]

    def point(self, s, d, z):
        return world(*self.at(s, d), z)

    def height(self, z, s, d=0.0):
        """Absolute heights of a part's z at stations s: metres above the datum, or "ground" / "soffit"."""
        if z == "soffit":
            return np.full(np.shape(s), self.ceiling - OFFSET_M)
        if z == "ground":
            return self.ground(*self.at(s, d)) - SINK_M
        return np.full(np.shape(s), self.datum + z)


def canopy_edge(wall, part, out):
    """The fascia: a box hugging the slab front along the true wall, out_m proud, from just below the soffit to lip_m above the roof."""
    lo, hi = wall.ceiling - part["out_m"], wall.roof + part["lip_m"]
    for p, q in zip(wall.true_wall[:-1], wall.true_wall[1:], strict=True):
        edge = (q - p) / np.hypot(*(q - p))
        out_n = np.array([edge[1], -edge[0]])
        p2, q2 = p + out_n * part["out_m"], q + out_n * part["out_m"]
        along, outward = horizontal(edge), horizontal(out_n)
        out["mesh"].face([world(*p2, lo), world(*q2, lo), world(*q2, hi), world(*p2, hi)], outward, (along, UP), out["tile"])
        out["mesh"].face([world(*p, lo), world(*q, lo), world(*q2, lo), world(*p2, lo)], -UP, (along, outward), out["tile"])
        out["mesh"].face([world(*p, hi), world(*q, hi), world(*q2, hi), world(*p2, hi)], UP, (along, outward), out["tile"])


def soffit(wall, part, out):
    """The underside of the canopy slab, from the true wall to the glass line."""
    z = wall.ceiling - OFFSET_M
    for (s0, _), (s1, _), p, q in zip(wall.bend[:-1], wall.bend[1:], wall.true_wall[:-1], wall.true_wall[1:], strict=True):
        out["mesh"].face([world(*p, z), world(*q, z), wall.point(s1, wall.depth, z)[0], wall.point(s0, wall.depth, z)[0]], -UP, (wall.u3, wall.n3), out["tile"])


def strip(wall, part, out):
    """A plane or glazing on the glass line, in 1 m quads so the bottom edge follows the terrain."""
    s0, s1 = part["s"]
    stations = np.unique(np.r_[np.arange(s0, s1, 1.0), s1])
    d = wall.depth - OFFSET_M
    bottom, top = wall.height(part["z"][0], stations, d), wall.height(part["z"][1], stations, d)
    P = lambda i, z: wall.point(stations[i], d, z[i])[0]
    for i in range(len(stations) - 1):
        out["mesh"].face([P(i, bottom), P(i + 1, bottom), P(i + 1, top), P(i, top)], wall.n3, (wall.u3, UP), out["tile"])


def box(wall, part, out, blade=False):
    """A panel box between stations s, depths d and heights z (above the datum); no back face. A blade also drops its two end faces."""
    (s0, s1), (d0, d1), (z0, z1) = part["s"], part["d"], part["z"]
    z0, z1 = wall.datum + z0, wall.datum + z1
    P = lambda s, d, z: wall.point(s, d, z)[0]
    m, tile, across = out["mesh"], out["tile"], -wall.n3  # across: from the wall line towards the glass
    m.face([P(s0, d0, z0), P(s1, d0, z0), P(s1, d0, z1), P(s0, d0, z1)], wall.n3, (wall.u3, UP), tile)
    m.face([P(s0, d0, z1), P(s1, d0, z1), P(s1, d1, z1), P(s0, d1, z1)], UP, (wall.u3, across), tile)
    m.face([P(s0, d0, z0), P(s1, d0, z0), P(s1, d1, z0), P(s0, d1, z0)], -UP, (wall.u3, across), tile)
    if blade:
        m.face([P(s0, d1, z0), P(s1, d1, z0), P(s1, d1, z1), P(s0, d1, z1)], -wall.n3, (wall.u3, UP), tile)
    else:
        m.face([P(s0, d0, z0), P(s0, d1, z0), P(s0, d1, z1), P(s0, d0, z1)], -wall.u3, (across, UP), tile)
        m.face([P(s1, d0, z0), P(s1, d1, z0), P(s1, d1, z1), P(s1, d0, z1)], wall.u3, (across, UP), tile)


def louvre(wall, part, out):
    """Blades blade_m = (depth, thickness) thick, one every pitch_m from z[0] to z[1], centred at depth d."""
    depth, thick = part["blade_m"]
    for z in np.arange(part["z"][0], part["z"][1] + 1e-9, part["pitch_m"]):
        box(wall, {"s": part["s"], "d": [part["d"] - depth / 2, part["d"] + depth / 2], "z": [z, z + thick]}, out, blade=True)


def columns(wall, out):
    """The massing's column polygons as walls from the terrain to the soffit (their tops are hidden by the slab)."""
    for col in wall.rec["columns"]:
        ring = np.asarray(shapely.orient_polygons(col).exterior.coords)
        for p, q in zip(ring[:-1], ring[1:], strict=True):
            e = (q - p) / np.hypot(*(q - p))
            bp, bq = wall.ground(*p[:, None])[0] - SINK_M, wall.ground(*q[:, None])[0] - SINK_M
            out["mesh"].face(
                [world(*p, bp), world(*q, bq), world(*q, wall.ceiling), world(*p, wall.ceiling)],
                horizontal(np.array([e[1], -e[0]])),
                (horizontal(e), UP),
                out["tile"],
            )


PARTS = {"canopy_edge": canopy_edge, "soffit": soffit, "plane": strip, "glazing": strip, "box": box, "louvre": louvre}


def dress(wall, spec, materials, textures):
    """{material name: Mesh} for one wall: its columns (white) and every part of its facades.json entry."""
    meshes = {}

    def target(name):
        tex = materials[name].get("texture")
        return {"mesh": meshes.setdefault(name, Mesh()), "tile": textures[tex]["tile_m"] if tex else (1.0, 1.0)}

    columns(wall, target("white"))
    for part in spec["parts"]:
        PARTS[part["kind"]](wall, part, target(part["material"]))
    return meshes


def walls_of(osm, area, specs, nodes, ground):
    """{building node: Wall} for every footprint facades.json dresses; a configured building that is not in the slice raises."""
    walkways = {name: extras["walkway"] for name, _, _, extras in nodes}
    recs = dict(buildings.recesses(osm, area, specs))
    out = {
        f"bld:{i}": Wall(poly, specs[str(i)], recs[f"bld:{i}"], walkways[f"bld:{i}"], ground)
        for i, poly, _, _ in buildings.footprints(osm, area)
        if f"bld:{i}" in recs
    }
    missing = sorted(f"bld:{i}" for i, s in specs.items() if "massing" in s and f"bld:{i}" not in out)
    if missing:
        raise ValueError(f"facades.json describes {missing}, which are not in the slice")
    return out


def build(walls, materials, textures, inputs):
    """[(name, pos, tri, extras, material, attrs)]: one node per building and material."""
    meshes = []
    for node, wall in walls.items():
        for name, mesh in sorted(dress(wall, wall.spec, materials, textures).items()):
            m = materials[name]
            pos, tri, attrs = mesh.arrays()
            extras = {
                "osm_id": int(node.split(":")[1]),
                "inputs": inputs,
                "material": name,
                "shadow": m["shadow"],
                "estimated": True,
                "height_source": "facades.json: layout read from photos, heights on the lidar roof and the OSM wall (estimated, not surveyed)",
            }
            look = {k: m[k] for k in ("metallic", "roughness", "texture") if k in m}
            meshes.append((f"{node}/{name}", pos, tri, extras, (name, m["rgba"], look), attrs))
    return meshes


def check(path, walls):
    """facades.glb read back: each column's centre (centroid of its baked vertices) against its station, every vertex inside its wall's box, the budgets."""
    data = glb.read(path)
    nodes = {name: pos.astype("float64") for name, pos, _, _ in data}
    errors, outside = [], 0
    for node, wall in walls.items():
        for name, pos in nodes.items():
            if not name.startswith(node + "/"):
                continue
            e, n, h = frame.from_world(pos[:, 0], pos[:, 1], pos[:, 2])
            rel = np.c_[e - wall.a[0], n - wall.a[1]]
            s, d = rel @ wall.u, -(rel @ wall.n)
            outside += int(((s < -1.0) | (s > wall.length + 1.0) | (d < -0.5) | (d > wall.depth + 0.1) | (h > wall.roof + 0.5) | (h < wall.datum - 12)).sum())
        e, n, _ = frame.from_world(*nodes[f"{node}/white"].T)
        plan = np.c_[e, n]
        c = wall.spec["massing"]["columns"]
        for s in c["stations_m"]:
            centre = np.array(wall.at(s, c["inset_m"])).ravel()
            near = plan[np.hypot(*(plan - centre).T) < 1.2]
            errors.append(float(np.hypot(*(near.mean(0) - centre))) if len(near) else float("inf"))
    triangles = sum(len(t) for _, _, t, _ in data)
    return {
        "stations": {
            "columns": len(errors),
            "max_error_m": round(max(errors, default=float("inf")), 3),
            "tolerance_m": STATION_TOL_M,
            "pass": bool(errors) and max(errors) <= STATION_TOL_M,
        },
        "inside_walls": {"outside_vertices": outside, "pass": outside == 0},
        "budget": {"nodes": len(data), "triangles": triangles, "limit": BUDGET, "pass": len(data) <= BUDGET["nodes"] and triangles <= BUDGET["triangles"]},
    }


def main(osm_path, crossval_path, agent_path, hrdem_dir, out_dir):
    area = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    osm = osmgeom.load(osm_path)
    inputs = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path)
    _, tpos, ttri, textras = glb.read(f"{out_dir}/terrain.glb")[0]
    nodes = glb.read(f"{out_dir}/buildings.glb")
    for name, extras in [("terrain.glb", textras)] + [("buildings.glb", e) for *_, e in nodes]:
        if not terrain.same_inputs(extras, inputs):
            raise ValueError(f"stale {out_dir}/{name}: baked from other inputs than this run; re-run make bake")
    config = json.load(open(terrain.FACADES))
    pngs = {name: png(texture(name, spec)) for name, spec in config["textures"].items()}
    walls = walls_of(osm, area, config["buildings"], nodes, collision.ground_of(tpos, ttri))
    meshes = build(walls, config["materials"], config["textures"], inputs)
    path = f"{out_dir}/facades.glb"
    glb.write(path, meshes, GENERATOR, textures=pngs)
    checks = check(path, walls)
    with open(path, "rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    report_path = f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    report["facades"] = {
        "sources": ["osm", terrain.SOURCE],
        "contents": "render-only dressing of the CITE south wall (estimated, see facades.json)",
        "mesh": {"nodes": len(meshes), "triangles": checks["budget"]["triangles"]},
        "textures": {name: {"bytes": len(b), "sha256": hashlib.sha256(b).hexdigest()} for name, b in sorted(pngs.items())},
        "glb": {"file": "facades.glb", "bytes": os.path.getsize(path), "sha256": sha},
        "checks": checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("facades", report["facades"]["mesh"], {k: c["pass"] for k, c in checks.items()}, "bytes", report["facades"]["glb"]["bytes"])
    return 0 if all(c["pass"] for c in checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
