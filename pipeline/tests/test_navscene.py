import json
import os
import subprocess

import pytest
from shapely.geometry import LineString, Point, Polygon

import fetch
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


def test_roofs_face_up_for_recast():
    m = navscene.Mesh()
    m.prism(SQ, 0, 5)
    tops = [m.idx[i : i + 3] for i in range(0, len(m.idx), 3) if all(m.pos[j][1] == 5 for j in m.idx[i : i + 3])]
    for a, b, c in tops:
        (ax, _, az), (bx, _, bz), (cx, _, cz) = m.pos[a], m.pos[b], m.pos[c]
        assert (bz - az) * (cx - ax) - (bx - ax) * (cz - az) > 0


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


HERE = os.path.dirname(__file__)
FIX = os.path.join(HERE, "fixtures", "navslice")
AGENT_PATH = os.path.join(HERE, "..", "agent.json")


def test_slice_regressions(tmp_path):
    """N-04: run the slice navcheck now, on the committed clipped fixture, and compare the result's input hashes; never read an old result."""
    for name, sha in json.load(open(f"{FIX}/fixture.json"))["files"].items():
        assert fetch.sha256([f"{FIX}/{name}"]) == sha, f"fixture {name} differs from fixture.json: regenerate it with make navfixture"
    osm, hrdem = f"{FIX}/campus_slice.osm", f"{FIX}/hrdem"
    scenes, paths, out = f"{tmp_path}/navscenes", f"{tmp_path}/navpaths.json", f"{tmp_path}/navcheck.json"
    navscene.build(osm, f"{FIX}/crossval.json", f"{FIX}/conflicts.json", hrdem, AGENT_PATH, scenes)
    subprocess.run(["node", "navmesh_check.mjs", scenes, paths], cwd=os.path.join(HERE, "..", "experiments"), check=True)
    assert navscene.check(scenes, paths, AGENT_PATH, out) == 0
    r = json.load(open(out))
    collision = {v: fetch.sha256([f"{scenes}/{v}.json"]) for v in navscene.VARIANTS}
    assert r["inputs"] == {**navscene.input_hashes(osm, hrdem, AGENT_PATH), "collision": collision}, "navcheck.json must record the inputs of this run"
    assert r["D_slice"]["pass"] and r["E_slice_with_inferred"]["pass"]
    assert r["A_baseline"]["construction_m"] > 0, "baseline must still expose the construction shortcut"
    assert r["C_fence_no_passage"]["success"] and not r["C_fence_no_passage"]["complete"], "partial path must be rejected"

    other_agent = f"{tmp_path}/agent.json"
    json.dump({**AGENT, "fence_height_m": AGENT["fence_height_m"] + 1}, open(other_agent, "w"))
    with pytest.raises(ValueError, match="stale"):
        navscene.check(scenes, paths, other_agent, out)
    scene = json.load(open(f"{scenes}/D_slice.json"))
    scene["target"][0] += 5
    json.dump(scene, open(f"{scenes}/D_slice.json", "w"))
    with pytest.raises(ValueError, match="stale"):
        navscene.check(scenes, paths, AGENT_PATH, out)
    os.remove(f"{scenes}/D_slice.json")
    with pytest.raises(FileNotFoundError):
        navscene.check(scenes, paths, AGENT_PATH, out)


def test_passages_closed_to_the_public_are_never_carved():
    tunnel = {"highway": "footway", "tunnel": "building_passage"}
    assert navscene.carves("1", tunnel, "tagged", set())
    assert not navscene.carves("1", {**tunnel, "foot": "no"}, "tagged", set()), "N-05: carving must use osmgeom.is_public_pedestrian"
    assert not navscene.carves("1", {**tunnel, "access": "private"}, "tagged+inferred", {"1"})
    assert not navscene.carves("2", {"highway": "footway", "access": "private"}, "tagged+inferred", {"2"})
    assert navscene.carves("2", {"highway": "footway"}, "tagged+inferred", {"2"})
    assert not navscene.carves("2", {"highway": "footway"}, "tagged", {"2"}), "inferred passages need the tagged+inferred variant"
    assert not navscene.carves("1", tunnel, "none", set())
