from shapely.geometry import LineString, Point, Polygon

import conflicts

SQ = Polygon([(0, 0), (20, 0), (20, 20), (0, 20)])
ROOF = lambda pts: [6.0] * len(pts)
GROUND = lambda pts: [0.2] * len(pts)


def pb(paths, buildings=None, entrances=(), roof=ROOF):
    out = conflicts.detect(buildings or [("b", SQ, {"building": "yes"})], paths, list(entrances), [], roof)
    return [c for c in out if c["type"] == "path_building"]


def test_untagged_pass_through_under_roof():
    c = pb([("p", LineString([(-5, 10), (25, 10)]), {"highway": "footway"})])
    assert [x["class"] for x in c] == ["untagged_pass_through_under_roof"] and c[0]["overlap_m"] == 20


def test_tagged_passage_is_kept():
    c = pb([("p", LineString([(-5, 10), (25, 10)]), {"highway": "footway", "tunnel": "building_passage"})])
    assert c[0]["class"] == "tagged_passage"


def test_no_roof_in_lidar():
    assert pb([("p", LineString([(-5, 10), (25, 10)]), {"highway": "footway"})], roof=GROUND)[0]["class"] == "no_roof_in_lidar"


def test_overdrawn_entrance_and_untagged_terminus():
    path = [("p", LineString([(-5, 10), (4, 10)]), {"highway": "footway"})]
    with_door = pb(path, entrances=[("e", Point(0, 10), {"entrance": "main"})])
    assert with_door[0]["class"] == "entrance_approach_overdrawn" and with_door[0]["depth_m"] == 4
    assert pb(path)[0]["class"] == "terminates_inside_untagged"


def test_below_tolerance_not_reported():
    assert pb([("p", LineString([(-5, 10), (0.8, 10)]), {"highway": "footway"})]) == []


def test_courtyard_hole_is_not_counted():
    ring = Polygon([(0, 0), (20, 0), (20, 20), (0, 20)], [[(5, 5), (15, 5), (15, 15), (5, 15)]])
    c = pb([("p", LineString([(-5, 10), (25, 10)]), {"highway": "footway"})], buildings=[("b", ring, {"building": "yes"})])
    assert c[0]["overlap_m"] == 10


def test_roof_structure_entrances_construction_and_overlap():
    out = conflicts.detect([("b", SQ, {"building": "roof"}), ("c", Polygon([(19, 0), (30, 0), (30, 20), (19, 20)]), {"building": "yes"})],
                           [("p", LineString([(-5, 10), (40, 10)]), {"highway": "footway"})],
                           [("e1", Point(-3, 10), {"entrance": "yes"}), ("e2", Point(0, 5), {"entrance": "yes"}), ("e3", Point(55, 5), {"entrance": "yes"})],
                           [("s", Polygon([(50, 0), (60, 0), (60, 10), (50, 10)]), {"landuse": "construction"})], ROOF)
    classes = sorted(c["class"] for c in out)
    assert "under_roof_structure" in classes and "building_overlap" in classes
    assert classes.count("entrance_off_wall") == 1 and "entrance_in_construction" in classes
    assert all(c["action"] for c in out)
