import json

import numpy as np
import pytest
import shapely
from rasterio.transform import Affine

import buildings
import frame
import glb
import osmgeom
import terrain

E0, N0 = 317010.0, 4850690.0
AREA = shapely.box(E0 - 50, N0 - 50, E0 + 50, N0 + 50)
COURT = shapely.box(E0 - 12, N0 - 5, E0 - 4, N0 + 5)
FOOT = shapely.box(E0 - 20, N0 - 15, E0 + 20, N0 + 15).difference(COURT)
WEST, EAST = shapely.box(E0 - 20, N0 - 15, E0, N0 + 15), shapely.box(E0, N0 - 15, E0 + 20, N0 + 15)
PLANT = shapely.box(E0 + 8, N0 + 2, E0 + 11, N0 + 5)
ground = lambda e, n: 170 + 0.03 * (e - E0) + 0.02 * (n - N0)


@pytest.fixture(autouse=True, scope="module")
def only_osm_buildings():
    """The synthetic site covers real ground where facades.json has a building of its own."""
    with pytest.MonkeyPatch.context() as m:
        m.setattr(buildings, "unmapped", dict)
        yield


def lidar(east_roof=lambda e, n: 191.0, size=150):
    """DTM and DSM on a north-up 1 m EPSG:3979 grid: sloping ground; FOOT with a 185 m west roof, an east roof and a 9 m2 plant box."""
    gx, gy = terrain.bake_to_dtm(E0, N0)
    T = Affine(1.0, 0.0, np.floor(gx) - size / 2, 0.0, -1.0, np.floor(gy) + size / 2)
    C, R = np.meshgrid(np.arange(size), np.arange(size))
    e, n = terrain.dtm_to_bake(T.c + C + 0.5, T.f - R - 0.5)
    dtm = ground(e, n)
    inside = lambda g: shapely.contains_xy(g, e, n)
    dsm = np.select([inside(PLANT), inside(WEST & FOOT), inside(EAST & FOOT)], [194.0, 185.0, east_roof(e, n)], dtm)
    return dtm, dsm, T, (e, n)


def bake(tmp_path, east_roof=lambda e, n: 191.0, foot=FOOT):
    dtm, dsm, T, _ = lidar(east_roof)
    b = buildings.building(foot, dtm, dsm, T)
    glb.write(tmp_path / "b.glb", [("bld:1", b["pos"], b["tri"], {"base_m": round(b["base"], 3)}, buildings.MATERIAL)], "test")
    name, pos, tri, extras = glb.read(tmp_path / "b.glb")[0]
    return (name, np.array(pos), tri, extras), dtm, dsm, T


def test_tiers_split_a_two_level_roof_absorb_small_plant_and_tile_the_footprint():
    _, dsm, T, _ = lidar()
    ts = buildings.tiers(FOOT, dsm, T)
    assert sorted(round(t, 3) for _, t in ts) == [185.0, 191.0], "a 9 m2 plant box joins its tier instead of becoming one"
    assert shapely.union_all([p for p, _ in ts]).symmetric_difference(FOOT).area < 1e-6
    assert sum(p.area for p, _ in ts) == pytest.approx(FOOT.area, abs=1e-6), "tiers must not overlap"


def test_prism_walls_face_out_and_roofs_face_up_around_a_hole():
    pos, tri = buildings.prism(FOOT, 160.0, 185.0)
    v = pos[tri].astype("float64")
    normal = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])
    normal /= np.linalg.norm(normal, axis=1)[:, None]
    walls = np.abs(normal[:, 1]) < 1e-6
    assert (normal[~walls, 1] > 0.999).all(), "roofs must face +Y"
    edges = sum(len(r.coords) - 1 for r in [FOOT.exterior, *FOOT.interiors])
    assert walls.sum() == 2 * edges, "every ring edge, the courtyard's included, needs a wall"
    centre = v[walls].mean(1)
    e, n, _ = frame.from_world(centre[:, 0], 0.0, centre[:, 2])
    probe = np.c_[e, n] + 0.01 * np.c_[normal[walls, 0], -normal[walls, 2]]
    assert not shapely.contains_xy(FOOT, probe[:, 0], probe[:, 1]).any(), "every wall, the courtyard's included, must face away from the solid"


def test_base_is_dtm_p10_and_walls_reach_below_the_lowest_ground():
    dtm, dsm, T, (e, n) = lidar()
    b = buildings.building(FOOT, dtm, dsm, T)
    assert b["base"] == pytest.approx(np.percentile(dtm[shapely.contains_xy(FOOT.buffer(-1.0), e, n)], 10))
    assert b["bottom"] <= dtm[shapely.contains_xy(FOOT.buffer(0.45), e, n)].min() - buildings.SKIRT_M, "walls must reach below the ground at the wall line"


def test_checks_pass_on_the_baked_building(tmp_path):
    node, dtm, dsm, T = bake(tmp_path)
    baked = buildings.roofs(node[1], node[2])
    outline = shapely.union_all(list(baked.values()))
    assert sorted(round(h, 3) for h in baked) == [185.0, 191.0]
    assert buildings.g1(outline, dtm, dsm, T, AREA, None)["best_shift_m"] == 0.0
    assert buildings.g2({"bld:1": baked}, dsm, T)["max_abs_error_m"] == pytest.approx(0, abs=1e-3)
    assert buildings.g3([node], {"bld:1": outline}, dtm, T)["pass"]
    g8 = buildings.g8({"bld:1": FOOT}, {"bld:1": outline})
    assert g8["pass"] and g8["holes_in"] == g8["holes_out"] == 1


def test_g1_fails_on_footprints_shifted_3_m():
    dtm, dsm, T, _ = lidar()
    g = buildings.g1(shapely.affinity.translate(FOOT, 3.0, 0.0), dtm, dsm, T, AREA, None)
    assert not g["pass"] and g["best_shift_m"] > 2.5 and g["best_shift_east_m"] < -2.5


def test_g1_fails_when_footprints_miss_the_roofs_entirely():
    dtm, dsm, T, _ = lidar()
    g = buildings.g1(shapely.affinity.translate(FOOT, 45.0, 0.0), dtm, dsm, T, AREA, None)
    assert not g["pass"] and g["best_iou"] < buildings.G1["min_iou"], "every shift ties at IoU 0; a 0 m shift there means nothing"


def test_g2_fails_when_a_roof_is_1_2_m_off_and_reports_sloped_tiers_without_holding_them(tmp_path):
    (_, pos, tri, _), _, dsm, T = bake(tmp_path)
    pos[np.isclose(pos[:, 1], 191.0 - frame.ORIGIN_H), 1] += 1.2
    g = buildings.g2({"bld:1": buildings.roofs(pos, tri)}, dsm, T)
    assert not g["pass"] and g["max_abs_error_m"] == pytest.approx(1.2, abs=1e-3)
    (_, pos, tri, _), _, dsm, T = bake(tmp_path, lambda e, n: 187.0 + 0.4 * (e - E0))
    g = buildings.g2({"bld:1": buildings.roofs(pos, tri)}, dsm, T)
    assert g["pass"] and g["tiers"] == 2 and g["flat_tiers"] == 1, "a sloped roof is reported, not held to the flat-roof tolerance"


def test_g3_fails_on_a_base_0_6_m_off_and_on_walls_above_the_base(tmp_path):
    node, dtm, _, T = bake(tmp_path)
    outline = {"bld:1": shapely.union_all(list(buildings.roofs(node[1], node[2]).values()))}
    name, pos, tri, extras = node
    assert not buildings.g3([(name, pos, tri, {"base_m": extras["base_m"] + 0.6})], outline, dtm, T)["pass"]
    lifted = pos.copy()
    lifted[:, 1] = np.maximum(lifted[:, 1], extras["base_m"] + 0.1 - frame.ORIGIN_H)
    assert not buildings.g3([(name, lifted, tri, extras)], outline, dtm, T)["pass"], "walls must reach the base"


def test_g8_fails_when_the_courtyard_is_lost_or_a_tier_is_dropped(tmp_path):
    (_, pos, tri, _), _, _, _ = bake(tmp_path, foot=shapely.Polygon(FOOT.exterior))
    g = buildings.g8({"bld:1": FOOT}, {"bld:1": shapely.union_all(list(buildings.roofs(pos, tri).values()))})
    assert not g["pass"] and g["holes_out"] == 0
    (_, pos, tri, _), _, _, _ = bake(tmp_path)
    g = buildings.g8({"bld:1": FOOT}, {"bld:1": buildings.roofs(pos, tri)[185.0]})
    assert not g["pass"] and g["rows"][0]["area_error_m2"] > 100


def osm_xml(*ways):
    """OSM XML for (id, EPSG:2952 polygon or line, tags) ways."""
    nodes, out, k = [], [], 1
    for wid, g, tags in ways:
        refs = []
        closed = g.geom_type == "Polygon"
        for e, n in list(g.exterior.coords)[:-1] if closed else g.coords:
            lon, lat = frame.bake_to_lonlat(e, n)
            nodes.append(f'<node id="{k}" lon="{lon!r}" lat="{lat!r}"/>')
            refs.append(k)
            k += 1
        nd = "".join(f'<nd ref="{r}"/>' for r in ([*refs, refs[0]] if closed else refs))
        tg = "".join(f'<tag k="{a}" v="{b}"/>' for a, b in tags.items())
        out.append(f'<way id="{wid}">{nd}{tg}</way>')
    return f"<osm>{''.join(nodes)}{''.join(out)}</osm>"


def write_inputs(tmp_path, *ways):
    dtm, dsm, T, _ = lidar()
    hr = tmp_path / "hrdem"
    hr.mkdir()
    np.save(hr / "TRCA-GTA_2023_dtm.npy", dtm.astype("float32"))
    np.save(hr / "TRCA-GTA_2023_dsm.npy", dsm.astype("float32"))
    grid = {"crs": "EPSG:3979", "window_transform": list(T)[:6], "nodata": -32767.0}
    (hr / "TRCA-GTA_2023_meta.json").write_text(json.dumps({"dtm": grid, "dsm": grid}))
    (tmp_path / "crossval.json").write_text(json.dumps({"slice": {"geometry_2952": {"envelope": list(AREA.exterior.coords)}}}))
    (tmp_path / "campus.osm").write_text(osm_xml(*ways))
    return tmp_path / "campus.osm", tmp_path / "crossval.json", hr


def test_main_writes_buildings_glb_and_the_checks(tmp_path):
    half_out = shapely.box(E0 + 40, N0 - 40, E0 + 60, N0 - 30)
    osm, cv, hr = write_inputs(tmp_path, ("7", shapely.Polygon(FOOT.exterior), {"building": "college", "ref": "K"}), ("8", half_out, {"building": "yes"}))
    out = tmp_path / "k_cite"
    out.mkdir()
    (out / "bake_report.json").write_text('{"terrain": {"kept": true}}')
    assert buildings.main(osm, cv, "agent.json", hr, out) == 0
    report = json.loads((out / "bake_report.json").read_text())
    assert report["terrain"] == {"kept": True}
    assert all(report["buildings"]["checks"][k]["pass"] for k in ("G1", "G2", "G3", "G8"))
    nodes = {name: extras for name, _, _, extras in glb.read(out / "buildings.glb")}
    assert set(nodes) == {"bld:7", "bld:8"}
    assert nodes["bld:7"]["label"] == "K" and nodes["bld:7"]["estimated"] is False and nodes["bld:7"]["height_m"] > 15
    assert nodes["bld:8"]["inside_slice_frac"] == pytest.approx(0.5, abs=1e-3), "footprints are clipped to the slice"


def test_footprints_refuse_a_walk_under_roof(tmp_path):
    osm, _, _ = write_inputs(tmp_path, ("7", shapely.Polygon(FOOT.exterior), {"building": "roof"}))
    touching = shapely.box(E0 + 50, N0, E0 + 60, N0 + 10)
    (tmp_path / "t").mkdir()
    touch, _, _ = write_inputs(tmp_path / "t", ("8", touching, {"building": "yes"}))
    assert buildings.footprints(osmgeom.load(touch), AREA) == [], "a footprint that only touches the slice has nothing to bake"
    with pytest.raises(ValueError, match="walk-under roofs"):
        buildings.footprints(osmgeom.load(osm), AREA)


def test_a_building_osm_lacks_is_a_footprint_like_the_others(tmp_path, monkeypatch):
    osm, _, _ = write_inputs(tmp_path, ("7", shapely.Polygon(FOOT.exterior), {"building": "yes"}))
    ring = np.stack(frame.to_world(np.array([E0 + 25, E0 + 35, E0 + 35, E0 + 25]), np.array([N0, N0, N0 + 8, N0 + 8]), np.zeros(4)), 1)[:, [0, 2]]
    monkeypatch.setattr(buildings, "unmapped", lambda: {"hut": {"name": "Hut", "ring": ring.tolist()}})
    found = {i: (poly, tags) for i, poly, tags, _ in buildings.footprints(osmgeom.load(osm), AREA)}
    assert set(found) == {"7", "hut"} and found["hut"][1]["name"] == "Hut"
    assert found["hut"][0].symmetric_difference(shapely.box(E0 + 25, N0, E0 + 35, N0 + 8)).area < 1e-6
