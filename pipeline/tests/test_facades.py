import hashlib
import json
import struct
import zlib

import numpy as np
import pytest
import shapely
from test_buildings import E0, FOOT, N0, ground, lidar

import buildings
import collision
import facades
import frame
import glb
import terrain

AGENT = json.load(open("agent.json"))
CONFIG = json.load(open("facades.json"))
STATIONS = [0.0, 10.0, 20.0, 30.0, 40.0]


def spec(depth=5.0, thickness=2.0):
    """A covered walkway along the south wall of FOOT (a 40 m wall, west to east)."""
    ring = [tuple(c) for c in np.asarray(FOOT.exterior.coords)[:-1]]
    return {
        "wall": {
            "vertices": [ring.index((E0 - 20, N0 - 15)), ring.index((E0 + 20, N0 - 15))],
            "length_m": 40.0,
            "length_tolerance_m": 0.05,
            "straight_m": 0.35,
        },
        "massing": {
            "recess": {"depth_m": depth},
            "canopy": {"thickness_m": thickness},
            "columns": {"stations_m": STATIONS, "along_m": 1.0, "across_m": 0.8, "inset_m": 0.6},
        },
        "parts": [
            {"kind": "canopy_edge", "material": "fascia", "out_m": 0.15, "lip_m": 0.3},
            {"kind": "soffit", "material": "soffit"},
            {"kind": "glazing", "material": "glass", "s": [6.0, 40.0], "z": ["ground", "soffit"]},
            {"kind": "box", "material": "terracotta", "s": [5.0, 20.0], "d": [3.0, 5.0], "z": [3.5, 9.0]},
            {"kind": "louvre", "material": "louvre", "s": [6.0, 38.0], "d": 4.0, "z": [10.0, 12.0], "pitch_m": 0.5, "blade_m": [0.3, 0.03]},
        ],
    }


@pytest.fixture(scope="module")
def walkway():
    dtm, dsm, T, _ = lidar()
    s = spec()
    return s, buildings.building(FOOT, dtm, dsm, T, spec=s), buildings.recess(FOOT, s)


def test_recess_is_a_strip_along_the_wall_with_a_column_at_each_station(walkway):
    _, _, rec = walkway
    assert rec["cut"].area == pytest.approx(40 * 5, abs=1e-6), "the strip is the wall length by the depth, inside the footprint"
    assert rec["cut"].bounds[1] == pytest.approx(N0 - 15, abs=1e-6) and rec["cut"].bounds[3] == pytest.approx(N0 - 10, abs=1e-6)
    centres = sorted(c.centroid.x - E0 + 20 for c in rec["columns"])
    assert len(centres) == len(STATIONS)
    assert all(abs(c - t) <= 0.5 for c, t in zip(centres, STATIONS, strict=True)), "centres within 0.5 m of the stations; the ends are clipped by the footprint"


def test_wall_frame_refuses_a_footprint_that_is_not_the_configured_wall():
    s = spec()
    s["wall"]["length_m"] = 41.0
    with pytest.raises(ValueError, match="footprint changed"):
        buildings.wall_frame(FOOT, s["wall"])


def test_building_cuts_the_recess_under_a_slab_and_leaves_the_columns_solid(walkway):
    _, b, rec = walkway
    w = b["walkway"]
    assert w["ceiling_m"] == pytest.approx(185.0 - 2.0), "ceiling = the lowest roof tier over the strip minus the canopy thickness"
    assert w["columns"] == len(STATIONS) and w["estimated"] is True
    v = b["pos"][b["tri"]].astype("float64")
    ys = frame.from_world(0.0, v[:, :, 1], 0.0)[2]
    down = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])[:, 1] < 0
    soffit = v[down & np.all(np.isclose(ys, w["ceiling_m"]), 1)]
    assert len(soffit), "the slab has a downward face at the ceiling"
    e, n, _ = frame.from_world(soffit[:, :, 0].mean(1), 0.0, soffit[:, :, 2].mean(1))
    assert shapely.contains_xy(rec["cut"].buffer(1e-6), e, n).all(), "and it lies over the strip only"


def test_player_walks_between_the_columns_and_not_through_them_or_the_glass(walkway):
    s, b, _ = walkway
    recs = [("bld:1", buildings.recess(FOOT, s))]
    check = collision.check_recess(b["pos"], b["tri"], recs, ground, AGENT)
    assert check["pass"], check
    plain = buildings.building(FOOT, *lidar()[:3])
    assert not collision.check_recess(plain["pos"], plain["tri"], recs, ground, AGENT)["pass"], "a solid south wall fails the recess check"


def dress(walkway):
    s, b, rec = walkway
    wall = facades.Wall(FOOT, s, rec, b["walkway"], ground)
    return wall, facades.dress(wall, s, CONFIG["materials"], CONFIG["textures"])


def test_facade_grammar_merges_parts_into_one_mesh_per_material(walkway):
    _, meshes = dress(walkway)
    assert sorted(meshes) == ["fascia", "glass", "louvre", "soffit", "terracotta", "white"]
    pos, tri, attrs = meshes["louvre"].arrays()
    assert len(tri) == len(np.arange(10.0, 12.0 + 1e-9, 0.5)) * 4 * 2, "each blade is a box without end faces: 4 quads"
    assert all(len(a) == len(pos) for a in attrs.values())


def test_facade_normals_are_unit_and_uv_is_metres_over_tile(walkway):
    _, meshes = dress(walkway)
    pos, tri, attrs = meshes["glass"].arrays()
    assert np.allclose(np.linalg.norm(attrs["normal"], axis=1), 1, atol=1e-6)
    tile = CONFIG["textures"]["glass"]["tile_m"]
    uv = attrs["uv"].astype("float64")
    assert np.allclose(uv[:, 1] * tile[1], pos[:, 1].astype("float64"), atol=1e-3), "v is world height in metres divided by the tile height"
    n = attrs["normal"][0]
    assert n[2] > 0.99, "glazing faces south (+z), towards the walkway"
    v = pos[tri].astype("float64")
    assert (np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]) @ n > 0).all(), "winding agrees with the normal"


def test_facades_stay_off_the_massing_so_nothing_is_coplanar(walkway):
    wall, meshes = dress(walkway)
    pos = meshes["glass"].arrays()[0].astype("float64")
    e, n, _ = frame.from_world(pos[:, 0], pos[:, 1], pos[:, 2])
    d = -((np.c_[e, n] - wall.a) @ wall.n)
    assert np.allclose(d, wall.depth - facades.OFFSET_M, atol=1e-4), "the glazing floats OFFSET_M in front of the glass line"
    assert pos[:, 1].max() < frame.to_world(0.0, 0.0, wall.ceiling)[1], "and stays under the slab"


def test_checks_read_back_the_baked_file_and_fail_when_a_column_moves(walkway, tmp_path):
    s, b, rec = walkway
    wall = facades.Wall(FOOT, s, rec, b["walkway"], ground)
    meshes = facades.build({"bld:1": wall}, CONFIG["materials"], CONFIG["textures"], {})
    pngs = {n: facades.png(facades.texture(n, t)) for n, t in CONFIG["textures"].items()}
    path = tmp_path / "f.glb"
    glb.write(path, meshes, "test", textures=pngs)
    checks = facades.check(path, {"bld:1": wall})
    assert all(c["pass"] for c in checks.values()), checks
    moved = json.loads(json.dumps(s))
    moved["massing"]["columns"]["stations_m"] = [x + 1.0 for x in STATIONS]
    wall2 = facades.Wall(FOOT, moved, rec, b["walkway"], ground)
    assert not facades.check(path, {"bld:1": wall2})["stations"]["pass"], "stations a metre off the baked columns must fail"


def test_glb_without_attributes_is_byte_identical_to_the_old_writer(tmp_path):
    pos = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1]], "<f4")
    tri = np.array([[0, 1, 2], [1, 3, 2]], "<u4")
    glb.write(
        tmp_path / "o.glb",
        [("a", pos, tri, {"k": 1}, ("m", [0.5, 0.5, 0.5, 1.0])), ("b", pos + 1, tri, {}, ("n", [1, 0, 0, 1])), ("c", pos, tri, {}, None)],
        "test",
    )
    assert hashlib.sha256((tmp_path / "o.glb").read_bytes()).hexdigest() == "f752e23da2ee050f2702d89db6dcbb5c7c84e23eb4ccaf590c72a3a2c0c5d03d"


def test_glb_writes_normals_uvs_pbr_factors_and_an_embedded_png(tmp_path):
    pos = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], "<f4")
    tri = np.array([[0, 1, 2]], "<u4")
    attrs = {"normal": np.tile([0, 0, 1], (3, 1)), "uv": pos[:, :2]}
    png = facades.png(facades.texture("metal", CONFIG["textures"]["metal"]))
    look = {"metallic": 0.6, "roughness": 0.4, "texture": "metal"}
    glb.write(tmp_path / "t.glb", [("t", pos, tri, {}, ("m", [1, 1, 1, 1], look), attrs)], "test", textures={"metal": png})
    raw = (tmp_path / "t.glb").read_bytes()
    jlen = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20 : 20 + jlen])
    assert set(doc["meshes"][0]["primitives"][0]["attributes"]) == {"POSITION", "NORMAL", "TEXCOORD_0"}
    pbr = doc["materials"][0]["pbrMetallicRoughness"]
    assert pbr["metallicFactor"] == 0.6 and pbr["roughnessFactor"] == 0.4 and pbr["baseColorTexture"] == {"index": 0}
    view = doc["bufferViews"][doc["images"][0]["bufferView"]]
    binary = raw[20 + jlen + 8 :]
    assert binary[view["byteOffset"] : view["byteOffset"] + view["byteLength"]] == png
    assert glb.read(tmp_path / "t.glb")[0][1].tolist() == pos.tolist(), "glb.read still reads the positions of a textured file"


@pytest.mark.parametrize("name", CONFIG["textures"])
def test_textures_are_deterministic_tileable_and_decode_to_their_pixels(name):
    spec = CONFIG["textures"][name]
    img = facades.texture(name, spec)
    assert img.shape == (spec["size"], spec["size"], 3) and np.array_equal(img, facades.texture(name, spec))
    data = facades.png(img)
    assert data == facades.png(facades.texture(name, spec)), "the same pixels always encode to the same bytes"
    body = data[data.index(b"IDAT") + 4 : data.index(b"IEND") - 8]
    rows = np.frombuffer(zlib.decompress(body), "uint8").reshape(spec["size"], 1 + 3 * spec["size"])
    assert (rows[:, 0] == 2).all()
    assert np.array_equal(np.cumsum(rows[:, 1:], axis=0, dtype="uint8").reshape(img.shape), img), "Up-filtered rows decode to the image"
    assert np.abs(img[5].astype(int) - img[-1].astype(int)).max() <= 40, "the last row continues into the first, past a mullion (tileable vertically)"


def test_a_changed_facades_json_changes_the_recorded_bake_inputs(tmp_path, monkeypatch):
    other = tmp_path / "facades.json"
    other.write_text(json.dumps({**CONFIG, "schema": 2}))
    old = {"osm": "a", "crossval": "b", "hrdem_window": "c", "agent": "d", "facades": terrain.fetch.sha256([terrain.FACADES])}
    monkeypatch.setattr(terrain, "FACADES", str(other))
    now = {**old, "facades": terrain.fetch.sha256([terrain.FACADES])}
    assert old["facades"] != now["facades"]
    assert not terrain.same_inputs({"inputs": old}, now), "a bake made from the old facades.json is stale"
