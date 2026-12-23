import json
import struct

import numpy as np
import pytest
import shapely
from test_buildings import AREA, E0, FOOT, N0, lidar, write_inputs

import buildings
import collision
import frame
import glb
import osmgeom
import props
import terrain

AGENT = json.load(open("agent.json"))
PASSAGE = shapely.LineString([(E0 + 15, N0 - 25), (E0 + 15, N0 + 25)])
TUNNEL = {"highway": "footway", "tunnel": "building_passage"}
BIN = (E0 + 30, N0)
SITE = shapely.box(E0 - 30, N0 - 70, E0 + 30, N0 - 30)
WAYS = [
    ("7", shapely.Polygon(FOOT.exterior), {"building": "college"}),
    ("21", PASSAGE, TUNNEL),
    ("22", shapely.LineString([(E0 - 16, N0 - 25), (E0 - 16, N0 + 25)]), TUNNEL | {"foot": "private"}),
    ("23", shapely.LineString([(E0 - 2, N0 - 25), (E0 - 2, N0 + 25)]), {"highway": "footway"}),
    ("24", shapely.LineString([(E0 + 5, N0 - 25), (E0 + 5, N0 + 25)]), {"highway": "primary", "tunnel": "building_passage"}),
    ("30", SITE, {"landuse": "construction"}),
]


@pytest.fixture(autouse=True, scope="module")
def only_the_synthetic_site(tmp_path_factory):
    """The synthetic site covers real ground where facades.json has a building of its own and props.json its objects: here it has one litter bin."""
    plan = tmp_path_factory.mktemp("props") / "props.json"
    x, _, z = frame.to_world(*BIN, 0.0)
    litter = {"id": "bin-1", "model": "bin_litter", "at": [float(x), float(z)], "yaw_deg": 0, "evidence": ["photo"], "confidence": "inferred"}
    plan.write_text(json.dumps({"objects": [litter], "lines": []}))
    with pytest.MonkeyPatch.context() as m:
        m.setattr(buildings, "unmapped", dict)
        m.setattr(props, "LAYOUT", plan)
        yield


@pytest.fixture(scope="module")
def scene(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("scene")
    osm, cv, hr = write_inputs(tmp, *WAYS)
    out = tmp / "k_cite"
    terrain.main(osm, cv, hr, out)
    assert buildings.main(osm, cv, "agent.json", hr, out) == 0
    code = collision.main(osm, cv, "agent.json", hr, out)
    _, tpos, ttri, _ = glb.read(out / "terrain.glb")[0]
    return {"osm": osm, "out": out, "code": code, "terrain": (tpos, ttri), "ground": collision.ground_of(tpos, ttri)}


def carve(scene, tags=TUNNEL, passage=AGENT["passage"]):
    """The test building with PASSAGE carved under tags and passage, merged with the terrain."""
    dtm, dsm, T, _ = lidar()
    b = buildings.building(FOOT, dtm, dsm, T, [("21", PASSAGE, tags)], passage)
    return buildings.merge([scene["terrain"], (b["pos"], b["tri"])])


def test_furniture_check_fails_when_an_object_is_not_solid(scene):
    assert json.load(open(scene["out"] / "bake_report.json"))["collision"]["checks"]["furniture"] == {"obstacles": 1, "open": 0, "pass": True}
    x, _, z = frame.to_world(*BIN, 0.0)
    box = (shapely.box(x - 0.3, z - 0.3, x + 0.3, z + 0.3), 0.0, 900.0)
    assert not collision.check_furniture(*scene["terrain"], [box])["pass"], "nothing stands there, so the player walks through what is drawn"


def test_hits_finds_segments_through_a_triangle_only():
    pos = np.array([[0, 0, 0], [2, 0, 0], [0, 2, 0]], "<f4")
    tri = np.array([[0, 1, 2]], "<u4")
    p0 = np.array([[0.5, 0.5, -1], [3, 3, -1], [0.5, 0.5, 0.5], [-1, 0.5, 0]], "float64")
    p1 = np.array([[0.5, 0.5, 1], [3, 3, 1], [0.5, 0.5, 2], [3, 0.5, 0]], "float64")
    assert collision.hits(pos, tri, p0, p1).tolist() == [True, False, False, False], "through, beside, short of, and in the plane"


def test_passage_ways_are_only_tagged_public_footways(scene):
    ways = buildings.passage_ways(osmgeom.load(scene["osm"]), AREA)
    assert [w for w, _, _ in ways] == ["21"], "a private, an untagged and a non-footway passage are never carved"


def test_a_way_that_only_touches_a_footprint_or_has_no_width_carves_nothing():
    corner = shapely.LineString([(E0 + 20, N0 + 15), (E0 + 30, N0 + 25)])
    assert buildings.corridor(FOOT, [("25", corner, TUNNEL)], AGENT["passage"]) is None, "touching a corner is not passing through"
    assert buildings.corridor(FOOT, [("26", PASSAGE, TUNNEL | {"width": "0"})], AGENT["passage"]) is None, "a zero-width corridor is no corridor"


def test_bake_carves_the_passage_and_every_collision_check_passes(scene):
    out = scene["out"]
    report = json.loads((out / "bake_report.json").read_text())
    c = report["collision"]["checks"]
    assert scene["code"] == 0 and all(v["pass"] for v in c.values()), c
    assert [r["way_id"] for r in c["passages"]["rows"]] == ["21"]
    assert c["passages"]["clear_width_m"] == 1.0 and c["passages"]["clearance_m"] == 2.25
    assert c["fence"]["length_m"] == pytest.approx(100, abs=0.5), "the site boundary inside the slice: 60 m north edge and 2 x 20 m sides"
    assert report["buildings"]["checks"]["G8"]["pass"], "the slab roof keeps the footprint whole"
    p = {b["node"]: b["passage"] for b in report["buildings"]["buildings"]}["bld:7"]
    assert p["way_ids"] == ["21"] and p["ceiling_m"] == pytest.approx(p["floor_max_m"] + AGENT["passage"]["clearance_m"], abs=1e-3)
    data = (out / "collision.glb").read_bytes()
    doc = json.loads(data[20 : 20 + struct.unpack("<I", data[12:16])[0]])
    assert len(doc["meshes"]) == 1 and "materials" not in doc, "collision.glb is one mesh, positions and indices only"
    h = report["hoarding"]
    assert h["checks"]["matches_collision_fence"]["pass"] and h["mesh"]["triangles"] > 0
    ((name, _, _, extras),) = glb.read(out / "hoarding.glb")
    assert name == "hoarding" and extras["estimated"] is True, "the hoarding follows the OSM site boundary, not a surveyed line"


def test_no_opening_has_an_invisible_wall_across_it():
    """The cut was clipped to its footprint, so subtracting it left zero-width walls across the mouths of the D-E passage and of CITE's walkway."""
    fixture = "tests/fixtures/navslice"
    osm = osmgeom.load(f"{fixture}/campus_slice.osm")
    area = shapely.Polygon(json.load(open(f"{fixture}/crossval.json"))["slice"]["geometry_2952"]["envelope"])
    solids, carved = buildings.solids(osm, area, AGENT["passage"], json.load(open(terrain.FACADES))["buildings"])
    opened = solids.buffer(-0.01, join_style="mitre").buffer(0.01, join_style="mitre")
    assert carved and solids.boundary.length == pytest.approx(opened.boundary.length, abs=3.0), "only the 2 m tip of the wedge beside D is that thin"


def test_only_the_raised_part_of_a_building_stops_being_solid(scene):
    """A canopy on posts is part of a building's footprint: taking the whole footprint for posts left the rest of building B out of the solids."""
    spec = {"raised": {"underside_y": 12.0, "post_m": 0.5, "posts": [[-7.0, 10.0]], "plan": [[-20.0, -20.0], [-4.0, -20.0], [-4.0, 40.0], [-20.0, 40.0]]}}
    whole, _ = buildings.solids(osmgeom.load(scene["osm"]), AREA, AGENT["passage"], {})
    solids, _ = buildings.solids(osmgeom.load(scene["osm"]), AREA, AGENT["passage"], {"7": spec})
    strip = shapely.box(E0 - 20, N0 - 15, E0 - 14, N0 + 15)
    assert solids.area == pytest.approx(whole.area - whole.intersection(strip).area + 0.25, abs=0.05), "the building beside the canopy, and the post"


def test_an_edge_split_by_a_roof_tier_leaves_no_sliver_when_it_is_opened():
    """A roof tier has vertices along the outline that the opened plan lacks: rounded, they stand off the line, and the bridge kept a wall along its edge."""
    corners = np.array([[E0, N0], [E0 + 30.1, N0 + 9.7], [E0 + 27.3, N0 + 18.9], [E0 - 2.9, N0 + 9.1]])
    on_edge = corners[0] + (corners[1] - corners[0]) * np.array([[0.13], [0.37], [0.71]]) + [[2e-5, -2e-5]]
    tier = shapely.Polygon(np.vstack([corners[:1], on_edge, corners[1:]]))
    assert not tier.difference(shapely.Polygon(corners)).is_empty, "the case has slivers"
    assert buildings.less(tier, shapely.Polygon(corners)).is_empty


def test_hoarding_texture_runs_along_the_fence_and_down_from_its_top():
    lines = shapely.MultiLineString([[(100, 200), (110, 200)], [(110, 200), (110, 230)]])
    at = np.array([[100, 200, 12.5], [105, 200, 9.0], [110, 220, 12.9]])
    pos = np.stack(frame.to_world(*at.T), 1)
    uv = collision.hoarding_uv(pos, lines, lambda e, n: np.full(len(e), 10.0), 2.5)
    repeat = collision.PANELS * collision.PANEL_M
    assert np.allclose(uv, [[0, 0], [5 / repeat, 1 + buildings.SKIRT_M / 2.5], [30 / repeat, 0]], atol=1e-3)


def test_hoarding_check_fails_when_the_hoarding_is_not_the_collision_fence(scene):
    _, pos, tri = collision.fence(SITE, AREA, scene["ground"], AGENT["fence_height_m"])
    wall = pos[tri]
    assert collision.check_hoarding(pos, tri, wall)["pass"]
    assert not collision.check_hoarding(pos + np.array([0, 0.5, 0], "<f4"), tri, wall)["pass"], "a hoarding lifted off the fence"
    assert not collision.check_hoarding(pos, tri[1:], wall)["pass"], "a hoarding missing a panel"
    assert not collision.check_hoarding(pos, tri[:0], wall[:0])["pass"], "no hoarding is a failure, not a pass"


def test_passage_check_fails_when_narrower_or_lower_than_the_player_needs(scene):
    ground, line = scene["ground"], [("21", "bld:7", PASSAGE.intersection(FOOT))]
    assert collision.check_passages(*carve(scene), line, ground, AGENT)["pass"]
    narrow = collision.check_passages(*carve(scene, TUNNEL | {"width": "0.8"}), line, ground, AGENT)
    assert not narrow["pass"] and narrow["rows"][0]["side_blocked"] > 0
    low = collision.check_passages(*carve(scene, passage={"default_width_m": 3.0, "clearance_m": 2.0}), line, ground, AGENT)
    assert not low["pass"] and low["rows"][0]["overhead_blocked"] > 0
    assert not collision.check_passages(*scene["terrain"], [], ground, AGENT)["pass"], "no carved passage is a failure, not a pass"


def test_fence_check_fails_when_the_fence_is_missing_or_too_low(scene):
    ground, h = scene["ground"], AGENT["fence_height_m"]
    lines, pos, tri = collision.fence(SITE, AREA, ground, h)
    assert collision.check_fence(pos, tri, lines, ground, h)["pass"]
    _, low_pos, low_tri = collision.fence(SITE, AREA, ground, h - 0.5)
    assert collision.check_fence(low_pos, low_tri, lines, ground, h)["open"] == len(collision.across(lines, collision.SAMPLE_M)[0])
    tpos, ttri = scene["terrain"]
    assert not collision.check_fence(tpos, ttri[:0], lines, ground, h)["pass"]


def test_seam_check_fails_when_walls_stop_at_the_base_on_a_slope(scene):
    dtm, dsm, T, _ = lidar()
    b = buildings.building(FOOT, dtm, dsm, T)
    walls, ground = FOOT.boundary, scene["ground"]
    assert collision.check_seam(b["pos"], b["tri"], walls, ground)["pass"]
    pos, tri = buildings.prism(FOOT, b["base"], 185.0)
    assert collision.check_seam(pos, tri, walls, ground)["open"] > 0, "walls cut at the DTM p10 leave a gap on the downhill side"


def test_fence_sheets_are_level_and_clear_the_highest_ground_under_them():
    """A straight fence over a 1.5 m bump: a sheet set by its corners alone dips below fence height, one that follows the ground bends like rubber."""
    ground = lambda e, n: 170.0 + 1.5 * np.exp(-(((np.asarray(e) - E0 - 10) / 3) ** 2))
    lines, pos, tri = collision.fence(shapely.box(E0 - 30, N0, E0 + 30, N0 + 20), shapely.box(E0 - 20, N0 - 10, E0 + 20, N0 + 10), ground, 2.5)
    r = collision.check_fence(pos, tri, lines, ground, 2.5)
    assert r["pass"] and r["open"] == 0, f"a sheet must stand on the highest ground sampled every FENCE_STEP_M: {r}"
    tops = pos[tri][:, :, 1]
    roof = np.ptp(tops, axis=1) < 1e-6
    assert roof.any() and all(np.ptp(t) < 1e-6 or np.ptp(t) > 2 for t in tops), "every sheet has a level top: a sloped edge would be a bent sheet"


def test_a_site_corner_that_only_touches_the_area_is_no_fence_and_no_crash():
    """The boundary inside the area was then a line and a point, and the point stopped the whole bake with a GEOSException."""
    area = shapely.box(E0, N0, E0 + 40, N0 + 40)
    site = shapely.union_all([shapely.box(E0 + 10, N0 + 10, E0 + 50, N0 + 30), shapely.Polygon([(E0 - 5, N0 + 2), (E0, N0 + 5), (E0 - 5, N0 + 8)])])
    assert site.boundary.intersection(area).geom_type == "GeometryCollection"
    ground = lambda e, n: np.full(np.shape(np.atleast_1d(e)), 10.0)
    lines, pos, tri = collision.fence(site, area, ground, 2.5)
    assert lines.length == 80 and len(tri) and np.isfinite(collision.hoarding_uv(pos, lines, ground, 2.5)).all()


def test_no_trunk_at_all_fails_the_trunk_check():
    none = np.zeros(0)
    assert not collision.check_trunks(np.zeros((0, 3)), np.zeros((0, 3), int), none, none, none)["pass"]
