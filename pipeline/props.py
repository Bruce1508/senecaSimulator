"""Stage 7d, props: the furniture, signs, lamps, rails, vehicles and machines of the slice, props.glb, checked against the ground and everything near them.

python -I props.py <campus.osm> <crossval.json> <agent.json> <hrdem_dir> <out_dir>

props.json lists every object with its model (props_models.py), its place in world (x, z), its heading and what shows it: the City's 2025 orthophoto, a
City or OSM record, a tour picture or a photograph. A `level` model stands plumb at the height under its middle and reaches into the ground around it; the
others lie on the plane through the ground at their feet. The ground is ground.glb's: terrain.glb plus ground.LIFT_M, or the stair, wall or slab there.

A model placed often is stored once and drawn as instances (EXT_mesh_gpu_instancing); the rest is merged into one mesh per material. pack() chooses which,
by bytes saved, inside BUDGET.

solids() gives collision.glb a box around every part of an object that a person would walk into: higher than the player's step, starting under their head.

The checks read props.glb back. Its bounds are world space; the result is merged into <out_dir>/bake_report.json, and a failed check exits 1.
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely

import buildings
import fetch
import frame
import glb
import ground
import osmgeom
import props_models
import terrain

LAYOUT = terrain.PROPS_PLAN
GENERATOR = "seneca-simulator pipeline/props.py"
BUDGET = {"nodes": 32, "bytes": 700_000, "shadow_casters": 14}
EVIDENCE = {"ortho2025", "city", "osm", "tour", "photo"}
CONFIDENCE = {"observed", "inferred", "estimated"}
# Positions of the merged meshes; 65,535 steps of it span the slice.
GRID_M = np.full(3, 0.005)
# A rail is measured to its axis, so its own radius is allowed on top.
PLACED_TOL_M, GROUND_TOL_M, SLOPE_TOL_M, RAIL_TOL_M = 0.006, 0.01, 0.04, 0.05
# How far a model that lies on the ground reaches into it.
SUNK_M = 0.03
# A model's feet are what of it is this close to its lowest point; what starts under HEAD_M is in a person's way.
FEET_M, HEAD_M = 0.12, 1.9
CLEAR_WALK_M, CLEAR_ENTRANCE_M, TRUNK_M = 0.3, 2.0, 0.12
SOLID_TOP_M = 2.2
# Materials that draw shadows, and the least height of an object whose shadow shows.
OPAQUE, SHADOW_MIN_M = ("body", "matte", "metal"), 0.3


class Stand:
    """Height of the drawn ground at world (x, z)."""

    def __init__(self, layout, slice_area, tpos, ttri, osm):
        area = ground.modelled(layout, slice_area)
        self.terrain, self.area = ground.Ground(tpos, ttri, slice_area), area
        shapely.prepare(self.area)
        asphalt = shapely.union_all([g for f, g in ground.paint(layout["features"], area) if f["kind"] in ground.ASPHALT])
        works = ground.structures(layout, area, ground.Ground(tpos, ttri, area), asphalt, ground.walkways(osm, layout, area))[0]
        self.top, self.tree = np.zeros((0, 3, 3)), None
        if works.count:
            t = np.concatenate(works.pos)[np.concatenate(works.tri)]
            up = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
            self.top = t[up[:, 1] > 0.3 * np.linalg.norm(up, axis=1)]
            self.tree = shapely.STRtree(shapely.polygons(self.top[:, :, [0, 2]]))

    def __call__(self, x, z):
        x, z = np.atleast_1d(np.asarray(x, "float64")), np.atleast_1d(np.asarray(z, "float64"))
        p = shapely.points(x, z)
        y = self.terrain.height(x, z) + np.where(shapely.intersects(self.area, p), ground.LIFT_M, 0.0)
        if self.tree is not None:
            i, t = self.tree.query(p, predicate="intersects")
            a, b, c = self.top[t, 0], self.top[t, 1], self.top[t, 2]
            n = np.cross(b - a, c - a)
            np.maximum.at(y, i, a[:, 1] - (n[:, 0] * (x[i] - a[:, 0]) + n[:, 2] * (z[i] - a[:, 2])) / n[:, 1])
        return y


def rectangle(geom):
    """The smallest rectangle around a plan geometry."""
    # GEOS divides by zero, harmlessly, at an edge along an axis; check() refuses positions that are not finite.
    with np.errstate(divide="ignore", invalid="ignore"):
        return shapely.minimum_rotated_rectangle(geom)


def feet(pos):
    """Plan corners of the smallest rectangle around what of a model stands on the ground."""
    low = pos[pos[:, 1] < max(pos[:, 1].min(), 0.0) + FEET_M][:, [0, 2]]
    hull = shapely.convex_hull(shapely.MultiPoint(low))
    if hull.area < 1e-6:
        return shapely.get_coordinates(hull)[[0, -1, 0, -1]]
    return shapely.get_coordinates(rectangle(hull))[:4]


def pose(shape, at, yaw_deg, stand):
    """(rotation, translation) of a model at world (x, z)."""
    turn = props_models.turn(yaw_deg)
    if shape.level:
        return turn, np.array([at[0], stand(*at)[0], at[1]])
    parts = [shape.mesh(m)[0] for m in shape.parts]
    for model, place, yaw in shape.fixed:
        held = props_models.build(model)
        parts += [held.mesh(m)[0] @ props_models.turn(yaw).T + place for m in held.parts]
    corners = feet(np.concatenate(parts))
    xz = corners @ turn[np.ix_([0, 2], [0, 2])].T + at
    a, b, c = np.linalg.lstsq(np.c_[xz - at, np.ones(4)], stand(*xz.T), rcond=None)[0]
    up = np.array([-a, 1.0, -b]) / np.sqrt(a * a + b * b + 1)
    ahead = turn[:, 0] - up * (turn[:, 0] @ up)
    ahead /= np.linalg.norm(ahead)
    return np.stack([ahead, up, np.cross(ahead, up)], 1), np.array([at[0], c, at[1]])


def quaternion(r):
    """xyzw of a rotation matrix; no object here is turned by exactly half a turn about a level axis, where w and y both vanish."""
    w = np.sqrt(max(0.0, 1 + np.trace(r))) / 2
    if w > 1e-3:
        return np.array([r[2, 1] - r[1, 2], r[0, 2] - r[2, 0], r[1, 0] - r[0, 1], 4 * w * w]) / (4 * w)
    y = np.sqrt(max(0.0, 1 + r[1, 1] - r[0, 0] - r[2, 2])) / 2
    return np.array([(r[0, 1] + r[1, 0]) / (4 * y), y, (r[1, 2] + r[2, 1]) / (4 * y), (r[0, 2] - r[2, 0]) / (4 * y)])


class Thing:
    """A placed object: its record, and per material class its world mesh (pos, normal, tri, colour). base: the ground points it is measured from.
    A record with a line is a rail or fence, modelled in the world. owner is the object that holds it as a part, fixed the (rotation, position) of that part."""

    def __init__(self, record, stand, fixed=None, owner=None):
        self.owner = owner or self
        self.record, self.id, self.line = record, record["id"], "line" in record
        if self.line:
            x, z = np.asarray(record["line"], "float64").T
            self.base = np.c_[x, stand(x, z), z]
            if record["model"] == "fence":
                self.shape = props_models.fence(self.base, lambda x, z: float(stand(x, z)[0]), record["heights"])
            else:
                self.shape = props_models.handrail(self.base, record["heights"])
            self.turn, self.at = np.eye(3), np.zeros(3)
        else:
            self.shape = props_models.build(record["model"])
            self.turn, self.at = fixed or pose(self.shape, np.array(record["at"], "float64"), record["yaw_deg"], stand)
            self.base = self.at[None]
        self.paint = props_models.rgba(record["colour"])[:3] if "colour" in record else np.ones(3)

    def rest(self, q):
        """World points of the model's own points q."""
        return q @ self.turn.T + self.at

    def mesh(self, m):
        pos, nrm, tri, colour = self.shape.mesh(m)
        colour = np.c_[colour[:, :3] * self.paint, colour[:, 3]] if m == "body" else colour
        return pos @ self.turn.T + self.at, nrm @ self.turn.T, tri, colour


def weld(pos, nrm, tri, colour):
    """Vertices that agree to the file's precision, stored once."""
    key = np.c_[np.round(pos / glb.MODEL_GRID_M), np.round(nrm * 127), np.round(colour * 255)].astype("int64")
    _, first, index = np.unique(key, axis=0, return_index=True, return_inverse=True)
    return pos[first], nrm[first], index.reshape(-1)[tri], colour[first]


def pack(things, budget=BUDGET):
    """[(node name, class, [things], instanced)]: the (model, class) pairs that save most bytes as instances, and one merged node per class for the rest."""
    groups = {}
    for t in things:
        for m in t.shape.parts:
            groups.setdefault((None if t.line else t.record["model"], m), []).append(t)
    saving = {}
    for (model, m), rows in groups.items():
        if model:
            pos, _, tri, _ = weld(*rows[0].shape.mesh(m))
            vertex, index = 16 * len(pos), 6 * len(tri)
            saving[model, m] = np.inf if m == "body" else len(rows) * (vertex + index) - (vertex + index + 28 * len(rows) + 700)
    ranked = sorted((k for k in saving if saving[k] > 0), key=lambda k: (-saving[k], k))
    alone = ranked[: budget["nodes"] - len(props_models.MATERIALS) + 1]
    merged = {}
    for (model, m), rows in groups.items():
        if (model, m) not in alone:
            merged.setdefault(m, []).extend(rows)
    nodes = [(f"props/{m}", m, sorted(rows, key=lambda t: t.id), False) for m, rows in sorted(merged.items())]
    return nodes + [(f"props/{model}/{m}", m, groups[model, m], True) for model, m in sorted(alone)]


def write(path, things, extras, budget=BUDGET):
    """props.glb. Returns [(node name, thing, first vertex, end)] of what is where in the file as glb.read gives it, and the expected world positions."""
    nodes, rows, expected, weight = [], [], {}, {}
    for name, m, members, instanced in pack(things, budget):
        metallic, roughness, base = props_models.MATERIALS[m]
        if instanced:
            pos, nrm, tri, colour = weld(*members[0].shape.mesh(m))
            each = {"translation": np.array([t.at for t in members]), "rotation": np.array([quaternion(t.turn) for t in members])}
            if m == "body":
                each["colour"] = np.array([t.paint for t in members])
            attrs = {"normal": nrm, "colour": colour, "instances": each}
            world = [pos @ t.turn.T + t.at for t in members]
        else:
            parts = [weld(*t.mesh(m)) for t in members]
            start = np.cumsum([0, *(len(p[0]) for p in parts)])
            pos, nrm, colour = (np.concatenate([p[k] for p in parts]) for k in (0, 1, 3))
            tri = np.concatenate([p[2] + s for p, s in zip(parts, start, strict=False)])
            attrs = {"normal": nrm, "colour": colour}
            world = [p[0] for p in parts]
        ends = np.cumsum([0, *map(len, world)])
        rows += [(name, t, a, b) for t, a, b in zip(members, ends, ends[1:], strict=False)]
        expected[name] = np.concatenate(world)
        c = pos[tri]
        area = np.linalg.norm(np.cross(c[:, 1] - c[:, 0], c[:, 2] - c[:, 0]), axis=1).sum() * (len(members) if instanced else 1)
        tall = max(w[:, 1].max() - t.base[:, 1].min() for w, t in zip(world, members, strict=True)) > SHADOW_MIN_M
        weight[name] = area if m in OPAQUE and tall else 0.0
        base, name_of = list(base), m
        if instanced and np.ptp(colour, axis=0).max() == 0:
            # One colour all over is the material's, not every vertex's.
            base, name_of = colour[0].tolist(), name
            del attrs["colour"]
        look = {"metallic": metallic, "roughness": roughness, **({"blend": True} if m == "clear" else {})}
        nodes.append([name, pos, tri, {} if nodes else dict(extras), (name_of, base, look), attrs])
    casters = sorted((n for n in weight if weight[n] > 0), key=lambda n: -weight[n])[: budget["shadow_casters"]]
    for node in nodes:
        node[3]["shadow"] = node[0] in casters
    glb.write(path, [tuple(n) for n in nodes], GENERATOR, quantize=True, grid_m=GRID_M)
    return rows, expected


def plan(pos, tri, base):
    """What of an object a person can walk into, world (x, z): the outline of its triangles that start under HEAD_M over its base."""
    low = tri[pos[tri][:, :, 1].min(1) < base + HEAD_M]
    if not len(low):
        return shapely.Polygon()
    return shapely.union_all(shapely.convex_hull(shapely.multipoints(pos[low][:, :, [0, 2]]))).buffer(0.02, quad_segs=2)


def outline(thing):
    """plan() of an object as it is modelled."""
    parts = [thing.mesh(m) for m in thing.shape.parts]
    start = np.cumsum([0, *(len(p[0]) for p in parts)])
    pos, tri = np.concatenate([p[0] for p in parts]), np.concatenate([p[2] + s for p, s in zip(parts, start, strict=False)])
    return pos, tri


def boxes(thing, step_height):
    """[(plan ring, bottom, top)] of the parts of an object the player cannot step over; a rail or fence gives one thin box per stretch."""
    if thing.line:
        p, top = thing.base, thing.record["heights"][0]
        out = []
        for a, b in zip(p, p[1:], strict=False):
            n = max(1, int(np.ceil(np.linalg.norm(b - a) / 1.0)))
            q = a + np.linspace(0, 1, n + 1)[:, None] * (b - a)
            for u, v in zip(q, q[1:], strict=False):
                ring = shapely.LineString([u[[0, 2]], v[[0, 2]]]).buffer(0.03, cap_style="flat")
                out.append((ring, min(u[1], v[1]) - buildings.SKIRT_M, max(u[1], v[1]) + top))
        return out
    pos, tri = outline(thing)
    base = float(thing.at[1])
    out = []
    for part in shapely.get_parts(plan(pos, tri, base)):
        inside = pos[shapely.intersects_xy(part, pos[:, 0], pos[:, 2])]
        top = min(float(inside[:, 1].max()), base + SOLID_TOP_M)
        if top - base > step_height:
            out.append((rectangle(part), base - buildings.SKIRT_M, top))
    return out


def obstacles(layout, props, slice_area, tpos, ttri, osm, step_height):
    """boxes() of every object. layout is ground.json, props is props.json."""
    stand = Stand(layout, slice_area, tpos, ttri, osm)
    return [box for t in things(props, stand) if t.owner is t for box in boxes(t, step_height)]


def solids(parts):
    """The obstacles as closed boxes for collision.glb: world positions and triangles."""
    prisms = []
    for ring, bottom, top in parts:
        x, z = shapely.get_coordinates(ring).T
        e, n, _ = frame.from_world(x, 0.0, z)
        prisms.append(buildings.prism(shapely.Polygon(np.c_[e, n]), bottom + frame.ORIGIN_H, top + frame.ORIGIN_H, floor=True))
    return buildings.merge(prisms) if prisms else (np.zeros((0, 3)), np.zeros((0, 3), int))


def things(props, stand):
    """Every object and line of props.json, the posts of its handrails and the parts its models hold (wheels)."""
    out = [Thing(r, stand) for r in (*props["objects"], *props["lines"])]
    for t in list(out):
        held = [(model, t.turn @ props_models.turn(yaw), t.rest(np.array(at, "float64"))) for model, at, yaw in t.shape.fixed]
        if t.record["model"] == "handrail":
            held = [("rail_post", np.eye(3), p) for p in props_models.along(t.base, props_models.POST_PITCH_M)]
        shared = {"evidence": t.record["evidence"], "confidence": t.record["confidence"]}
        out += [Thing(shared | {"id": f"{t.id}-{model}-{k + 1}", "model": model}, stand, (turn, at), t) for k, (model, turn, at) in enumerate(held)]
    return out


def check(path, things, rows, expected, stand, slice_area, footprints, walk, entrances, trunks, radius, budget=BUDGET):
    """Everything but evidence and budget is measured on what the file holds; the parts of an object are measured with it. footprints: where the solid
    buildings stand; walk: the recorded walk line; entrances and trunks: points; radius: the player's. All in world (x, z)."""
    nodes = {n: (pos, tri, extras) for n, pos, tri, extras in glb.read(path)}
    apart = [np.abs(nodes[n][0] - e).max() if n in nodes and nodes[n][0].shape == e.shape else np.inf for n, e in expected.items()]
    off = float(np.nan_to_num(np.max(apart, initial=0.0), nan=np.inf))
    baked, found = {}, set()
    for name, thing, a, b in rows:
        pos, tri, _ = nodes[name]
        mine = tri[(tri >= a).all(1) & (tri < b).all(1)] - a
        whole = thing.owner
        baked.setdefault(whole.id, (whole, []))[1].append((pos[a:b], mine))
        found.add(thing.id)
    plans, floating, tilted = {}, {}, {}
    for i, (thing, parts) in baked.items():
        start = np.cumsum([0, *(len(p) for p, _ in parts)])
        pos, tri = np.concatenate([p for p, _ in parts]), np.concatenate([t + s for (_, t), s in zip(parts, start, strict=False)])
        plans[i] = plan(pos, tri, float(thing.base[:, 1].min()))
        if thing.line:
            beside = [pos[np.hypot(pos[:, 0] - x, pos[:, 2] - z) < RAIL_TOL_M][:, 1] for x, _, z in thing.base]
            rise = np.array([y.max(initial=-np.inf) for y in beside]) - thing.record["heights"][0] - stand(*thing.base[:, [0, 2]].T)
            floating[i], tilted[i] = 0.0, max(0.0, float(np.abs(rise).max()) - RAIL_TOL_M)
            for x, _, z in [t.at for t in things if t.owner is thing and t is not thing]:
                low = pos[np.hypot(pos[:, 0] - x, pos[:, 2] - z) < RAIL_TOL_M][:, 1].min(initial=np.inf)
                floating[i] = max(floating[i], float(low - stand(x, z)[0]))
            continue
        local = (pos - thing.at) @ thing.turn
        corners = feet(local)
        sole = thing.rest(np.c_[corners[:, 0], np.zeros(4), corners[:, 1]])
        if thing.shape.level:
            # Its origin is on the ground, and it reaches into the ground at every corner.
            floating[i] = max(0.0, float((pos[:, 1].min() - stand(sole[:, 0], sole[:, 2])).max()))
            tilted[i] = abs(float(thing.at[1] - stand(*thing.at[[0, 2]])[0]))
        else:
            lift = np.abs(sole[:, 1] - stand(sole[:, 0], sole[:, 2]))
            floating[i] = max(0.0, float(lift.max()) - (SLOPE_TOL_M - GROUND_TOL_M))
            lowest = float(local[:, 1].min())
            tilted[i] = max(lowest, -lowest - SUNK_M + GROUND_TOL_M, 0.0)
    names = list(plans)
    shapes = np.array([plans[i] for i in names], dtype=object)
    shapely.prepare(shapes)
    worst = lambda d: sorted(((round(v, 3), i) for i, v in d.items()), reverse=True)[:5]
    bad = lambda mask: [names[k] for k in np.flatnonzero(mask)]
    to = lambda g: shapely.distance(shapes, g) if not g.is_empty else np.full(len(shapes), np.inf)
    walked, door, trunk = to(walk), to(entrances), to(trunks)
    a, b = shapely.STRtree(shapes).query(shapes, predicate="intersects")
    group = [baked[i][0].record.get("group", i) for i in names]
    pairs = [[names[i], names[j]] for i, j in zip(a, b, strict=True) if i < j and group[i] != group[j]]
    outside = ~shapely.covers(slice_area, shapes)
    near = lambda d: round(float(np.min(d)), 3) if len(d) and np.isfinite(d).any() else None
    records = [t.record for t, _ in baked.values()]
    bare = [r["id"] for r in records if not r["evidence"] or not set(r["evidence"]) <= EVIDENCE or r.get("confidence") not in CONFIDENCE]
    casters = sum(bool(e.get("shadow")) for *_, e in nodes.values())
    size = {"nodes": len(nodes), "bytes": os.path.getsize(path), "shadow_casters": casters}
    lost = sorted({t.id for t in things} - found) + ([] if len({t.id for t in things}) == len(things) else ["two objects share an id"])
    return {
        "placed": {
            "objects": len(found),
            "max_off_m": round(off, 5),
            "lost": lost,
            "tolerance_m": PLACED_TOL_M,
            "pass": bool(baked) and off <= PLACED_TOL_M and not lost,
        },
        "ground": {
            "floating_m": worst(floating),
            "off_ground_m": worst(tilted),
            "tolerance_m": GROUND_TOL_M,
            "pass": bool(baked) and max(floating.values()) <= GROUND_TOL_M and max(tilted.values()) <= GROUND_TOL_M,
        },
        "slice": {"outside": bad(outside), "pass": not outside.any()},
        "buildings": {"inside": bad(shapely.intersects(shapes, footprints)), "pass": not shapely.intersects(shapes, footprints).any()},
        "walk_line": {"nearest_m": near(walked), "within": bad(walked < radius + CLEAR_WALK_M), "pass": bool((walked >= radius + CLEAR_WALK_M).all())},
        "entrances": {"nearest_m": near(door), "within": bad(door < CLEAR_ENTRANCE_M), "pass": bool((door >= CLEAR_ENTRANCE_M).all())},
        "trunks": {"nearest_m": near(trunk), "within": bad(trunk < TRUNK_M), "pass": bool((trunk >= TRUNK_M).all())},
        "overlap": {"pairs": pairs, "pass": not pairs},
        "evidence": {"without": bare, "pass": not bare},
        "budget": size | {"limits": budget, "pass": all(size[k] <= budget[k] for k in budget)},
    }


def main(osm_path, crossval_path, agent_path, hrdem_dir, out_dir):
    inputs = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path)
    _, tpos, ttri, textras = glb.read(f"{out_dir}/terrain.glb")[0]
    if not terrain.same_inputs(textras, inputs):
        raise ValueError(f"stale {out_dir}/terrain.glb: baked from other inputs than this run; re-run make bake")
    layout, props, osm, agent = json.load(open(ground.LAYOUT)), json.load(open(LAYOUT)), osmgeom.load(osm_path), json.load(open(agent_path))
    envelope = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    slice_area = ground.to_plan(envelope)
    stand = Stand(layout, slice_area, tpos, ttri, osm)
    placed = things(props, stand)
    path = f"{out_dir}/props.glb"
    extras = {"inputs": inputs, "estimated": True, "height_source": f"{terrain.SOURCE} terrain and ground.json under each object; sizes: props_models.py"}
    rows, expected = write(path, placed, extras)
    doors = [frame.lonlat_to_bake(*osm.nodes[i][:2]) for i in osm.nodes if osm.nodes[i][2].get("entrance", "no") != "no"]
    entrances = ground.to_plan(shapely.intersection(shapely.MultiPoint(doors), envelope))
    solid = ground.to_plan(buildings.solids(osm, envelope, agent["passage"])[0])
    trunks = shapely.MultiPoint([t["at"] for t in json.load(open(terrain.TREE_SURVEY))["trees"]])
    walk = shapely.LineString(layout["walk"]["line"])
    checks = check(path, placed, rows, expected, stand, slice_area, solid, walk, entrances, trunks, agent["player"]["radius_m"])
    records = [t.record for t in placed]
    models = {m: sum(r["model"] == m for r in records) for m in sorted({r["model"] for r in records})}
    nodes = glb.read(path)
    report_path = f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    report["props"] = {
        "sources": [terrain.SOURCE, "osm", "toronto_orthophoto", "toronto_street_assets"],
        "contents": "render-only street furniture, signs, lamps, rails, vehicles and site machines; solids() of props.py stops the player at them",
        "estimated": True,
        "inputs": inputs,
        "models": models,
        "confidence": {c: sum(r["confidence"] == c for r in records) for c in sorted(CONFIDENCE)},
        "triangles": sum(len(t) for _, _, t, _ in nodes),
        "shadow": [n for n, _, _, e in nodes if e["shadow"]],
        "glb": {"file": "props.glb", "bytes": os.path.getsize(path), "sha256": fetch.sha256([path])},
        "checks": checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("props", len(placed), "triangles", report["props"]["triangles"], json.dumps(checks))
    return 0 if all(c["pass"] for c in checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
