"""context.py: the ground's join with the slice mesh, the buildings' walls and roofs, the photo's autumn, and the skip on a small lidar window."""

import json
from types import SimpleNamespace

import numpy as np
import shapely
from rasterio.transform import Affine

import context
import terrain


def test_tin_keeps_every_edge_of_a_staircase_outline_and_covers_the_rest():
    stairs = shapely.Polygon([(-20, -20), (20, -20), (20, 0), (19, 0), (19, 1), (18, 1), (18, 2), (17, 2), (17, 20), (-20, 20)]).segmentize(1.0)
    slope = lambda x, z: 0.02 * x + 0.01 * z
    c, r = np.meshgrid(np.arange(context.AREA[0], context.AREA[2] + 1, 10.0), np.arange(context.AREA[1], context.AREA[3] + 1, 10.0))
    samples = np.c_[c.ravel(), r.ravel()]
    pos, tri = context.tin(slope, samples, slope(*samples.T), stairs)
    hole = shapely.get_coordinates(stairs.exterior)[:-1]
    assert np.allclose(pos[: len(hole), [0, 2]], hole)
    edges, outline = context.boundary(pos, tri)
    have = {frozenset((tuple(pos[i, [0, 2]]), tuple(pos[j, [0, 2]]))) for i, j in edges}
    want = {frozenset((tuple(a), tuple(b))) for a, b in zip(hole, np.roll(hole, -1, 0), strict=True)}
    assert want <= have, "an edge of the slice outline is not an edge of the context ground: a gap would open there"
    covered = shapely.area(shapely.polygons(pos[tri][:, :, [0, 2]])).sum()
    assert abs(covered - (shapely.box(*context.AREA).area - stairs.area)) < 1.0
    a, b, c = (pos[tri[:, k]] for k in range(3))
    assert (np.cross(b - a, c - a)[:, 1] > 0).all(), "a ground triangle faces down"


def test_walls_face_away_from_the_building():
    for poly in (shapely.box(0, 0, 10, 6), shapely.Polygon([(0, 0), (0, 6), (10, 6), (10, 0)])):
        mesh = context.Mesh()
        context.walls(mesh, context.ring_of(poly), 0.0, 3.0, context.linear("#808080"))
        _, pos, tri, _, _, attrs = mesh.node("m", None)
        a, b, c = (pos[tri[:, k]] for k in range(3))
        out = (a + b + c) / 3 - [5.0, 1.5, 3.0]
        assert (np.sum(np.cross(b - a, c - a) * out, 1) > 0).all()
        assert attrs["uv"].shape == (len(pos), 2)


def test_cap_faces_up():
    mesh = context.Mesh()
    context.cap(mesh, shapely.Polygon([(0, 0), (8, 0), (8, 4), (4, 4), (4, 9), (0, 9)]), 5.0, context.linear("#808080"))
    _, pos, tri, *_ = mesh.node("m", None)
    a, b, c = (pos[tri[:, k]] for k in range(3))
    assert (np.cross(b - a, c - a)[:, 1] > 0).all()


def test_autumn_turns_crowns_and_burnt_grass_and_darkens_only_the_mapped_asphalt():
    rng = np.random.default_rng(1)
    rgb = np.full((120, 120, 3), 0.55, "float32")
    rgb[:, 60:] = (0.25, 0.42, 0.18)
    rgb[:, 60:] *= rng.uniform(0.6, 1.3, (120, 60, 1)).astype("float32")
    rgb[:60, :25] = (0.62, 0.52, 0.38)
    none = np.zeros((120, 120), bool)
    road, soil = none.copy(), none.copy()
    road[90:, :25] = soil[:30, :12] = True
    out = context.autumn(rgb.copy(), none, road, soil)
    grey, leaves = out[20:100, 30:45], out[20:100, 75:110]
    assert np.ptp(grey.mean((0, 1))) < 0.01
    assert leaves[..., 0].mean() > leaves[..., 1].mean(), "summer crowns stayed green"
    assert out[100:115, 5:20].mean() < 0.9 * grey.mean(), "asphalt under the road mask is as pale as the photo's"
    burnt, bare = out[40:55, 5:20], out[5:25, 2:9]
    assert burnt[..., 1].mean() > burnt[..., 0].mean(), "burnt grass stayed brown"
    assert bare[..., 0].mean() > bare[..., 1].mean(), "the construction site's soil turned into lawn"


def test_surfaces_put_paving_where_the_photo_is_pale_and_grey_but_never_over_a_mapped_road_or_soil():
    rgb = np.full((60, 60, 3), (0.3, 0.45, 0.2), "float32")
    rgb[:, 30:] = 0.75
    road, soil = np.zeros((60, 60), bool), np.zeros((60, 60), bool)
    road[:20], soil[40:] = True, True
    walk, verge = np.zeros((60, 60), bool), np.zeros((60, 60), bool)
    walk[20:40, 10:15] = verge[20:40, 50:] = True
    asphalt, paving, kept = np.moveaxis(context.surfaces(rgb, road, soil, walk, verge) > 0.5, 2, 0)
    assert asphalt[:18].all() and not asphalt[22:].any()
    assert (
        paving[24:36, 35:45].all()
        and paving[24:36, 11:14].all()
        and not paving[24:36, 54:].any()
        and not paving[:18].any()
        and not paving[42:].any()
        and not paving[:, 18:25].any()
    )
    assert kept[43:].all() and not kept[:37].any()


def test_lane_lines_run_between_the_lanes_and_stay_out_of_the_slice(monkeypatch):
    line = shapely.LineString([(0, 0), (90, 0)])
    monkeypatch.setattr(context, "roads", lambda osm: [("1", line, {"highway": "secondary", "lanes": "4"})])
    mesh, inner = context.Mesh(), shapely.box(40, -50, 200, 50)
    count = context.lane_lines(mesh, SimpleNamespace(), inner, (-10, -60, 200, 60), lambda x, z: np.zeros(len(x)))
    _, pos, tri, *_ = mesh.node("m", None)
    assert count == len(pos) / 4 and pos[:, 0].max() < 40, "no line of ours over the slice, which has its own"
    offsets = {round(float(v), 1) for v in pos.reshape(-1, 4, 3)[:, :, 2].mean(1)}
    assert offsets == {-3.5, -0.1, 0.1, 3.5}, "a line between each two lanes, a double one in the middle"
    a, b, c = (pos[tri[:, k]] for k in range(3))
    assert (np.cross(b - a, c - a)[:, 1] > 0).all(), "a line seen from below only"


def test_kinds_are_the_exported_list():
    assert context.KINDS[context.kind_of(12.0, 2.0, (0.15, 0.22, 0.2), "a")] in ("spruce", "pine", "blue_spruce")
    assert context.KINDS[context.kind_of(10.0, 4.0, (0.5, 0.4, 0.2), "a")] == "maple"


def test_small_lidar_window_skips_and_writes_nothing(tmp_path):
    hrdem, out = tmp_path / "hrdem", tmp_path / "out"
    hrdem.mkdir()
    out.mkdir()
    meta = {"crs": terrain.DTM_CRS, "window_transform": list(Affine(1, 0, 0, 0, -1, 0))[:6], "nodata": -32767.0}
    np.save(hrdem / "TRCA-GTA_2023_dtm.npy", np.zeros((10, 10), "float32"))
    (hrdem / "TRCA-GTA_2023_meta.json").write_text(json.dumps({"dtm": meta}))
    (out / "context.glb").write_bytes(b"stale")
    assert context.main("no.osm", "no.json", "no.json", str(hrdem), "no.png", str(out)) == 0
    assert "skipped" in json.loads((out / "bake_report.json").read_text())["context"]
    assert sorted(p.name for p in out.iterdir()) == ["bake_report.json"]


def test_kerbs_stop_at_the_slice_and_follow_the_road_with_a_gap_where_a_walk_crosses(monkeypatch):
    road = shapely.LineString([(-40, 0), (40, 0)])
    walk = shapely.LineString([(30, -20), (30, 20)])
    monkeypatch.setattr(context, "paved", lambda _: [road.buffer(4, cap_style="flat")])
    monkeypatch.setattr(context, "lines", lambda *_: [("c", shapely.LineString([(15, -8), (15, 8)]), {"footway": "crossing"})])
    monkeypatch.setattr(context, "walks", lambda _: ([], [], [("w", walk, {"highway": "footway"})]))
    slice_ = shapely.box(-60, -50, 0, 50)
    mesh = context.Mesh()
    kerb_m, walk_m = context.edging(mesh, None, slice_, slice_, lambda x, z: np.zeros(len(np.atleast_1d(x))))
    _, pos, tri, *_ = mesh.node("m", None)
    assert pos[:, 0].min() >= -0.01, "a kerb beyond the slice's edge would lie over the slice's own"
    assert walk_m == 2 * 16, "the walk is drawn on both sides of the road and not across it"
    assert abs(kerb_m - (2 * (40 - 4 * (context.WALK_M / 2 + 0.3)) + 8)) < 0.1, "the kerb drops where a walk or a crossing meets the road"
    top = pos[tri][(np.ptp(pos[tri][:, :, 1], 1) < 1e-9) & (pos[tri][:, 0, 1] == context.KERB_H_M)]
    side = np.abs(top[:, :, 2])
    assert (side[side.max(1) < 5] > 3.99).any() and (np.abs(top[:, :, 2]).min(1) >= 3.99).sum() > 10, "kerbs lie outside the carriageway"


def test_the_hoarding_goes_on_around_the_site_in_level_sheets():
    site, slice_ = shapely.box(-10, -10, 10, 10), shapely.box(-20, -20, 0, 20)
    mesh = context.Mesh()
    slope = lambda x, z: 0.1 * np.asarray(x)
    assert context.hoarding(mesh, [site], slice_, slope) == 40
    _, pos, tri, *_ = mesh.node("m", None)
    assert pos[:, 0].min() >= 0
    assert context.hoarding(context.Mesh(), [], slice_, slope) == 0
    tops = pos.reshape(-1, 4, 3)[:, :, 1]
    assert (np.sort(tops, 1)[:, 2] == np.sort(tops, 1)[:, 3]).all(), "a sheet's top is level"
    assert (tops.max(1) - slope(pos.reshape(-1, 4, 3)[:, :, 0], 0).max(1) >= context.SHEET_H_M - 1e-9).all()


def test_a_closed_canopy_is_filled_with_trees_and_a_lamp_is_not():
    """The belt of trees along Finch had one lidar peak every 20 m or so, and showed as lawn with a few trees."""
    canopy, height = np.zeros((40, 80), bool), np.full((40, 80), 9.0)
    canopy[10:18, 5:75] = True
    canopy[30, 30] = True
    c, r = context.stand(canopy, height, np.array([[10.0, 14.0]]))
    assert canopy[r, c].all() and (r < 20).all(), "a single pixel is a lamp or a wire"
    assert context.shapely.distance(context.shapely.points(c, r), context.shapely.Point(10, 14)).min() > context.STAND_M
    rows, cols = np.nonzero(canopy[:20])
    trunks = np.r_[np.c_[c, r], [[10, 14]]]
    assert np.hypot(cols[:, None] - trunks[:, 0], rows[:, None] - trunks[:, 1]).min(1).max() <= context.STAND_M + 2
    assert not len(context.stand(np.zeros((5, 5), bool), np.zeros((5, 5)), np.zeros((0, 2)))[0])
