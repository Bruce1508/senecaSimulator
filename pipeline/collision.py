"""Stages 6 and 7: the construction fence, and collision.glb, the merged collision mesh, checked by casting segments into it.

python -I collision.py <campus.osm> <crossval.json> <agent.json> <hrdem_dir> <out_dir>

Reads terrain.glb and buildings.glb (passages already carved) from out_dir, and ground.json, whose curbs, seat walls, seating tiers and stair ramps are
solid (ground.structures); both GLBs must record the same bake inputs (terrain.bake_inputs) as this run,
or collision stops: a stale terrain or building mesh is never stamped as current. The node extras record them for navcheck. The fence is a FENCE_T_M
wall along the construction-site boundary inside the slice, in level sheets fence_height_m (agent.json) above the terrain and SKIRT_M below it.
collision.glb is one node, positions and indices only. Its checks
read it back and cast segments into it:
- passages: across each carved passage, 2 x navmesh erosion + 0.2 m is clear at the player's heights, and nothing within player height + 0.5 m of the floor;
- boundary: a step off the slice is stopped at its edge;
- fence: segments across the site boundary, from SEAM_M up to fence height - 0.1 m, are all blocked;
- seam: a segment SEAM_M above the ground across every building wall is blocked, so the capsule cannot pass under a wall;
- recess: in a covered walkway (facades.json massing) the player's heights are clear from outside to the glass line between the columns, the back wall
  and every column are blocked;
- raised: under a bridge (facades.json raised) the player's heights are clear everywhere and every post is blocked;
- walls: a segment across every ground.json wall at half its height, and across the foot of every retaining wall, is blocked;
- trunks: a segment through every tree of trees.json at the player's waist is blocked;
- furniture: a segment down through the top of every object of props.json the player cannot step over is blocked;
- curbs, seating: points along every curb and across every seating tier meet the solid top at its height;
- stairs: over every tread the walked surface lies between the tread and one riser above it, so a foot never sinks into a step.
Fence segments are cast at the fence alone and seam segments at the buildings and fence: on a slope the terrain would block them and hide a gap.
The fence wall is also written as hoarding.glb, the visible construction hoarding (render, estimated: it follows the OSM site boundary, not a
surveyed hoarding line); its check reads it back and requires the same triangles as the fence in collision.glb.
The result is merged into <out_dir>/bake_report.json; a failed check exits 1.
"""

import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely

import buildings
import frame
import glb
import ground as ground_stage
import navscene
import osmgeom
import props
import terrain
import trees

FENCE_T_M = 0.2
BOUNDARY_M, BOUNDARY_H_M = 0.5, 6.0
# A retaining wall is tested this high over the ground this far in front of its foot, where the lidar no longer smears the drop.
RETAINED_M, LOWER_M = 1.0, 1.5
SAMPLE_M = 1.0
# The highest ground under a sheet of the fence is looked for this often along it.
FENCE_STEP_M = 0.5
PASSAGE_SAMPLE_M = 0.5
SEAM_M = 0.05
SEAM_HALF_M = 0.3
# Stairs are walked on these lines across their width; a rise of LEDGE_M over the slope between two samples is a ledge.
WALK_ACROSS = (0.2, 0.35, 0.5, 0.65, 0.8)
WALK_ON_M = 2.0
STAIRS = ("steps", "stair")
WALK_STEP_M = 0.05
LEDGE_M = 0.02
HOARDING = ("hoarding", [0.13, 0.26, 0.42, 1.0], {"roughness": 0.85, "texture": "hoarding"})
# Painted plywood sheets between posts, PANELS of them in one repeat of the texture.
PANEL_M, PANELS, PANEL_PX = 2.44, 4, 128


def ground_of(pos, tri):
    """CGVD2013 height of the terrain mesh at EPSG:2952 points; a point off the mesh raises."""

    def h(e, n):
        x, _, z = frame.to_world(np.atleast_1d(np.asarray(e, "float64")), np.atleast_1d(np.asarray(n, "float64")), 0.0)
        idx, y = terrain.surface(pos, tri, x, z)
        if len(idx) != len(x):
            raise ValueError("a point lies outside the terrain mesh")
        out = np.empty(len(x))
        out[idx] = y
        return frame.from_world(0.0, out, 0.0)[2]

    return h


def fence_line(sites, area):
    """The construction-site boundary inside area: where the fence stands, in EPSG:2952. A corner of the site that only touches the area is no fence."""
    parts = shapely.get_parts(sites.boundary.intersection(area))
    return shapely.line_merge(shapely.multilinestrings(parts[shapely.get_type_id(parts) == shapely.GeometryType.LINESTRING]))


def panels(lines):
    """The fence line cut into sheets of PANEL_M: (line, start, end) along each connected run. A sheet is flat, so it also ends at a bend."""
    for run in shapely.get_parts(lines):
        bends = shapely.line_locate_point(run, shapely.points(shapely.get_coordinates(run.simplify(0.02))))
        ends = np.unique(np.round(np.r_[np.arange(0, run.length, PANEL_M), bends, run.length], 3))
        for a, b in zip(ends[:-1], ends[1:], strict=True):
            if b - a > 0.05:
                yield run, a, b


def fence(sites, area, ground, height):
    """The site boundary inside area and its wall mesh: level sheets, each `height` above the highest ground under it, so the top steps down a slope as
    real hoarding does."""
    lines = fence_line(sites, area)
    parts = []
    for run, a, b in panels(lines):
        ends = shapely.get_coordinates(shapely.line_interpolate_point(run, [a, b]))
        plan = buildings.polygons(shapely.LineString(ends).buffer(FENCE_T_M / 2, cap_style="square").intersection(area))
        if plan.is_empty:
            continue
        h = ground(*shapely.get_coordinates(plan.segmentize(FENCE_STEP_M)).T)
        parts.append(buildings.prism(plan, float(h.min()) - buildings.SKIRT_M, float(h.max()) + height))
    if not parts:
        return lines, np.zeros((0, 3), "<f4"), np.zeros((0, 3), "<u4")
    return lines, *buildings.merge(parts)


def hoarding_texture():
    """PANELS painted sheets of the fence, top row first and near-white, for the paint colour to tint: a capping rail, posts at the joints, screws in
    three rows, a tone of its own for every sheet, and splashed dirt over the ground."""
    w, h = PANELS * PANEL_PX, PANEL_PX
    rng = np.random.default_rng(7)
    x, y = np.meshgrid(np.arange(w) % PANEL_PX, np.arange(h))
    sheet = np.arange(w) // PANEL_PX
    tone = 0.86 + np.array([0.0, 0.07, -0.05, 0.03])[sheet][None] + 0.02 * np.repeat(rng.integers(-1, 2, (1, w // 4)), 4, 1)
    tone = np.broadcast_to(tone, (h, w)).copy()
    post = np.minimum(x, PANEL_PX - x)
    tone[post < 4] += 0.08
    tone[(post >= 4) & (post < 6)] -= 0.26
    tone[y < 5] = 1.0
    tone[(y >= 5) & (y < 7)] -= 0.28
    tone[np.isin(y, (14, 62, 112)) & (x % 24 == 12)] -= 0.2
    splash = np.repeat(rng.integers(8, 26, w // 8), 8)
    dirt = np.clip((y - (h - splash[None])) / 22, 0, 1)[..., None]
    rgb = np.rint(tone[..., None] * 32) / 32 * (1 - 0.5 * dirt) + np.array([0.75, 0.6, 0.42]) * 0.5 * dirt
    return glb.png(np.rint(np.clip(rgb, 0, 1) * 255).astype(np.uint8))


def hoarding_uv(pos, lines, ground, height):
    """Along the fence and down from the top of its sheets, for the hoarding's texture: every vertex is at a sheet's top or under the ground."""
    e, n, h = frame.from_world(*pos.astype("float64").T)
    along = shapely.line_locate_point(lines, shapely.points(e, n))
    return np.stack([along / (PANELS * PANEL_M), np.where(h > ground(e, n) + height / 2, 0.0, 1 + buildings.SKIRT_M / height)], 1).astype("<f4")


def standing_wall(plan, ground, height, step):
    """A wall over an EPSG:2952 plan, `height` above the terrain, which its top follows every `step` metres."""
    follow = lambda dh: lambda e, n: ground(e, n) + dh
    return buildings.prism(shapely.segmentize(plan, step), follow(-buildings.SKIRT_M), follow(height))


def boundary(area, ground):
    """The end of the modelled world: an unseen wall BOUNDARY_M inside the slice, BOUNDARY_H_M over the terrain, so nobody walks off its edge."""
    edge = area.buffer(-BOUNDARY_M, join_style="mitre")
    return standing_wall(shapely.difference(area.buffer(-BOUNDARY_M / 2, join_style="mitre"), edge), ground, BOUNDARY_H_M, 4 * SAMPLE_M)


def check_boundary(pos, tri, area, ground, player):
    """Every SAMPLE_M along the slice's edge, a step outward at the player's knee and eye height is stopped."""
    pts, nrm = across(shapely.LineString(area.buffer(-BOUNDARY_M, join_style="mitre").exterior.coords), SAMPLE_M)
    opened = 0
    for h in (player["step_height_m"] + SEAM_M, player["eye_height_m"]):
        opened += int((~crossing(pos, tri, pts, nrm, BOUNDARY_M, ground(*pts.T) + h)).sum())
    return {"samples": 2 * len(pts), "open": opened, "pass": opened == 0 and len(pts) > 0}


def crossings(pos, tri, p0, p1):
    """Where world segments p0[i] -> p1[i] cross triangles: segment indices and fractions along them (Moller-Trumbore on candidates from a plan-view tree)."""
    v = pos[tri].astype("float64")
    lo, hi = v.min(1), v.max(1)
    tree = shapely.STRtree(shapely.box(lo[:, 0], lo[:, 2], hi[:, 0], hi[:, 2]))
    slo, shi = np.minimum(p0, p1), np.maximum(p0, p1)
    si, ti = tree.query(shapely.box(slo[:, 0], slo[:, 2], shi[:, 0], shi[:, 2]))
    d, a = p1[si] - p0[si], v[ti, 0]
    e1, e2 = v[ti, 1] - a, v[ti, 2] - a
    pv = np.cross(d, e2)
    det = (e1 * pv).sum(1)
    s = p0[si] - a
    q = np.cross(s, e1)
    with np.errstate(divide="ignore", invalid="ignore"):
        u, w, t = (s * pv).sum(1) / det, (d * q).sum(1) / det, (e2 * q).sum(1) / det
        hit = (np.abs(det) > 1e-12) & (u >= 0) & (w >= 0) & (u + w <= 1) & (t >= 0) & (t <= 1)
    return si[hit], t[hit]


def hits(pos, tri, p0, p1):
    """Whether each world segment p0[i] -> p1[i] crosses a triangle."""
    out = np.zeros(len(p0), bool)
    out[crossings(pos, tri, p0, p1)[0]] = True
    return out


def surface(pos, tri, xz):
    """The height of the highest triangle over each world plan point, -inf where there is none."""
    up = np.array([0.0, 1000.0, 0.0])
    p = np.stack([xz[:, 0], np.zeros(len(xz)), xz[:, 1]], 1)
    si, t = crossings(pos, tri, p - up, p + up)
    y = np.full(len(xz), -np.inf)
    np.maximum.at(y, si, (2 * t - 1) * up[1])
    return y


def across(lines, step):
    """Points every step along each line (none within step / 2 of an end) and unit normals, in EPSG:2952."""
    pts, nrm = [], []
    for line in shapely.get_parts(shapely.line_merge(lines) if lines.geom_type == "MultiLineString" else lines):
        if line.geom_type != "LineString" or line.length < step:
            continue
        d = np.arange(step / 2, line.length - step / 2 + 1e-9, step)
        p = shapely.get_coordinates(line.interpolate(d))
        t = shapely.get_coordinates(line.interpolate(np.minimum(d + 0.05, line.length))) - shapely.get_coordinates(line.interpolate(np.maximum(d - 0.05, 0)))
        t /= np.linalg.norm(t, axis=1)[:, None]
        pts.append(p)
        nrm.append(np.c_[-t[:, 1], t[:, 0]])
    return (np.concatenate(pts), np.concatenate(nrm)) if pts else (np.zeros((0, 2)), np.zeros((0, 2)))


def segment(a, b, ha, hb):
    """World endpoints of EPSG:2952 points a -> b at CGVD2013 heights ha -> hb."""
    return np.stack(frame.to_world(a[:, 0], a[:, 1], ha), 1), np.stack(frame.to_world(b[:, 0], b[:, 1], hb), 1)


def crossing(pos, tri, pts, nrm, half, h):
    return hits(pos, tri, *segment(pts - half * nrm, pts + half * nrm, h, h))


def check_fence(pos, tri, lines, ground, height):
    pts, nrm = across(lines, SAMPLE_M)
    heights = [SEAM_M, height / 2, height - 0.1]
    blocked = np.zeros(0, bool)
    if len(pts):
        g = ground(pts[:, 0], pts[:, 1])
        blocked = np.all([crossing(pos, tri, pts, nrm, 0.5, g + h) for h in heights], 0)
    return {
        "length_m": round(lines.length, 1),
        "samples": len(pts),
        "open": int((~blocked).sum()),
        "heights_above_ground_m": heights,
        "pass": bool(len(pts) and blocked.all()),
    }


def check_passages(pos, tri, carved, ground, agent):
    """carved: [(way id, building node, centreline inside the footprint)]."""
    p = agent["player"]
    width = 2 * navscene.recast_config(agent)["walkableRadius"] * agent["navmesh"]["cs"] + 0.2
    clearance = p["height_m"] + 0.5
    rows = []
    for wid, node, line in carved:
        pts, nrm = across(line, PASSAGE_SAMPLE_M)
        side = over = np.zeros(0, bool)
        if len(pts):
            g = ground(pts[:, 0], pts[:, 1])
            side = np.any([crossing(pos, tri, pts, nrm, width / 2, g + h) for h in (p["step_height_m"] + 0.05, 1.0, p["height_m"])], 0)
            over = hits(pos, tri, *segment(pts, pts, g + SEAM_M, g + clearance))
        rows.append(
            {
                "way_id": wid,
                "building": node,
                "length_m": round(line.length, 2),
                "samples": len(pts),
                "side_blocked": int(side.sum()),
                "overhead_blocked": int(over.sum()),
            }
        )
    ok = [r["samples"] > 0 and r["side_blocked"] == 0 and r["overhead_blocked"] == 0 for r in rows]
    return {"clear_width_m": round(width, 2), "clearance_m": round(clearance, 2), "carved": len(rows), "pass": bool(rows) and all(ok), "rows": rows}


def check_seam(pos, tri, walls, ground):
    pts, nrm = across(walls, SAMPLE_M)
    blocked = np.zeros(0, bool)
    if len(pts):
        blocked = crossing(pos, tri, pts, nrm, SEAM_HALF_M, ground(pts[:, 0], pts[:, 1]) + SEAM_M)
    return {"samples": len(pts), "open": int((~blocked).sum()), "above_ground_m": SEAM_M, "pass": bool(len(pts) and blocked.all())}


def recess_row(pos, tri, node, rec, ground, p, built):
    """One covered walkway (p: agent.json's player): see check_recess."""
    a, u, n, length = rec["frame"]
    m = rec["spec"]["massing"]
    c, pocket = m["columns"], m.get("pocket", {"length_m": 0.0, "depth_m": 0.0})
    east = lambda s, d: a + np.asarray(s, "float64")[:, None] * u - np.broadcast_to(d, np.shape(s))[:, None] * n
    gap = c["along_m"] / 2 + p["radius_m"] + 0.05
    stations = np.array(c["stations_m"])
    free = np.array([s for s in np.arange(0.5, length - 0.4, 1.0) if np.abs(s - stations).min() > gap])
    depth = np.where(free < pocket["length_m"], pocket["depth_m"], m["recess"]["depth_m"])
    stairs = shapely.intersects(built, shapely.linestrings(np.stack([east(free, -1.0), east(free, depth - 0.5)], 1)))
    free, depth = free[~stairs], depth[~stairs]
    g = ground(*east(free, depth / 2).T)
    seg = lambda d0, d1, h: hits(pos, tri, *segment(east(free, d0), east(free, d1), g + h, g + h))
    ahead = np.any([seg(-1.0, depth - 0.5, h) for h in (p["step_height_m"] + 0.05, 1.0, p["height_m"])], 0)
    over = hits(pos, tri, *segment(east(free, depth / 2), east(free, depth / 2), g + SEAM_M, g + p["height_m"] + 0.5))
    back = seg(depth - 0.5, depth + 0.5, 1.0)
    cg = ground(*east(stations, c["inset_m"]).T)
    cross = hits(pos, tri, *segment(east(stations - gap, c["inset_m"]), east(stations + gap, c["inset_m"]), cg + 1.0, cg + 1.0))
    return {
        "building": node,
        "depth_m": m["recess"]["depth_m"],
        "pocket_depth_m": pocket["depth_m"],
        "samples": len(free),
        "on_stairs": int(stairs.sum()),
        "ahead_blocked": int(ahead.sum()),
        "overhead_blocked": int(over.sum()),
        "back_open": int((~back).sum()),
        "columns": len(stations),
        "columns_open": int((~cross).sum()),
    }


def check_recess(pos, tri, recs, ground, agent, built=ground_stage.NOWHERE):
    """recs: [(building node, recess)] as buildings.recesses gives them. Between the columns, segments from 1 m outside the wall line to 0.5 m short of the
    glass line at the player's step, 1 m and head heights, and a vertical one to head height + 0.5 m, are open; segments across the glass line and across
    every column at 1 m are blocked. built (EPSG:2952): the stairs, slabs and retaining walls of ground.json, which close the
    way across them, so nothing is asked of the stations over them: check_stairs walks the stairs, check_walls meets the walls."""
    rows = [recess_row(pos, tri, node, rec, ground, agent["player"], built) for node, rec in recs]
    ok = [r["samples"] > 0 and r["ahead_blocked"] == r["overhead_blocked"] == r["back_open"] == r["columns_open"] == 0 for r in rows]
    return {"covered": len(rows), "pass": all(ok), "rows": rows}


def check_raised(pos, tri, rows, solids, ground, player):
    """rows: [(building node, buildings.raised)]. Everywhere under a bridge, at least a player's radius from its edge and posts, the space is open from
    SEAM_M to head height + 0.5 m and sideways at step, 1 m and head heights; so is its edge, except where another of the solids stands against it. A
    segment through each post at 1 m is blocked."""
    out = []
    heights = (player["step_height_m"] + 0.05, 1.0, player["height_m"])
    for node, r in rows:
        free = r["cut"].buffer(-player["radius_m"])
        x0, y0, x1, y1 = free.bounds
        e, n = (g.ravel() for g in np.meshgrid(np.arange(x0, x1, PASSAGE_SAMPLE_M), np.arange(y0, y1, PASSAGE_SAMPLE_M)))
        inside = shapely.contains_xy(free, e, n)
        pts = np.stack([e[inside], n[inside]], 1)
        g = ground(*pts.T)
        blocked = hits(pos, tri, *segment(pts, pts, g + SEAM_M, g + player["height_m"] + 0.5))
        rays = [(pts, pts + step) for step in ([PASSAGE_SAMPLE_M, 0.0], [0.0, PASSAGE_SAMPLE_M])]
        edge, nrm = across(shapely.union_all([shapely.Polygon(p.exterior) for p in shapely.get_parts(r["cut"])]).boundary, PASSAGE_SAMPLE_M)
        rays.append((edge - player["radius_m"] * nrm, edge + player["radius_m"] * nrm))
        lines = [shapely.linestrings(np.stack(ends, 1)) for ends in rays]
        clear = [shapely.covered_by(lines[0], free), shapely.covered_by(lines[1], free), ~shapely.intersects(lines[2], solids)]
        a, b = (np.concatenate([ends[k][keep] for ends, keep in zip(rays, clear, strict=True)]) for k in (0, 1))
        beside = np.any([hits(pos, tri, *segment(a, b, ground(*a.T) + h, ground(*a.T) + h)) for h in heights], 0)
        c = np.array([shapely.get_coordinates(p.centroid)[0] for p in r["posts"]])
        h = ground(*c.T) + 1.0
        reach = np.array([[(p.bounds[2] - p.bounds[0]) / 2 + 0.1, 0.0] for p in r["posts"]])
        stops = hits(pos, tri, *segment(c - reach, c + reach, h, h))
        out.append(
            {
                "building": node,
                "samples": len(pts),
                "blocked": int(blocked.sum()),
                "rays": len(a),
                "beside_blocked": int(beside.sum()),
                "posts": len(c),
                "posts_open": int((~stops).sum()),
            }
        )
    return {"raised": len(out), "pass": all(r["samples"] > 0 and r["blocked"] == r["beside_blocked"] == r["posts_open"] == 0 for r in out), "rows": out}


def standing(layout, area, pick):
    """How many of the layout's features that pick(feature) selects reach into area: what a check of the solids must find there."""
    return sum(1 for f in layout["features"] if pick(f) and shapely.intersects(ground_stage.shape(f), area))


def check_walls(pos, tri, layout, area, ground):
    """The ground.json walls of area (world x, z) in the solid mesh: across each, at half its height above the terrain; and across the foot of each
    retaining wall, RETAINED_M above the lower ground. ground(e, n) is CGVD2013."""
    samples = opened = 0
    walls = ("wall", "retaining")
    for f in layout["features"]:
        if f["kind"] in walls:
            line = shapely.intersection(shapely.LineString(f["line"]), area.buffer(-SEAM_HALF_M))
            pts, nrm = across(ground_stage.from_plan(line), PASSAGE_SAMPLE_M)
            if len(pts):
                low = f["kind"] == "retaining"
                level = ground(*(pts + nrm * LOWER_M).T) + RETAINED_M if low else ground(*pts.T) + f["height"] / 2
                blocked = crossing(pos, tri, pts, nrm, SEAM_HALF_M if low else f["width"] / 2 + SEAM_M, level)
                samples, opened = samples + len(pts), opened + int((~blocked).sum())
    return {"samples": samples, "open": opened, "pass": opened == 0 and (samples > 0 or not standing(layout, area, lambda f: f["kind"] in walls))}


def check_trunks(pos, tri, x, z, root):
    """Every trunk at world (x, z) and base height root stops a segment through it 1 m up; no trunks at all is a failure."""
    p0, p1 = (np.stack([x + k * SEAM_HALF_M, root + 1.0, z], 1) for k in (-1, 1))
    opened = int((~hits(pos, tri, p0, p1)).sum()) if len(x) else 0
    return {"samples": len(x), "open": opened, "pass": opened == 0 and len(x) > 0}


def on_top(pos, tri, xz, y, expected):
    """How many of the world plan points xz do not meet the solid mesh within LEDGE_M of the height y; with features expected, no points is a failure."""
    top = surface(pos, tri, xz) if len(tri) else np.full(len(xz), -np.inf)
    opened = int((~(np.abs(top - y) <= LEDGE_M)).sum())
    return {"samples": len(xz), "open": opened, "pass": opened == 0 and (len(xz) > 0 or not expected)}


def check_furniture(pos, tri, obstacles):
    """Each obstacle (props.obstacles) meets a segment down through its top, so nobody walks through a bench, a lamp or a parked car."""
    at = np.array([[r.representative_point().x, top, r.representative_point().y] for r, _, top in obstacles]).reshape(-1, 3)
    opened = int((~hits(pos, tri, at + [0, SEAM_M, 0], at - [0, SEAM_M, 0])).sum())
    return {"obstacles": len(obstacles), "open": opened, "pass": opened == 0}


def check_curbs(pos, tri, strip, height, ground, expected):
    """The curbs (strip: ground.curb_strip) in the ground solids: every PASSAGE_SAMPLE_M along them the top is `height` above the terrain."""
    pts = [shapely.get_coordinates(shapely.segmentize(g.exterior, PASSAGE_SAMPLE_M)) for g in shapely.get_parts(strip.buffer(-ground_stage.CURB_W_M / 4))]
    xz = np.concatenate(pts) if pts else np.zeros((0, 2))
    e, n, _ = frame.from_world(xz[:, 0], np.zeros(len(xz)), xz[:, 1])
    return on_top(pos, tri, xz, frame.to_world(e, n, ground(e, n) + height)[1] if len(xz) else np.zeros(0), expected)


def check_seating(pos, tri, flights, expected):
    """The `expected` seating flights in the ground solids: at WALK_ACROSS along each one the top is the drawn tier."""
    xz, y = [np.zeros((0, 2))], [np.zeros(0)]
    for f in flights.values():
        if f.kind == "seating":
            side = f.corners[1] - f.corners[0]
            for w in WALK_ACROSS:
                xz.append(f.tops[:, [0, 2]] + side * (w - 0.5))
                y.append(f.tops[:, 1])
    built = sum(f.kind == "seating" for f in flights.values())
    result = on_top(pos, tri, np.concatenate(xz), np.concatenate(y), expected)
    return result | {"flights": built, "pass": result["pass"] and built == expected}


def check_stairs(pos, tri, flights, max_slope_deg, expected):
    """expected: how many stairs, on the ground (steps) or free (stair), the layout has there. pos, tri: what the player stands on around the
    flights (terrain and ground solids). flights: ground.structures'. A vertical segment from each tread to one riser above it meets the walked
    surface, and every line walked up the flight, from WALK_ON_M before it to WALK_ON_M past it, rises and falls no faster than the player can walk."""
    sunk = ledges = 0
    steepest = np.tan(np.radians(max_slope_deg)) * WALK_STEP_M + LEDGE_M
    stairs = [f for f in flights.values() if f.kind in STAIRS]
    for f in stairs:
        p, riser, (a, b, c, d) = f.tops, np.diff(f.tops[:, 1]).mean(), f.corners
        up = np.array([0.0, 1.0, 0.0])
        sunk += int((~hits(pos, tri, p - SEAM_M * up, p + (riser + SEAM_M) * up)).sum())
        for w in WALK_ACROSS:
            lo, hi = a + (b - a) * w, d + (c - d) * w
            length = np.linalg.norm(hi - lo)
            s = np.arange(-WALK_ON_M, length + WALK_ON_M, WALK_STEP_M)
            y = surface(pos, tri, lo + s[:, None] * (hi - lo) / length)
            ledges += int((~(np.abs(np.diff(y)) <= steepest)).sum())
    return {"flights": len(stairs), "sunk": sunk, "ledges": ledges, "pass": len(stairs) == expected and sunk == 0 and ledges == 0}


def check_hoarding(hpos, htri, fence_triangles):
    """hoarding.glb read back against the fence triangles of collision.glb (world positions, (m, 3, 3)): the hoarding is drawn where the player is stopped."""
    same = len(htri) == len(fence_triangles) and np.array_equal(hpos[htri], fence_triangles)
    return {"triangles": len(htri), "pass": bool(len(htri)) and bool(same)}


def main(osm_path, crossval_path, agent_path, hrdem_dir, out_dir):
    area = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    agent = json.load(open(agent_path))
    osm = osmgeom.load(osm_path)
    inputs = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path)
    _, tpos, ttri, textras = glb.read(f"{out_dir}/terrain.glb")[0]
    nodes = glb.read(f"{out_dir}/buildings.glb")
    for name, extras in [("terrain.glb", textras)] + [("buildings.glb", e) for *_, e in nodes]:
        if not terrain.same_inputs(extras, inputs):
            raise ValueError(f"stale {out_dir}/{name}: baked from other inputs than this run; re-run make bake")
    ground = ground_of(tpos, ttri)
    lines, fpos, ftri = fence(buildings.construction(osm), area, ground, agent["fence_height_m"])
    layout, slice_area = json.load(open(ground_stage.LAYOUT)), ground_stage.to_plan(area)
    gpos, gtri, flights, curbs = ground_stage.solids(layout, slice_area, tpos, ttri, osm)
    stacks = [
        buildings.prism(g, float(ground(*shapely.get_coordinates(g).T).min()) - buildings.SKIRT_M, top)
        for g, top in buildings.stacks(osm, area, buildings.massing())
    ]
    walked = ground_stage.cut(tpos, ttri, ground_stage.footing(layout, ground_stage.modelled(layout, slice_area)))
    bpos, btri = boundary(area, ground)
    dtm, dsm, T = buildings.load_lidar(hrdem_dir)
    footprints = ground_stage.to_plan(shapely.union_all([g for _, g, _ in buildings.outlines(osm)]))
    x, z, height, *_ = trees.survey(dsm - dtm, T, *ground_stage.surfaces(layout, slice_area, footprints), slice_area)
    root = terrain.surface(tpos, ttri, x, z)[1]
    obstacles = props.obstacles(layout, json.load(open(props.LAYOUT)), slice_area, tpos, ttri, osm, agent["player"]["step_height_m"])
    furniture = props.solids(obstacles)
    pos, tri = glb.weld(
        *buildings.merge(
            [walked] + [(p, t) for _, p, t, _ in nodes] + stacks + [(bpos, btri), trees.solids(x, z, height, root), furniture, (gpos, gtri), (fpos, ftri)]
        )
    )
    path = f"{out_dir}/collision.glb"
    origin = [frame.ORIGIN_E, frame.ORIGIN_N, frame.ORIGIN_H]
    glb.write(
        path,
        [
            (
                "collision",
                pos,
                tri,
                {"crs": frame.BAKE_CRS, "vertical": "CGVD2013", "origin": origin, "inputs": inputs},
                None,
            )
        ],
        "seneca-simulator pipeline/collision.py",
    )
    _, pos, tri, _ = glb.read(path)[0]
    solid = tri[len(walked[1]) :]
    # A bench or a bin may stand under a canopy or a bridge: those two checks are about what the building leaves open.
    first = len(tri) - len(ftri) - len(gtri) - len(furniture[1])
    unfurnished = np.delete(tri, np.s_[first : first + len(furniture[1])], 0)[len(walked[1]) :]
    solids, carved = buildings.solids(osm, area, agent["passage"])
    ground_solids = tri[len(tri) - len(ftri) - len(gtri) : len(tri) - len(ftri)]
    ground_area = ground_stage.modelled(layout, slice_area)
    count = lambda pick: standing(layout, ground_area, pick)
    checks = {
        "passages": check_passages(pos, tri, carved, ground, agent),
        "boundary": check_boundary(pos, tri, area, ground, agent["player"]),
        "fence": check_fence(pos, tri[len(tri) - len(ftri) :], lines, ground, agent["fence_height_m"]),
        "seam": check_seam(pos, solid, solids.boundary, ground),
        "walls": check_walls(pos, solid, layout, ground_area, ground),
        "trunks": check_trunks(pos, solid, x, z, root),
        "furniture": check_furniture(pos, solid, obstacles),
        "curbs": check_curbs(pos, ground_solids, curbs, ground_stage.curb_height(layout), ground, count(lambda f: "curb" in f)),
        "seating": check_seating(pos, ground_solids, flights, count(lambda f: f["kind"] == "seating")),
        "stairs": check_stairs(
            pos, np.concatenate([tri[: len(walked[1])], ground_solids]), flights, agent["player"]["max_slope_deg"], count(lambda f: f["kind"] in STAIRS)
        ),
        "recess": check_recess(
            pos,
            unfurnished,
            buildings.recesses(osm, area, buildings.massing()),
            ground,
            agent,
            ground_stage.from_plan(ground_stage.footing(layout, ground_area)),
        ),
        "raised": check_raised(pos, unfurnished, buildings.bridges(osm, area, buildings.massing()), solids, ground, agent["player"]),
    }
    with open(path, "rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    report_path = f"{out_dir}/bake_report.json"
    report = json.load(open(report_path)) if os.path.exists(report_path) else {}
    report.pop("hoarding", None)
    if len(ftri):
        hoarding = f"{out_dir}/hoarding.glb"
        hextras = {"height_source": f"{terrain.SOURCE}: fence_height_m above the terrain mesh", "estimated": True, "crs": frame.BAKE_CRS, "origin": origin}
        fpos, ftri = glb.weld(fpos, ftri)
        uv = {"uv": hoarding_uv(fpos, lines, ground, agent["fence_height_m"])}
        mesh = ("hoarding", fpos, ftri, hextras | {"inputs": inputs}, HOARDING, uv)
        glb.write(hoarding, [mesh], "seneca-simulator pipeline/collision.py", {"hoarding": hoarding_texture()})
        _, hpos, htri, _ = glb.read(hoarding)[0]
        with open(hoarding, "rb") as f:
            hsha = hashlib.file_digest(f, "sha256").hexdigest()
        report["hoarding"] = {
            "sources": ["osm", terrain.SOURCE],
            "contents": "the construction fence wall of collision.glb, rendered as hoarding along the OSM site boundary (not surveyed)",
            "mesh": {"vertex_count": len(hpos), "triangles": len(htri)},
            "glb": {"file": "hoarding.glb", "bytes": os.path.getsize(hoarding), "sha256": hsha},
            "checks": {"matches_collision_fence": check_hoarding(hpos, htri, pos[tri[len(tri) - len(ftri) :]])},
        }
    report["collision"] = {
        "sources": ["osm", terrain.SOURCE, "toronto_orthophoto", "toronto_street_assets"],
        "contents": "terrain, buildings with passages and columns, curbs, walls, seating, stair ramps, tree trunks, street furniture and vehicles, "
        "construction fence, unseen wall at the slice edge",
        "fence": {"height_m": agent["fence_height_m"], "thickness_m": FENCE_T_M, "length_m": round(lines.length, 1)},
        "ground_triangles": len(gtri),
        "mesh": {"vertex_count": len(pos), "triangles": len(tri)},
        "glb": {"file": "collision.glb", "bytes": os.path.getsize(path), "sha256": sha},
        "checks": checks,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    print("collision", report["collision"]["mesh"], {k: {a: v for a, v in c.items() if a != "rows"} for k, c in checks.items()})
    hoarding_ok = "hoarding" in report and report["hoarding"]["checks"]["matches_collision_fence"]["pass"]
    return 0 if hoarding_ok and all(c["pass"] for c in checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
