"""Navigation rules shared by the bake and navcheck: the Recast agent from agent.json, which footways become passages, and the path acceptance test.

check_path is the only definition of a passing path (D-07, N-01–N-03); navcheck.py applies it to Recast paths on the baked collision.glb.
"""

import math

import numpy as np
import shapely
from shapely.geometry import LineString, Point
from shapely.ops import nearest_points, unary_union

import osmgeom

CLEARANCE_TOL_M = 0.01  # N-02: the capsule may graze a solid by at most 1 cm (polygon round-off)
PASSAGE_TAGS = (("tunnel", "building_passage"), ("tunnel", "yes"), ("covered", "yes"), ("indoor", "yes"))
WALK = {"footway", "path", "pedestrian", "steps", "cycleway", "corridor", "living_street", "service", "track"}


def recast_config(agent):
    """Recast cell units derived from the player capsule; erosion rounds up so the navmesh is never narrower than the player needs."""
    p, n = agent["player"], agent["navmesh"]
    cfg = {k: v for k, v in n.items()}
    cfg.update(
        walkableRadius=math.ceil(p["radius_m"] / n["cs"] - 1e-9),
        walkableHeight=math.ceil(p["height_m"] / n["ch"] - 1e-9),
        walkableClimb=math.floor(p["step_height_m"] / n["ch"] + 1e-9),
        walkableSlopeAngle=p["max_slope_deg"],
    )
    return cfg


def is_passage(tags):
    return any(tags.get(k) == v for k, v in PASSAGE_TAGS)


def carves(wid, tags, mode, inferred):
    """Whether a way through a footprint becomes a passage corridor: public on foot, and tagged, or inferred when the variant allows it."""
    if mode == "none" or not osmgeom.is_public_pedestrian(tags):
        return False
    return is_passage(tags) or (mode == "tagged+inferred" and wid in inferred)


def passage_width(tags, width_default):
    """A passage way's corridor width: its OSM width tag in metres, else agent.json's passage default."""
    try:
        return float(str(tags.get("width", "")).split()[0])
    except (ValueError, IndexError):
        return width_default


def corridors(building, ways, width_default):
    """Walkable corridor polygons through a footprint, one per passage way, extended 1 m past the walls."""
    out = []
    for line, tags in ways:
        inside = line.intersection(building.buffer(1.0))
        if inside.length <= 0:
            continue
        for part in shapely.get_parts(inside):
            c = shapely.get_coordinates(part)
            # OSM ends a passage way on the wall itself: carried on 1 m, or a slanted wall keeps a wedge across the mouth.
            for end, before in ((0, 1), (-1, -2)):
                if building.exterior.distance(shapely.Point(c[end])) < 0.1:
                    c[end] += (c[end] - c[before]) / np.hypot(*(c[end] - c[before]))
            out.append(shapely.LineString(c).buffer(passage_width(tags, width_default) / 2, cap_style="flat"))
    return unary_union(out) if out else None


def clear_point(p, solids, radius, max_move):
    """Move a spawn or goal point that lies within one player radius of a solid onto the nearest point that is a full radius outside.
    A point that would move further than max_move is a data error (a node deep inside a footprint), not something to hide."""
    if p.distance(solids) >= radius:
        return p
    q = nearest_points(solids.buffer(radius + CLEARANCE_TOL_M, quad_segs=64).boundary, p)[0]
    if q.distance(p) > max_move:
        raise ValueError(f"point {p} is {q.distance(p):.2f} m from clear ground, more than {max_move} m")
    return q


def check_path(path_xz, start_xy, target_xy, construction, solids, agent, success=True):
    """Score one computed path (plan-view x, y points). It passes only if it starts at spawn, ends on target, has 2+ distinct points,
    and keeps the player capsule (radius from agent.json, CLEARANCE_TOL_M at most) out of construction and solid buildings."""
    acc, clear = agent["acceptance"], agent["player"]["radius_m"] - CLEARANCE_TOL_M
    pts = [(float(x), float(y)) for x, y in path_xz]
    distinct = len(set(pts))
    line = LineString(pts) if distinct > 1 else None
    start_err = Point(pts[0]).distance(Point(start_xy)) if pts else None
    end_err = Point(pts[-1]).distance(Point(target_xy)) if pts else None
    inside = lambda area: line.intersection(area.buffer(clear, quad_segs=64)).length if line is not None and not area.is_empty else 0.0
    con, bld = inside(construction), inside(solids)
    r = {
        "success": bool(success),
        "points": len(pts),
        "distinct_points": distinct,
        "length_m": round(line.length, 2) if line is not None else 0.0,
        "start_error_m": None if start_err is None else round(start_err, 2),
        "endpoint_error_m": None if end_err is None else round(end_err, 2),
        "construction_m": round(con, 2),
        "building_m": round(bld, 2),
        "construction_clearance_m": round(line.distance(construction), 3) if line is not None and not construction.is_empty else None,
        "building_clearance_m": round(line.distance(solids), 3) if line is not None and not solids.is_empty else None,
    }
    r["complete"] = bool(success and line is not None and start_err <= acc["start_error_m"] and end_err <= acc["endpoint_error_m"])
    r["pass"] = bool(r["complete"] and con <= acc["construction_m"] and bld <= acc["building_m"])
    return r
