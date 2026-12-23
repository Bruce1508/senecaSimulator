import json
import os

import pytest
from shapely.geometry import LineString, Point, Polygon

import navscene

AGENT = json.load(open(os.path.join(os.path.dirname(__file__), "..", "agent.json")))
ACC = AGENT["acceptance"]
SQ = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
SITE = Polygon([(20, 0), (30, 0), (30, 10), (20, 10)])


def test_navmesh_agent_never_narrower_than_player():
    cfg = navscene.recast_config(AGENT)
    p = AGENT["player"]
    assert cfg["walkableRadius"] * cfg["cs"] >= p["radius_m"]
    assert cfg["walkableRadius"] * cfg["cs"] - p["radius_m"] < cfg["cs"]
    assert cfg["walkableClimb"] * cfg["ch"] <= p["step_height_m"] + 1e-9
    assert cfg["walkableHeight"] * cfg["ch"] >= p["height_m"]


def test_corridor_carves_tagged_width_and_default():
    way = LineString([(-5, 5), (15, 5)])
    assert navscene.corridors(SQ, [(way, {"width": "2"})], 3.0).intersection(SQ).area == pytest.approx(20)
    assert navscene.corridors(SQ, [(way, {})], 3.0).intersection(SQ).area == pytest.approx(30)
    assert navscene.is_passage({"tunnel": "building_passage"}) and navscene.is_passage({"covered": "yes"}) and not navscene.is_passage({"highway": "footway"})


def test_complete_clear_path_passes():
    r = navscene.check_path([(-5, -5), (-5, 20), (15, 20)], (-5, -5), (15.5, 20), SITE, SQ, AGENT)
    assert r["complete"] and r["pass"] and r["endpoint_error_m"] == 0.5 and r["start_error_m"] == 0


def test_partial_path_reported_as_success_still_fails():
    r = navscene.check_path([(-5, -5), (-5, 1)], (-5, -5), (-5, 20), SITE, SQ, AGENT, success=True)
    assert r["success"] and not r["complete"] and not r["pass"] and r["endpoint_error_m"] == 19


def test_construction_and_building_crossings_fail():
    through_site = navscene.check_path([(15, 5), (35, 5)], (15, 5), (35, 5), SITE, SQ, AGENT)
    assert through_site["construction_m"] > 9.9 and not through_site["pass"]
    through_building = navscene.check_path([(-5, 5), (15, 5)], (-5, 5), (15, 5), SITE, SQ, AGENT)
    assert through_building["building_m"] > 9.8 and not through_building["pass"]


def test_path_must_start_at_spawn_and_have_two_points():
    spawn, goal = (-5, -5), (15, 20)
    only_goal = navscene.check_path([goal], spawn, goal, SITE, SQ, AGENT)
    assert not only_goal["pass"], "N-01: a path made only of the goal point never left spawn"
    near_goal = navscene.check_path([(14, 20), goal], spawn, goal, SITE, SQ, AGENT)
    assert not near_goal["pass"] and near_goal["start_error_m"] > ACC["start_error_m"], "N-01: a path must start within start_error_m of spawn"
    repeated = navscene.check_path([spawn, spawn], spawn, spawn, SITE, SQ, AGENT)
    assert not repeated["pass"], "N-01: a path needs at least 2 distinct points"


def test_player_capsule_must_clear_solids():
    grazing = navscene.check_path([(10.1, -5), (10.1, 20)], (10.1, -5), (10.1, 20), SITE, SQ, AGENT)
    assert grazing["building_m"] > 0 and not grazing["pass"], "N-02: score path.buffer(player radius), not the centreline, against solids"
    clear = navscene.check_path([(10.35, -5), (10.35, 20)], (10.35, -5), (10.35, 20), SITE, SQ, AGENT)
    assert clear["pass"] and clear["building_m"] == 0


def test_goal_against_the_wall_is_not_exempt():
    r = navscene.check_path([(15, 5), (10.1, 5)], (15, 5), (10.1, 5), SITE, SQ, AGENT)
    assert not r["pass"], "N-02: the endpoint is scored like every other point"


def test_goal_is_defined_one_radius_outside_the_wall():
    r, move = AGENT["player"]["radius_m"], ACC["endpoint_error_m"]
    goal = navscene.clear_point(Point(10, 5), SQ, r, move)
    assert r <= goal.distance(SQ) <= r + navscene.CLEARANCE_TOL_M + 1e-6 and goal.y == pytest.approx(5)
    assert navscene.clear_point(Point(-5, -5), SQ, r, move) == Point(-5, -5)
    with pytest.raises(ValueError, match="clear ground"):
        navscene.clear_point(Point(5, 5), SQ, r, move)


def test_player_capsule_must_clear_construction():
    outside_fence = navscene.check_path([(19.9, -5), (19.9, 20)], (19.9, -5), (19.9, 20), SITE, SQ, AGENT)
    assert outside_fence["construction_m"] > 0 and not outside_fence["pass"], "N-03: score the capsule, not the centreline, against construction"


def test_passages_closed_to_the_public_are_never_carved():
    tunnel = {"highway": "footway", "tunnel": "building_passage"}
    assert navscene.carves("1", tunnel, "tagged", set())
    assert not navscene.carves("1", {**tunnel, "foot": "no"}, "tagged", set()), "N-05: carving must use osmgeom.is_public_pedestrian"
    assert not navscene.carves("1", {**tunnel, "access": "private"}, "tagged+inferred", {"1"})
    assert not navscene.carves("2", {"highway": "footway", "access": "private"}, "tagged+inferred", {"2"})
    assert navscene.carves("2", {"highway": "footway"}, "tagged+inferred", {"2"})
    assert not navscene.carves("2", {"highway": "footway"}, "tagged", {"2"}), "inferred passages need the tagged+inferred variant"
    assert not navscene.carves("1", tunnel, "none", set())


def test_a_passage_drawn_from_wall_to_wall_opens_a_slanted_wall_for_its_full_width():
    """OSM ends a building_passage way on the wall: a corridor ending there too left a wedge of a slanted wall standing across the mouth."""
    slanted = Polygon([(0, 0), (10, 5), (10, 15), (0, 10)])
    corridor = navscene.corridors(slanted, [(LineString([(4, 2), (4, 12)]), {"width": "2"})], 3.0)
    assert slanted.intersection(corridor).area == pytest.approx(20), "2 m wide from wall to wall"
    court = Polygon([(-20, -20), (30, -20), (30, 40), (-20, 40)], [slanted.exterior.coords])
    corridor = navscene.corridors(court, [(LineString([(4, 12), (4, 40)]), {"width": "2"})], 3.0)
    assert court.intersection(corridor).area == pytest.approx(56), "from a courtyard's slanted wall to the outer wall"
