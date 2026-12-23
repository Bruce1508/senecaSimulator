import json

import numpy as np
import pytest
import shapely

import collision
import facades
import frame
import glb
import ground
import instances

AREA = shapely.box(0, 0, 30, 20)
BED = shapely.box(22, 1, 28, 6)
TERRACE_X, TERRACE_M = (18.0, 20.0), 0.9


def terrain_mesh():
    """A 1 m lattice over AREA and 5 m around it: a slope of 2 % east, and a terrace 0.9 m up, smeared into a ramp over TERRACE_X as the lidar grid does."""
    x, z = np.meshgrid(np.arange(-5.0, 36.0), np.arange(-5.0, 26.0))
    y = 10 + 0.02 * x + TERRACE_M * np.clip((x - TERRACE_X[0]) / (TERRACE_X[1] - TERRACE_X[0]), 0, 1)
    w, i = x.shape[1], np.arange(x.size).reshape(x.shape)[:-1, :-1].ravel()
    tri = np.concatenate([np.stack([i, i + w, i + 1], 1), np.stack([i + 1, i + w, i + w + 1], 1)])
    return np.stack([x.ravel(), y.ravel(), z.ravel()], 1), tri


def walked(terrain, solid):
    """What the player stands on: the terrain and the ground solids, as one mesh."""
    pos, tri = terrain
    return np.concatenate([pos, *solid.pos]), np.concatenate([tri, np.concatenate(solid.tri) + len(pos)])


def box(x0, z0, x1, z1):
    return [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]


LAYOUT = {
    "features": [
        {"id": "lot", "kind": "asphalt", "evidence": ["ortho", "city"], "ring": box(0, 0, 14.3, 20), "holes": [box(4, 4, 7, 6)], "curb": 0.15},
        {"id": "path", "kind": "concrete", "evidence": ["ortho"], "line": [[-2, 10.2], [32, 10.2]], "width": 3.0},
        {"id": "bed", "kind": "mulch", "evidence": ["ortho", "osm"], "ring": box(22, 1, 28, 6), "osm": "way/1"},
        {"id": "stall", "kind": "paint", "colour": "white", "evidence": ["ortho"], "line": [[1, 2], [13, 2]], "width": 0.1, "dash": [2, 1]},
        {"id": "seat", "kind": "wall", "evidence": ["tour"], "line": [[22, 7], [28, 7]], "width": 0.4, "height": 0.45},
        {"id": "stairs", "kind": "steps", "evidence": ["ortho", "tour"], "ring": [[20, 12], [20, 14], [17.6, 14], [17.6, 12]], "count": 6, "tread": 0.3},
    ]
}


@pytest.fixture
def built(tmp_path):
    g = ground.Ground(*terrain_mesh(), AREA)
    meshes, painted, flights, _ = ground.build(LAYOUT, AREA, g, lambda pts: np.full(len(pts), 0.5), outside=AREA.buffer(2))

    def check(shift=0.0, only=None, flights=flights, osm=BED):
        """The checks on ground.glb as written, or written wrong: shifted up, with some materials only, with other flights or another OSM outline."""
        nodes = [
            (f"ground/{k}", np.concatenate(m.pos) + [0, shift, 0], np.concatenate(m.tri), {}, (k, [1, 1, 1, 1]), {"normal": np.concatenate(m.nrm)})
            for k, m in meshes.items()
            if only is None or k in only
        ]
        glb.write(tmp_path / "ground.glb", nodes, "test", quantize=True)
        return ground.check(tmp_path / "ground.glb", LAYOUT, AREA, g, flights, lambda ref: osm)

    return g, meshes, painted, flights, check


def test_a_later_feature_covers_an_earlier_one_and_the_lawn_is_what_is_left(built):
    region = {f["id"]: g for f, g in built[2]}
    assert region["path"].area == pytest.approx(30 * 3), "the path crosses the lot whole and ends at the area"
    assert region["lot"].area == pytest.approx(14.3 * 20 - 3 * 2 - 14.3 * 3), "the lot loses its island and the path"
    assert sum(g.area for g in region.values()) == pytest.approx(AREA.area), "no gap and no overlap"
    assert region["lawn"].contains(shapely.Point(5, 5)), "an island in the lot is lawn"


def test_the_checks_pass_on_the_bake_and_fail_on_a_wrong_one(built):
    check = built[4]
    good = check()
    assert all(c["pass"] for c in good.values()), good
    assert not check(shift=0.02)["on_terrain"]["pass"], "a surface 2 cm off the lidar terrain must fail"
    assert not check(only={"asphalt", "grass", "mulch"})["tiling"]["pass"], "a missing path must fail"
    steep = {"stairs": built[3]["stairs"]._replace(tops=built[3]["stairs"].tops * [1, 2, 1])}
    assert check(flights=steep)["risers"]["out_of_range_m"], "risers twice as high must fail"
    assert not check(osm=shapely.box(23, 1, 29, 6))["osm_outlines"]["pass"], "OSM moved the bed 1 m: ground.json is stale"


def test_a_flight_climbs_the_terrace_in_equal_risers_toward_the_high_side(built):
    g, meshes, _, flights, _ = built
    # From the ground at the foot to the ground at the top: the terrace plus 2.4 m of 2 % slope.
    assert np.diff(flights["stairs"].tops[:, 1]) == pytest.approx((TERRACE_M + 0.02 * 2.4) / 6)
    nosing = np.concatenate(meshes["nosing"].pos)
    x, y = nosing[:, 0].reshape(6, 4).mean(1), nosing[:, 1].reshape(6, 4).mean(1)
    assert (np.diff(x) > 0).all() and (np.diff(y) > 0).all(), "drawn from the high end, it still climbs east"
    assert (nosing[:, 1] > g.height(nosing[:, 0], nosing[:, 2]) + ground.LIFT_M).all(), "the smeared ramp stays under the treads"


def test_curbs_stand_beside_the_road_and_solid_faces_point_out(built):
    works = built[1]["works"]
    pos, tri, nrm = np.concatenate(works.pos), np.concatenate(works.tri), np.concatenate(works.nrm)
    face = np.cross(pos[tri[:, 1]] - pos[tri[:, 0]], pos[tri[:, 2]] - pos[tri[:, 0]])
    assert ((face * nrm[tri[:, 0]]).sum(1) > 0).all(), "winding agrees with the normals, or the face is culled"
    x, _, z = pos[tri].mean(1).T
    lot = shapely.Polygon(box(0, 0, 14.3, 20), [box(4, 4, 7, 6)]).difference(shapely.box(0, 8.7, 30, 11.7)).buffer(-0.01)
    assert not shapely.contains_xy(lot, x, z).any(), "a curb on the asphalt narrows the road"
    assert (shapely.distance(shapely.box(4, 4, 7, 6).boundary, shapely.points(x, z)) < 0.2).any(), "the island has a curb"


WALKWAY = shapely.LineString([(24.6, -2), (24.6, 22)])


def plants(tmp_path, clear_of=WALKWAY):
    """The bed's shrubs written and read back, planted clear of a walkway through the bed."""
    g = ground.Ground(*terrain_mesh(), AREA)
    _, painted, _, p = ground.build(LAYOUT, AREA, g, lambda pts: np.full(len(pts), 0.5), crossings=clear_of, radius=0.3)
    instances.write(tmp_path / "shrubs.bin", p[:, 0], g.height(p[:, 0], p[:, 1]) + ground.LIFT_M, p[:, 1], p[:, 2], p[:, 3])
    return instances.read(tmp_path / "shrubs.bin"), painted, g


def test_a_shrub_keeps_its_whole_radius_off_the_paving_and_the_walkway(tmp_path):
    """Beds were inset by 0.3 m whatever the plant's size, so wide shrubs overhung the paving, and beds on a mapped walkway were planted across it."""
    p, painted, g = plants(tmp_path)
    r = ground.check_shrubs(p, painted, g, WALKWAY, 0.3)
    assert len(p) > 8 and r["placement"]["pass"] and r["on_terrain"]["pass"], r
    unaware, *_ = plants(tmp_path, clear_of=ground.NOWHERE)
    assert ground.check_shrubs(unaware, painted, g, WALKWAY, 0.3)["placement"]["in_walkway"] > 0, "the check sees a shrub in the player's way"
    wide = p.copy()
    wide[:, 4] = 10.0
    assert ground.check_shrubs(wide, painted, g, ground.NOWHERE, 0.3)["placement"]["over_paving"] == len(p), "the check sees a shrub over the paving"
    sunk = p - np.array([0, 0.1, 0, 0, 0], "f4")
    assert not ground.check_shrubs(sunk, painted, g, WALKWAY, 0.3)["on_terrain"]["pass"]


def test_stairs_are_walked_on_a_ramp_over_every_nosing_and_curbs_drop_at_a_crossing():
    g = ground.Ground(*terrain_mesh(), AREA)
    _, _, solid, flights = ground.structures(LAYOUT, AREA, g, ground.shape(LAYOUT["features"][0]), ground.NOWHERE)
    assert len(flights["stairs"].tops) == 6
    assert collision.check_stairs(*walked(terrain_mesh(), solid), flights, 40, 1)["pass"], "a foot must never sink into a tread"
    drawn = np.concatenate([np.concatenate(terrain_mesh()[0][terrain_mesh()[1]])]).reshape(-1, 3)
    assert not collision.check_stairs(drawn, np.arange(len(drawn)).reshape(-1, 3), flights, 40, 1)["pass"], "the lidar ramp alone runs under the treads"
    near = lambda s, p: (np.hypot(*(np.concatenate(s.pos)[:, [0, 2]] - p).T) < 1.0).any()
    crossed = ground.structures(LAYOUT, AREA, g, ground.shape(LAYOUT["features"][0]), shapely.LineString([(10, 15), (18, 15)]))[2]
    assert near(solid, [14.4, 15]) and not near(crossed, [14.4, 15]), "a mapped walkway crosses at a dropped curb"


def test_the_wall_check_fails_when_a_ground_wall_can_be_walked_through():
    """The player walked through every seat wall while ground.glb was only drawn."""
    layout = {
        "area": list(AREA.exterior.coords),
        "features": [{"id": "seat", "kind": "wall", "line": [[2, 10], [18, 10]], "width": 0.4, "height": 0.45, "evidence": ["ortho"]}],
    }
    tpos, ttri = terrain_mesh()
    g = ground.Ground(tpos, ttri, AREA)
    solid = ground.structures(layout, AREA, g, ground.NOWHERE, ground.NOWHERE)[2]

    def height(e, n):
        x, _, z = frame.to_world(e, n, 0.0)
        return g.height(x, z) + frame.from_world(0.0, 0.0, 0.0)[2]

    check = lambda pos, tri: collision.check_walls(pos, tri, layout, AREA, height)
    ok = check(np.concatenate(solid.pos), np.concatenate(solid.tri))
    assert ok["pass"] and ok["samples"] > 10, ok
    assert check(tpos, ttri)["open"] == ok["samples"], "with the terrain alone the whole wall is open"
    assert ground.blocking(layout, AREA, 0.35).area == pytest.approx(16 * 0.4, rel=0.1) and ground.blocking(layout, AREA, 0.5).is_empty


def test_a_flight_on_a_cross_slope_meets_its_paving_at_both_ends():
    """On a cross slope the first face was up to 0.32 m high and the last tread stood 0.42 m above the paving behind it, on one side of the flight."""
    pos, tri = terrain_mesh()
    pos = pos + np.stack([0 * pos[:, 0], 0.1 * pos[:, 2], 0 * pos[:, 0]], 1)
    g = ground.Ground(pos, tri, AREA)
    stairs = LAYOUT["features"][-1]
    works, _, _, flights = ground.structures({"features": [stairs]}, AREA, g, ground.NOWHERE, ground.NOWHERE)
    dpos, dtri = walked((pos + [0, ground.LIFT_M, 0], tri), works)
    f = flights["stairs"]
    z = np.linspace(12.05, 13.95, 9)
    drawn = lambda x: collision.surface(dpos, dtri, np.stack([np.full(9, x), z], 1))
    first, last = drawn(17.61) - drawn(17.59), drawn(19.99) - drawn(20.01)
    assert first == pytest.approx(np.diff(f.tops[:, 1]).mean(), abs=0.01), f"the first face is not a riser: {first.round(3).tolist()}"
    assert np.abs(last).max() < 0.03, f"the top edge is a ledge: {last.round(3).tolist()}"
    assert ground.check_flights(g, flights)["pass"]
    top, foot = f.landings
    level = np.array(foot)
    level[0, :, 1] -= np.linspace(0, 0.1, level.shape[1])
    broken = {"uneven_m": [top, level], "ends_m": [top + [0, 0.1, 0], foot]}
    for what, landings in broken.items():
        result = ground.check_flights(g, {"stairs": f._replace(landings=landings)})
        assert list(result[what]) == ["stairs"] and not result["pass"], f"a flight that misses its paving passes: {result}"


def test_the_curb_and_seating_checks_fail_when_the_solids_lack_them():
    """No check looked at curbs or seating tiers, so collision.glb could lose them and still pass (S4)."""
    lot = LAYOUT["features"][0]
    seats = {"id": "tiers", "kind": "seating", "evidence": ["tour"], "ring": [[17.7, 3], [17.7, 8], [20.4, 8], [20.4, 3]], "count": 3, "tread": 0.7}
    tpos, ttri = terrain_mesh()
    g, road = ground.Ground(tpos, ttri, AREA), ground.shape(lot)
    height = lambda e, n: g.height(*(np.asarray(v) for v in frame.to_world(e, n, 0.0 * e)[::2])) + frame.from_world(0.0, 0.0, 0.0)[2]

    def checks(*features):
        """The checks of a layout with the lot and the tiers, on the solids that only `features` give."""
        solid = ground.structures({"features": list(features)}, AREA, g, road, ground.NOWHERE)[2]
        pos, tri = (np.concatenate(solid.pos), np.concatenate(solid.tri)) if solid.count else (np.zeros((0, 3)), np.zeros((0, 3), int))
        flights = ground.structures({"features": [seats]}, AREA, g, road, ground.NOWHERE)[3]
        strip = ground.curb_strip({"features": [lot]}, AREA, road, ground.NOWHERE)
        return collision.check_curbs(pos, tri, strip, lot["curb"], height, 1), collision.check_seating(pos, tri, flights, 1)

    curbs, tiers = checks(lot, seats)
    assert curbs["pass"] and curbs["samples"] > 50 and tiers["pass"] and tiers["samples"] == 15, (curbs, tiers)
    assert not checks(seats)[0]["pass"], "the road's curb is missing from the solids"
    assert not checks(lot)[1]["pass"], "the seating tiers are missing from the solids"
    assert not collision.check_seating(tpos, ttri, {}, 1)["pass"], "a flight of the layout that was not built must fail"
    assert not collision.check_stairs(tpos, ttri, {}, 40, 1)["pass"], "a stair of the layout that was not built must fail"


def test_the_lawn_fades_out_over_open_ground_only(built):
    edge = np.concatenate(built[1]["lawn_edge"].pos)
    d = shapely.distance(AREA, shapely.points(edge[:, 0], edge[:, 2]))
    assert d.max() == pytest.approx(2, abs=0.05) and not shapely.contains_xy(AREA, edge[:, 0], edge[:, 2]).any()


def test_the_layout_cites_its_evidence_and_two_sources_make_an_outline_verified():
    assert ground.status({"evidence": ["ortho"]}) == "estimated"
    assert ground.status({"evidence": ["ortho", "tour"]}) == "verified"
    features = json.load(open(ground.LAYOUT))["features"]
    assert len({f["id"] for f in features}) == len(features)
    for f in features:
        assert f["evidence"] and set(f["evidence"]) <= {"osm", "city", "ortho", "tour"} and len(set(f["evidence"])) == len(f["evidence"]), f["id"]
        assert "osm" not in f or "osm" in f["evidence"], f"{f['id']} copies an OSM outline without citing it"


@pytest.mark.parametrize("name", [n for n, (_, _, tex) in ground.MATERIALS.items() if tex and n != "lawn_edge"])
def test_textures_are_reproducible_and_tile_without_a_seam(name):
    n = ground.MATERIALS[name][2][1]
    img = ground.texture(name, n)
    assert img.shape == (n, n, 3) and facades.png(img) == facades.png(ground.texture(name, n))
    grey = img.astype(float).mean(2)
    step = np.abs(np.diff(grey, axis=1, append=grey[:, :1])).mean(0)
    assert step[-1] <= step[:-1].max() + 1, "the step over the wrap is no larger than the texture's own"


def test_stairs_on_ground_that_slopes_across_them_start_and_end_without_a_ledge():
    """Treads cover the highest ground under them, so on a cross slope the ramp began up to 0.45 m above the ground and the player could not climb it."""
    pos, tri = terrain_mesh()
    pos = pos + np.stack([0 * pos[:, 0], 0.15 * pos[:, 2], 0 * pos[:, 0]], 1)
    g = ground.Ground(pos, tri, AREA)
    _, _, solid, flights = ground.structures(LAYOUT, AREA, g, ground.NOWHERE, ground.NOWHERE)
    result = collision.check_stairs(*walked((pos, tri), solid), flights, 40, 1)
    assert result["pass"], result


def test_every_drawn_riser_is_the_same_and_ground_through_a_tread_fails():
    """The treads were each raised to clear the smeared lidar ramp, so the drawn risers differed (S1); now they are equal and buried ones are reported."""
    pos, tri = terrain_mesh()
    g = ground.Ground(pos, tri, AREA)
    stairs = LAYOUT["features"][-1]
    _, _, _, flights = ground.structures({"features": [stairs]}, AREA, g, ground.NOWHERE, ground.NOWHERE)
    rises = np.diff(flights["stairs"].tops[:, 1])
    assert np.ptp(rises) < 1e-9, f"drawn risers differ: {rises.round(3).tolist()}"
    assert ground.check_flights(g, flights)["pass"]
    late = stairs | {"ring": [[21.4, 12], [21.4, 14], [19, 14], [19, 12]]}
    _, _, _, flights = ground.structures({"features": [late]}, AREA, g, ground.NOWHERE, ground.NOWHERE)
    result = ground.check_flights(g, flights)
    assert not result["pass"] and list(result["buried_m"]) == ["stairs"], "the lidar ramp starts 1 m before this flight and covers its treads"
