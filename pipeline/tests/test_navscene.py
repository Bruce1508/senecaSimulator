import json
import os

import pytest
from shapely.geometry import LineString, Polygon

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
    r = navscene.check_path([(-5, -5), (-5, 20), (15, 20)], (15.5, 20), SITE, SQ, ACC)
    assert r["complete"] and r["pass"] and r["endpoint_error_m"] == 0.5


def test_partial_path_reported_as_success_still_fails():
    r = navscene.check_path([(-5, -5), (-5, 1)], (-5, 20), SITE, SQ, ACC, success=True)
    assert r["success"] and not r["complete"] and not r["pass"] and r["endpoint_error_m"] == 19


def test_construction_and_building_crossings_fail():
    through_site = navscene.check_path([(15, 5), (35, 5)], (35, 5), SITE, SQ, ACC)
    assert through_site["construction_m"] == 10 and not through_site["pass"]
    through_building = navscene.check_path([(-5, 5), (15, 5)], (15, 5), SITE, SQ, ACC)
    assert through_building["building_m"] > 9.8 and not through_building["pass"]


RESULTS = os.path.join(os.path.dirname(__file__), "..", "..", "research", "validation", "results", "navcheck.json")


@pytest.mark.skipif(not os.path.exists(RESULTS), reason="run make navcheck first")
def test_slice_regressions():
    r = json.load(open(RESULTS))
    assert r["D_slice"]["pass"] and r["E_slice_with_inferred"]["pass"]
    assert r["A_baseline"]["construction_m"] > 0, "baseline must still expose the construction shortcut"
    assert r["C_fence_no_passage"]["success"] and not r["C_fence_no_passage"]["complete"], "partial path must be rejected"


def test_passages_closed_to_the_public_are_never_carved():
    tunnel = {"highway": "footway", "tunnel": "building_passage"}
    assert navscene.carves("1", tunnel, "tagged", set())
    assert not navscene.carves("1", {**tunnel, "foot": "no"}, "tagged", set()), "N-05: carving must use osmgeom.is_public_pedestrian"
    assert not navscene.carves("1", {**tunnel, "access": "private"}, "tagged+inferred", {"1"})
    assert not navscene.carves("2", {"highway": "footway", "access": "private"}, "tagged+inferred", {"2"})
    assert navscene.carves("2", {"highway": "footway"}, "tagged+inferred", {"2"})
    assert not navscene.carves("2", {"highway": "footway"}, "tagged", {"2"}), "inferred passages need the tagged+inferred variant"
    assert not navscene.carves("1", tunnel, "none", set())
