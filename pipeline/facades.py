"""Stage 7b, facades: the exteriors of every building in the slice as render-only geometry, facades.glb (role render, estimated).

python -I facades.py <campus.osm> <crossval.json> <agent.json> <hrdem_dir> <out_dir>

Reads terrain.glb and buildings.glb from out_dir (both must record the bake inputs of this run), facades.json (textures, materials and the CITE walkway
massing) and one exteriors/<building>.json per building, written in the grammar of exterior.py. facades.glb takes the place of buildings.glb on screen;
buildings.glb stays the source of collision.glb and of the lidar checks. The exteriors cover each building's whole OSM footprint, also where it leaves
the slice, so no cut face shows. One node per material holds every building; textures are generated here, deterministically, and embedded.
The checks tie the drawing to what is measured: every footprint in the slice has an exterior, what the written file shows at a walker's height is what
collision.glb blocks, no exposed wall is blank or missing, every flat roof is at the lidar's height, nothing reaches further than an eave outside its
footprint, and the budgets hold.
The result is merged into <out_dir>/bake_report.json; a failed check exits 1.
"""

import collections
import glob
import hashlib
import json
import os
import struct
import sys
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely
from scipy import ndimage

import buildings
import collision
import exterior
import frame
import glb
import osmgeom
import terrain

GENERATOR = "seneca-simulator pipeline/facades.py"
# Positions sit on a 1 cm grid: the whole buildings span more than the 5 mm grid of ground.glb can hold.
GRID_M = np.array([0.01, 0.01, 0.01])
BUDGET = {"nodes": 16, "triangles": 120_000, "bytes": 4_500_000}
# A wall at a walker's height may differ from the collision wall by this much, a flat roof from the lidar as in buildings.G2, an eave from the footprint.
WALK_TOL_M = 0.35
# A door may stand this far back in a wall that is solid at its face; the heights are a walker's shins and chest (a low eave may pass over the head).
NICHE_M = 0.6
WALK_M = (0.6, 1.0)
# How deep an opening in a wall may go before something must be drawn behind it: CITE's walkway and terraces.
DEEP_M = 8.0
# Plain wall one glance takes for a placeholder.
BLANK_M2 = 25.0
EAVE_M = 4.0
ROOF_PX = 25


def png(rgb):
    """An 8-bit RGB PNG of an (h, w, 3) uint8 array: every row Up-filtered, zlib level 9, no metadata, so equal pixels always give equal bytes."""
    h, w, _ = rgb.shape
    rows = rgb.reshape(h, w * 3).astype(np.int16)
    up = rows.copy()
    up[1:] -= rows[:-1]
    data = np.concatenate([np.full((h, 1), 2, np.uint8), (up % 256).astype(np.uint8)], 1).tobytes()
    chunk = lambda kind, body: struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(data, 9)) + chunk(b"IEND", b"")


def specs(folder=terrain.EXTERIORS):
    """{OSM id (string): exterior} from every file of exteriors/; a file may hold several buildings."""
    out = {}
    for path in sorted(glob.glob(f"{folder}/*.json")):
        for key, spec in json.load(open(path)).items():
            if key in out:
                raise ValueError(f"{path}: building {key} is already described in another file")
            out[key] = spec
    return out


def to_plan(g):
    """An EPSG:2952 geometry on the runtime's plan axes (x, z)."""
    return shapely.transform(g, lambda c: np.column_stack(frame.to_world(c[:, 0], c[:, 1], np.zeros(len(c)))[::2]))


def ring_of(g):
    """The outer ring of a footprint, world (x, z), counter-clockwise on a north-up map; its first vertex is the south-westernmost, so numbers are stable."""
    if g.geom_type != "Polygon":
        raise ValueError(f"a {g.geom_type} footprint has no single ring")
    c = np.asarray(shapely.orient_polygons(to_plan(g), exterior_cw=True).exterior.coords)[:-1]
    return np.roll(c, -int(np.argmax(c[:, 1] - c[:, 0])), 0)


def sampler(grid, T):
    """height(x, z) in world y of a lidar grid, bilinear between its pixel centres."""

    def height(x, z):
        e, n, _ = frame.from_world(np.atleast_1d(x), 0.0, np.atleast_1d(z))
        px, py = terrain.bake_to_dtm(e, n)
        col, row = (np.asarray(px) - T.c) / T.a - 0.5, (np.asarray(py) - T.f) / T.e - 0.5
        return ndimage.map_coordinates(grid, [row, col], order=1, mode="nearest") - frame.ORIGIN_H

    return height


def plans(spec, ring):
    """[(volume, shapely plan)] of one exterior, its item volumes included."""
    out = []
    for v in (*spec["volumes"], *(i for i in spec.get("items", []) if i["kind"] == "volume")):
        out.append((v, shapely.Polygon(exterior.plan_of(v["plan"], ring) if "plan" in v else exterior.rectangle(v))))
    return out


def shells(spec, ring):
    """The curved roofs of a building as (id, plan polygon, crown height); a vault's profile runs inward, to the right of its line on (x, z)."""
    out = []
    for it in spec.get("items", []):
        if it["kind"] == "vault" and it["profile"][-1][0] - it["profile"][0][0] > 1.0 and "id" in it:
            line = shapely.LineString(exterior.plan_of(it["line"], ring))
            out.append((it["id"], line.buffer(-it["profile"][-1][0], cap_style="flat", single_sided=True), max(z for _, z in it["profile"])))
    return out


def build(entries, ground, columns=()):
    """The builder holding every building: entries {id: (spec, ring)}, columns [(plan polygon, top, skin)] of the covered walkway (facades.json)."""
    b = exterior.Builder(ground)
    for spec, ring in entries.values():
        exterior.dress(b, spec, ring)
    for plan, top, skin in columns:
        c = np.asarray(shapely.orient_polygons(plan, exterior_cw=True).exterior.coords)
        low = float(np.min(ground(c[:, 0], c[:, 1]))) - 0.3
        for p, q in zip(c[:-1], c[1:], strict=True):
            path = exterior.Path([p, q])
            b.quad(path, 0, path.length, low, top, 0, skin)
    return b


def nodes_of(b, materials, textures, inputs):
    """[(name, pos, tri, extras, material, attrs)]: one node per material."""
    out = []
    for name, mesh in sorted(b.meshes.items()):
        m = materials[name]
        pos, tri, attrs = mesh.arrays()
        look = {"metallic": m["metallic"], "roughness": m["roughness"]}
        if "texture" in m:
            look |= {"texture": m["texture"], "tile": textures[m["texture"]]["tile_m"]}
        extras = {
            "inputs": inputs,
            "material": name,
            "shadow": m["shadow"],
            "estimated": True,
            "height_source": "exteriors/*.json: layout read from photos on the OSM footprint and the lidar roof heights (each wall says how it is known)",
        }
        out.append((f"exterior/{name}", pos, tri, extras, (name, [1.0, 1.0, 1.0, 1.0], look), attrs))
    return out


def soup(data):
    """All triangles of the nodes glb.read gives, (n, 3, 3) world."""
    return np.concatenate([p[t].astype("float64") for _, p, t, _ in data])


def strikes(v, p0, p1):
    """For each world segment p0[i] -> p1[i] whether it crosses one of the triangles v."""
    return collision.hits(v.reshape(-1, 3), np.arange(3 * len(v)).reshape(-1, 3), p0, p1)


def level(xz, y):
    return np.stack([xz[:, 0], y, xz[:, 1]], 1)


def check_walls(v, solids, area, ground):
    """The triangles v of facades.glb at a walker's body heights inside the slice, against the plan collision.glb blocks (world x, z). Every 0.5 m along a
    solid's edge something must be drawn from WALK_TOL_M in front of it to NICHE_M behind, and nothing may be drawn more than WALK_TOL_M in front."""
    inner = area.buffer(-1.0)
    grown = solids.buffer(WALK_TOL_M, join_style="mitre")
    edge, out = collision.across(solids.boundary.intersection(inner), 0.5)
    clear = (
        shapely.distance(shapely.points(edge), shapely.multipoints(shapely.get_coordinates(solids))) > 0.1
    )  # a corner faces two ways, and is drawn to the dm
    edge, out = edge[clear], out[clear]
    out = np.where(shapely.contains_xy(solids, *(edge + 0.02 * out).T)[:, None], -out, out)
    y = ground(*edge.T)
    normal = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])
    middle = v.mean(1)
    rise = ground(middle[:, 0], middle[:, 2])
    rows = []
    for h in WALK_M:
        bare = ~strikes(v, level(edge + WALK_TOL_M * out, y + h), level(edge - NICHE_M * out, y + h))
        rows += [{"what": "solid, not drawn", "at": np.round(p, 1).tolist(), "height_m": h} for p in edge[bare]]
        r = v[:, :, 1] - (rise + h)[:, None]
        ends, of = [], []
        for a, b in ((0, 1), (1, 2), (2, 0)):
            cut = np.flatnonzero((r[:, a] * r[:, b] < 0) & (np.abs(normal).sum(1) > 0))
            ends.append((v[cut, a] + (v[cut, b] - v[cut, a]) * (r[cut, a] / (r[cut, a] - r[cut, b]))[:, None])[:, [0, 2]])
            of.append(cut)
        ends, of = np.concatenate(ends), np.concatenate(of)
        pairs = ends[np.argsort(of, kind="stable")]  # a plane that misses the corners cuts two edges of a triangle
        across = shapely.linestrings(pairs.reshape(-1, 2, 2))
        across = across[shapely.intersects(across, inner) & ~shapely.covers(grown, across)]
        stray = shapely.difference(shapely.intersection(across, inner), grown)
        stray = stray[shapely.length(stray) > 0.01]
        rows += [{"what": "drawn, not solid", "at": np.round(shapely.get_coordinates(p).mean(0), 1).tolist(), "height_m": h} for p in stray]
    return {"tolerance_m": WALK_TOL_M, "samples": len(edge), "rows": rows, "pass": len(edge) > 0 and not rows}


def check_roofs(entries, dsm_at, area):
    """Each volume's roof against the lidar DSM median over the part of it that nothing higher covers, inside the slice; flat roofs only, as G2.
    A curved roof is held to its crown: the top against the 90th percentile."""
    rows = []
    inner = area.buffer(-1.0)
    for key, (spec, ring) in entries.items():
        curved = shells(spec, ring)
        roofs = [(v.get("id", "item"), plan, v["top"]) for v, plan in plans(spec, ring)] + curved
        for name, plan, top in roofs:
            higher = [p for _, p, other in roofs if other > top + 0.05]
            seen = plan.difference(shapely.union_all(higher)).buffer(-buildings.ERODE_M).intersection(inner)
            if seen.is_empty:
                continue
            x0, z0, x1, z1 = seen.bounds
            gx, gz = (g.ravel() for g in np.meshgrid(np.arange(x0, x1, 1.0), np.arange(z0, z1, 1.0)))
            keep = shapely.contains_xy(seen, gx, gz)
            if keep.sum() < ROOF_PX:
                continue
            p10, p50, p90 = np.percentile(dsm_at(gx[keep], gz[keep]), [10, 50, 90])
            crown = any(name == c[0] for c in curved)
            error = top - float(p90 if crown else p50)
            rows.append(
                {
                    "building": key,
                    "volume": name,
                    "top": top,
                    "error_m": round(error, 2),
                    "flat": crown or bool(p90 - p10 <= buildings.G2["flat_spread_m"]),
                }
            )
    flat = [abs(r["error_m"]) for r in rows if r["flat"]]
    limit = buildings.G2["roof_minus_dsm_p50_m"]
    return {"flat_roofs": len(flat), "max_abs_error_m": max(flat, default=None), "threshold_m": limit, "rows": rows, "pass": bool(flat) and max(flat) <= limit}


def check_surfaces(entries, v, area, ground):
    """The exposed walls inside the slice (world x, z) that nothing is drawn on: over BLANK_M2 of plain skin fails unless the wall's `plain` says what shows
    that it really is plain. So does as much wall behind which facades.glb (its triangles v) shows no front face within DEEP_M: a hole, whatever the spec
    says. Exposed is above the ground and above any volume that stands against the wall."""
    faces = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])[:, [0, 2]]
    solid = [(v, plan) for spec, ring in entries.values() for v, plan in plans(spec, ring)]
    rows = []
    for key, (spec, ring) in entries.items():
        for volume in spec["volumes"]:
            pts = exterior.plan_of(volume["plan"], ring) if "plan" in volume else exterior.rectangle(volume)
            n = len(pts)
            edges = {(w["from"] + k) % n: w for w in volume.get("walls", []) for k in range((w["to"] - w["from"]) % n or n)}
            bare, holes = collections.Counter(), collections.Counter()
            for i in range(n):
                w = edges.get(i, {})
                name = f"{w['from']}-{w['to']}" if w else f"{i}-{(i + 1) % n}"
                path = exterior.Path([pts[i], pts[(i + 1) % n]])
                rays = []
                for s in np.arange(0.25, path.length, 0.5):
                    q = shapely.Point(*path.at(s, -0.3))
                    if area.contains(q):
                        low = max([float(ground(q.x, q.y)[0]), *(o["top"] for o, plan in solid if o is not volume and plan.contains(q))])
                        low = max(low, volume["bottom"]) if volume.get("bottom", "ground") != "ground" else low
                        if not (w.get("parts") or w.get("open") or w.get("plain")):
                            bare[name] += 0.5 * max(0.0, volume["top"] - low)
                        rays += [(q.x, y, q.y) for y in np.arange(low + 0.25, volume["top"], 0.5)]
                if rays:
                    front, inward = np.array(rays), np.array([-path.n[0][0], 0.0, -path.n[0][1]]) * DEEP_M
                    holes[name] += 0.25 * int((~strikes(v[faces @ path.n[0] > 0], front, front + inward)).sum())
            for what, found in (("blank_m2", bare), ("undrawn_m2", holes)):
                rows += [{"building": key, "volume": volume["id"], "wall": k, what: round(m2, 1)} for k, m2 in found.items() if m2 > BLANK_M2]
    return {"limit_m2": BLANK_M2, "rows": rows, "pass": bool(entries) and not rows}


def check(path, entries, footprints, solids, area, ground, dsm_at):
    """facades.glb read back and its specs, against the footprints {id: EPSG:2952 polygon} in the slice, the collision solids and the lidar."""
    data = glb.read(path)
    pos, v = np.concatenate([p for _, p, _, _ in data]).astype("float64"), soup(data)
    allowed = shapely.union_all([solids, *(shapely.Polygon(ring) for _, ring in entries.values())]).buffer(EAVE_M)
    outside = int((~shapely.contains_xy(allowed, pos[:, 0], pos[:, 2])).sum())
    triangles, size = sum(len(t) for _, _, t, _ in data), os.path.getsize(path)
    missing = sorted(k for k in footprints if k not in entries)
    return {
        "complete": {"buildings": len(entries), "without_exterior": missing, "pass": not missing},
        "walls": check_walls(v, solids, area, ground),
        "surfaces": check_surfaces(entries, v, area, ground),
        "roofs": check_roofs(entries, dsm_at, area),
        "eaves": {"outside_vertices": outside, "limit_m": EAVE_M, "pass": outside == 0},
        "budget": {
            "nodes": len(data),
            "triangles": triangles,
            "bytes": size,
            "limit": BUDGET,
            "pass": len(data) <= BUDGET["nodes"] and triangles <= BUDGET["triangles"] and size <= BUDGET["bytes"],
        },
    }


def confidence(entries):
    """Per building, how many of its volumes and walls are observed, inferred or estimated."""
    count = lambda spec: collections.Counter(x["confidence"] for v in spec["volumes"] for x in (v, *v.get("walls", [])))
    return {key: {"label": spec["label"], **{c: count(spec)[c] for c in exterior.CONFIDENCE}} for key, (spec, _) in entries.items()}


def scene(osm, area, config, folder=terrain.EXTERIORS):
    """The exteriors of the buildings that reach the slice, {id: (spec, ring of the whole footprint)}, and the walkway columns facades.json stands there."""
    found, wanted = {str(i): p for i, p, _, _ in buildings.footprints(osm, area)}, specs(folder)
    stray = sorted(set(wanted) - set(found))
    if stray:
        raise ValueError(f"exteriors/ describes {stray}, which are not in the slice")
    whole = {str(i): g for i, g, _ in buildings.outlines(osm) if str(i) in found}
    entries = {k: (wanted[k], ring_of(whole[k])) for k in found if k in wanted}
    columns = []
    for node, rec in buildings.recesses(osm, area, config["buildings"]):
        key = node.split(":")[1]
        if key in entries:
            look = entries[key][0]["walkway_columns"]
            columns += [(to_plan(g), look["top"], exterior.skin_of(look["skin"])) for g in rec["columns"]]
    return found, entries, columns


def main(osm_path, crossval_path, agent_path, hrdem_dir, out_dir):
    area = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    osm = osmgeom.load(osm_path)
    inputs = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path)
    for name in ("terrain.glb", "buildings.glb"):
        if not all(terrain.same_inputs(extras, inputs) for *_, extras in glb.read(f"{out_dir}/{name}")):
            raise ValueError(f"stale {out_dir}/{name}: baked from other inputs than this run; re-run make bake")
    config = json.load(open(terrain.FACADES))
    dtm, dsm, T = buildings.load_lidar(hrdem_dir)
    ground = sampler(dtm, T)
    footprints, entries, columns = scene(osm, area, config)
    b = build(entries, ground, columns)
    textures = {config["materials"][m]["texture"] for m in b.meshes if "texture" in config["materials"][m]}
    pngs = {name: png(exterior.texture(name, config["textures"][name])) for name in sorted(textures)}
    path = f"{out_dir}/facades.glb"
    glb.write(path, nodes_of(b, config["materials"], config["textures"], inputs), GENERATOR, textures=pngs, quantize=True, grid_m=GRID_M)
    solids = collision.walls(osm, area, json.load(open(agent_path))["passage"])[0]
    checks = check(path, entries, footprints, to_plan(solids), to_plan(area), ground, sampler(dsm, T))
    with open(path, "rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    report_path = f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    report["facades"] = {
        "sources": ["osm", terrain.SOURCE],
        "contents": "render-only exteriors of every building in the slice (estimated, see exteriors/*.json)",
        "confidence": confidence(entries),
        "mesh": {"nodes": checks["budget"]["nodes"], "triangles": checks["budget"]["triangles"]},
        "textures": {name: {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()} for name, data in pngs.items()},
        "glb": {"file": "facades.glb", "bytes": checks["budget"]["bytes"], "sha256": sha},
        "checks": checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("facades", {k: {a: v for a, v in c.items() if a != "rows" or not c["pass"]} for k, c in checks.items()})
    return 0 if all(c["pass"] for c in checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
