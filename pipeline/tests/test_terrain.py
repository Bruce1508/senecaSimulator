import json

import numpy as np
import pytest
import shapely
from rasterio.transform import Affine

import frame
import glb
import terrain

E0, N0 = 317010.0, 4850690.0
SLICE = shapely.box(E0 - 20, N0 - 20, E0 + 20, N0 + 20)
slope = lambda e, n: 170 + 0.05 * (e - E0) - 0.02 * (n - N0)
wall = lambda e, n: 170 + 5.0 * (n > N0 + 0.3)


def dtm(surface, size=90):
    """A north-up 1 m EPSG:3979 raster around (E0, N0) whose pixel-centre values are surface(e, n) in EPSG:2952."""
    gx, gy = terrain.bake_to_dtm(E0, N0)
    T = Affine(1.0, 0.0, np.floor(gx) - size / 2, 0.0, -1.0, np.floor(gy) + size / 2)
    C, R = np.meshgrid(np.arange(size), np.arange(size))
    return surface(*terrain.dtm_to_bake(T.c + C + 0.5, T.f - R - 0.5)), T


def baked(tmp_path, surface):
    z, T = dtm(surface)
    pos, tri = terrain.lattice_mesh(z, T, -32767.0, SLICE)
    glb.write(tmp_path / "terrain.glb", [("terrain", pos, tri, {"estimated": False}, terrain.GROUND)], "test")
    _, pos, tri, _ = glb.read(tmp_path / "terrain.glb")[0]
    return np.array(pos), tri, z, T


def test_a_5m_wall_is_reproduced_exactly_and_passes_g4(tmp_path):
    pos, tri, z, T = baked(tmp_path, wall)
    g = terrain.g4(pos, tri, z, T, -32767.0, SLICE, None)
    assert g["pass"] and g["uncovered"] == 0 and g["samples"] > 1500
    assert g["max_m"] < 1e-3, "a resampled grid smears walls; vertices must sit on DTM pixel centres"


def test_vertices_are_dtm_samples_in_the_world_frame_and_faces_point_up(tmp_path):
    pos, tri, _, _ = baked(tmp_path, slope)
    e, n, h = frame.from_world(*pos.T.astype("float64"))
    assert np.abs(h - slope(e, n)).max() < 1e-3, "positions must go DTM -> EPSG:2952 -> frame.to_world"
    assert shapely.contains_xy(SLICE.buffer(3.5), e, n).all() and shapely.contains_xy(shapely.MultiPoint(np.c_[e, n]).convex_hull, *SLICE.exterior.xy).all()
    v = pos[tri].astype("float64")
    normal_y = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])[:, 1]
    assert (normal_y > 0).all(), "triangles must be counter-clockwise seen from +Y"


def test_g4_fails_on_a_vertical_datum_offset(tmp_path):
    pos, tri, z, T = baked(tmp_path, slope)
    pos[:, 1] -= 0.383
    g = terrain.g4(pos, tri, z, T, -32767.0, SLICE, None)
    assert not g["pass"] and g["rmse_m"] == pytest.approx(0.383, abs=1e-3), "a CGVD28 height must fail G4 RMSE"


def test_g4_max_fails_on_a_local_spike_unless_inside_a_footprint(tmp_path):
    pos, tri, z, T = baked(tmp_path, slope)
    e, n, _ = frame.from_world(*pos.T.astype("float64"))
    bump = np.hypot(e - (E0 + 5), n - (N0 + 5)) < 2.5
    pos[bump, 1] += 2.0
    g = terrain.g4(pos, tri, z, T, -32767.0, SLICE, None)
    assert not g["pass"] and g["max_m"] > 1.9 and g["rmse_m"] < 0.3, "max must catch what RMSE averages away"
    g = terrain.g4(pos, tri, z, T, -32767.0, SLICE, shapely.Point(E0 + 5, N0 + 5).buffer(4.0))
    assert g["pass"] and g["excluded_in_footprints"] > 0


def test_g4_fails_when_the_mesh_does_not_cover_the_slice(tmp_path):
    pos, tri, z, T = baked(tmp_path, slope)
    g = terrain.g4(pos, tri[pos[tri][:, :, 0].mean(1) < 15], z, T, -32767.0, SLICE, None)
    assert not g["pass"] and g["uncovered"] > 0


def test_lattice_mesh_refuses_nodata_and_areas_beyond_the_window():
    z, T = dtm(slope)
    with pytest.raises(ValueError, match="outside the DTM window"):
        terrain.lattice_mesh(z, T, -32767.0, SLICE.buffer(60))
    z[45, 45] = -32767.0
    with pytest.raises(ValueError, match="nodata"):
        terrain.lattice_mesh(z, T, -32767.0, SLICE)


def test_glb_layout(tmp_path):
    pos = np.array([[0, 0, 0], [1, 0.5, 0], [0, 0.25, -1]], "<f4")
    tri = np.array([[0, 2, 1]], "<u4")
    glb.write(tmp_path / "t.glb", [("terrain", pos, tri, {"estimated": False}, terrain.GROUND), ("bare", pos, tri, {}, None)], "test")
    data = (tmp_path / "t.glb").read_bytes()
    jlen = int.from_bytes(data[12:16], "little")
    doc = json.loads(data[20 : 20 + jlen])
    assert len(data) % 4 == 0 and jlen % 4 == 0 and data[16:20] == b"JSON" and data[20 + jlen + 4 : 20 + jlen + 8] == b"BIN\0"
    acc = doc["accessors"][doc["meshes"][0]["primitives"][0]["attributes"]["POSITION"]]
    assert acc["min"] == pos.min(0).tolist() and acc["max"] == pos.max(0).tolist()
    assert doc["nodes"][0]["name"] == "terrain"
    assert "material" not in doc["meshes"][1]["primitives"][0] and len(doc["materials"]) == 1
    (name, got_pos, got_tri, extras), bare = glb.read(tmp_path / "t.glb")
    assert name == "terrain" and extras == {"estimated": False} and (got_pos == pos).all() and (got_tri == tri).all() and (bare[2] == tri).all()


def test_main_writes_the_g4_check_into_bake_report(tmp_path):
    z, T = dtm(wall)
    hr = tmp_path / "hrdem"
    hr.mkdir()
    np.save(hr / "TRCA-GTA_2023_dtm.npy", z.astype("float32"))
    np.save(hr / "TRCA-GTA_2023_dsm.npy", z.astype("float32"))
    (hr / "TRCA-GTA_2023_meta.json").write_text(json.dumps({"dtm": {"crs": "EPSG:3979", "window_transform": list(T)[:6], "nodata": -32767.0}}))
    (tmp_path / "crossval.json").write_text(json.dumps({"slice": {"geometry_2952": {"envelope": list(SLICE.exterior.coords)}}}))
    ll = [frame.bake_to_lonlat(E0 + dx, N0 + dy) for dx, dy in ((-5, -5), (5, -5), (5, 5), (-5, 5))]
    nodes = "".join(f'<node id="{i}" lon="{lon}" lat="{lat}"/>' for i, (lon, lat) in enumerate(ll, 1))
    (tmp_path / "campus.osm").write_text(
        f'<osm>{nodes}<way id="9"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="4"/><nd ref="1"/><tag k="building" v="yes"/></way></osm>'
    )
    out = tmp_path / "k_cite"
    out.mkdir()
    (out / "bake_report.json").write_text('{"other_stage": {"kept": true}}')
    assert terrain.main(tmp_path / "campus.osm", tmp_path / "crossval.json", hr, out) == 0
    report = json.loads((out / "bake_report.json").read_text())
    assert report["other_stage"] == {"kept": True}
    t = report["terrain"]
    assert t["checks"]["G4"]["pass"] and t["checks"]["G4"]["excluded_in_footprints"] >= 90
    assert t["frame"]["vertical"] == "CGVD2013" and t["frame"]["crs"] == "EPSG:2952" and t["glb"]["bytes"] == (out / "terrain.glb").stat().st_size
