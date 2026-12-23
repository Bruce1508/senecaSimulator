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
import exterior
import facades
import frame
import glb
import osmgeom
import terrain

AGENT = json.load(open("agent.json"))
CONFIG = json.load(open("facades.json"))
SLICE = "tests/fixtures/navslice"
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


def test_recess_deepens_into_the_entrance_pocket_and_the_player_can_enter_it(walkway):
    s = spec()
    s["massing"]["pocket"] = {"length_m": 7.0, "depth_m": 12.0}
    rec = buildings.recess(FOOT, s)
    pocket = rec["cut"].difference(walkway[2]["cut"])
    assert pocket.symmetric_difference(shapely.box(E0 - 20, N0 - 10, E0 - 13, N0 - 3).intersection(FOOT)).area < 1e-6, "7 m deeper over the first 7 m"
    b = buildings.building(FOOT, *lidar()[:3], spec=s)
    check = collision.check_recess(b["pos"], b["tri"], [("bld:1", rec)], ground, AGENT)
    assert check["pass"], check
    shallow = walkway[1]
    assert not collision.check_recess(shallow["pos"], shallow["tri"], [("bld:1", rec)], ground, AGENT)["pass"], "a solid pocket fails the recess check"


GLASS = {"kind": "windows", "s": {"from": 2.0, "to": 34.0, "pitch": 4.0}, "w": 3.0, "z": [[3.0, 5.0]], "glass": "#446655", "v": 2}
WALLS = ((0, 1), (1, 2), (2, 3), (3, 0))


def flat(level):
    return lambda x, z: np.full(np.shape(np.atleast_1d(x)), float(level))


def block(top=20.0, **wall):
    """A 40 x 30 m block at the world origin with the same row of windows on its four walls, and its ring."""
    w = {"confidence": "observed", "basis": "test", "parts": [GLASS], **wall}
    walls = [{"from": a, "to": c, **w, "parts": [{**p, "s": {**p["s"], "to": 24.0}} if a % 2 else p for p in w["parts"]]} for a, c in WALLS]
    volume = {"id": "main", "plan": ["r0", "r1", "r2", "r3"], "top": top, "skin": {"m": "brick"}, "confidence": "observed", "basis": "test", "walls": walls}
    return {"label": "test", "volumes": [volume]}, np.array([[0.0, 30.0], [40.0, 30.0], [40.0, 0.0], [0.0, 0.0]])


def meshes(entry, level=0.0):
    return facades.build({"1": entry}, flat(level)).meshes


def test_windows_leave_an_opening_in_the_wall_and_glass_behind_it():
    pos, tri, attrs = meshes(block())["brick"].arrays()
    v = pos[tri].astype("float64")
    south = np.isclose(v[:, :, 2], 30.0).all(1) & (attrs["normal"][tri][:, 0, 2] > 0.99)
    area = np.linalg.norm(np.cross(v[south, 1] - v[south, 0], v[south, 2] - v[south, 0]), axis=1).sum() / 2
    assert area == pytest.approx(40 * 21 - 9 * 3 * 2, abs=0.5), "the wall runs from 1 m below ground to the roof, less nine 3 x 2 m openings, plus the laps"
    glass = meshes(block())["glass"].arrays()[0]
    assert glass[:, 2].max() < 30.0, "every pane sits behind the wall face, so nothing is coplanar"


@pytest.mark.parametrize("material", ["brick", "glass"])
def test_faces_are_wound_with_their_unit_normals(material):
    pos, tri, attrs = meshes(block())[material].arrays()
    assert np.allclose(np.linalg.norm(attrs["normal"], axis=1), 1, atol=1e-6)
    v = pos[tri].astype("float64")
    assert (np.einsum("ij,ij->i", np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]), attrs["normal"][tri][:, 0]) > 0).all()


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"confidence": "certain"}, "how it is known"),
        ({"basis": ""}, "how it is known"),
        ({"parts": [{**GLASS, "s": [39.0]}]}, "wall 0-1"),
    ],
)
def test_an_exterior_says_how_each_wall_is_known_and_keeps_parts_on_it(change, message):
    entry, ring = block()
    entry["volumes"][0]["walls"] = [{"from": 0, "to": 1, "confidence": "observed", "basis": "test", **change}]
    with pytest.raises(ValueError, match=message):
        meshes((entry, ring))


def baked(tmp_path, entry):
    b = facades.build({"1": entry}, flat(0.0))
    names = {CONFIG["materials"][m]["texture"] for m in b.meshes if "texture" in CONFIG["materials"][m]}
    pngs = {n: glb.png(exterior.texture(n, CONFIG["textures"][n])) for n in names}
    path = tmp_path / "f.glb"
    glb.write(path, facades.nodes_of(b, CONFIG["materials"], CONFIG["textures"], {}), "test", textures=pngs, quantize=True, grid_m=facades.GRID_M)
    return path


def checks_of(tmp_path, entry, *, footprints=("1",), solid=None, roof=20.0):
    ring = shapely.Polygon(entry[1])
    return facades.check(baked(tmp_path, entry), {"1": entry}, dict.fromkeys(footprints), solid or ring, shapely.box(-50, -50, 90, 80), flat(0.0), flat(roof))


def failing(checks):
    return sorted(k for k, c in checks.items() if not c["pass"])


def test_checks_pass_on_a_building_drawn_as_measured(tmp_path):
    assert failing(checks_of(tmp_path, block())) == []


def test_checks_name_what_is_missing_moved_too_high_or_blank(tmp_path):
    assert failing(checks_of(tmp_path, block(), footprints=("1", "2"))) == ["complete"], "a footprint without an exterior would be a hole or a grey box"
    assert failing(checks_of(tmp_path, block(), solid=shapely.box(1, 0, 41, 30))) == ["walls"], "drawn walls a metre off the collision walls"
    assert failing(checks_of(tmp_path, block(), roof=18.5)) == ["roofs"], "a roof 1.5 m off the lidar"
    entry, ring = block()
    entry["items"] = [{"kind": "volume", "id": "sign", "centre": [48.0, 15.0], "size": [1.0, 1.0], "yaw": 0, "top": 5.0, "bottom": 4.0, "skin": {"m": "paint"}}]
    assert "eaves" in failing(checks_of(tmp_path, (entry, ring))), "something that hangs 8 m outside the footprint"


def test_a_blank_wall_fails_unless_its_spec_says_it_is_plain(tmp_path):
    blank = checks_of(tmp_path, block(parts=[]))["surfaces"]
    assert not blank["pass"] and [r["blank_m2"] for r in blank["rows"]] == [800.0, 600.0, 800.0, 600.0]
    assert checks_of(tmp_path, block(parts=[], plain="ribbed metal without openings in the photo"))["surfaces"]["pass"]
    entry, ring = block()
    entry["volumes"][0]["walls"].pop()
    assert [r["wall"] for r in checks_of(tmp_path, (entry, ring))["surfaces"]["rows"]] == ["3-0"], "a side nobody described counts too"


def test_a_wall_that_is_not_in_the_written_file_fails_whatever_its_spec_says(tmp_path):
    """Every check passed with all walls marked open, because none looked at the triangles: a player would stand before an invisible wall."""
    entry, ring = block()
    entry["volumes"][0]["walls"] = [{"from": 0, "to": 0, "open": True, "confidence": "observed", "basis": "test"}]
    checks = checks_of(tmp_path, (entry, ring))
    assert failing(checks) == ["surfaces", "walls"]
    assert {r["what"] for r in checks["walls"]["rows"]} == {"solid, not drawn"} and all("undrawn_m2" in r for r in checks["surfaces"]["rows"])


def test_a_post_that_is_solid_but_not_drawn_or_drawn_but_not_solid_fails(tmp_path):
    entry, ring = block()
    post = shapely.box(-5.2, 9.8, -4.8, 10.2)
    assert failing(checks_of(tmp_path, block(), solid=shapely.union(shapely.Polygon(ring), post))) == ["walls"], "an invisible post"
    entry["items"] = [{"kind": "cylinder", "centre": [-3.0, 10.0], "r": 0.2, "z": [-1.0, 3.0], "skin": {"m": "paint"}}]
    assert failing(checks_of(tmp_path, (entry, ring))) == ["walls"], "a post one walks through"


def test_a_wall_drawn_across_an_opening_fails_though_both_its_ends_stand_on_solids():
    """Only the ends of what a walker's height cuts were looked at, and a wall across a passage has both of them on solids."""
    a, b, c, d = [0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 20.0, 0.0], [0.0, 20.0, 0.0]
    wall = np.array([[a, b, c], [a, c, d]])
    whole = shapely.box(0, -5, 10, 0)
    area = shapely.box(-20, -20, 20, 20)
    stray = lambda solids: [r for r in facades.check_walls(wall, solids, area, flat(0.0))["rows"] if r["what"] == "drawn, not solid"]
    assert not stray(whole)
    assert stray(whole.difference(shapely.box(3, -6, 7, 1))), "a wall one walks through, in the mouth of a passage"


def test_the_repository_describes_every_building_of_the_slice_once():
    osm = osmgeom.load(f"{SLICE}/campus_slice.osm")
    area = shapely.Polygon(json.load(open(f"{SLICE}/crossval.json"))["slice"]["geometry_2952"]["envelope"])
    footprints, entries, columns = facades.scene(osm, area, CONFIG)
    assert sorted(entries) == sorted(footprints) and len(footprints) == 10
    assert len(columns) == len(CONFIG["buildings"]["703666020"]["massing"]["columns"]["stations_m"]), "every walkway column that is solid is drawn"


def test_every_face_the_repository_draws_is_wound_with_its_normal():
    """A face wound the other way is culled: the wall or roof is a hole in the game."""
    osm = osmgeom.load(f"{SLICE}/campus_slice.osm")
    area = shapely.Polygon(json.load(open(f"{SLICE}/crossval.json"))["slice"]["geometry_2952"]["envelope"])
    _, entries, columns = facades.scene(osm, area, CONFIG)
    for material, mesh in facades.build(entries, flat(10.0), columns).meshes.items():
        pos, tri, attrs = mesh.arrays()
        v = pos[tri].astype("float64")
        face = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])
        real = np.linalg.norm(face, axis=1) > 1e-6
        turned = np.einsum("ij,ij->i", face, attrs["normal"][tri].mean(1).astype("float64")) <= 0
        assert not (turned & real).any(), f"{material}: {(turned & real).sum()} faces wound against their normal, near {v[turned & real][:2, 0].tolist()}"


def test_line_art_past_a_bend_lies_on_the_wall_after_the_bend():
    """Shapes were extruded straight on from the wall's first segment, so past a bend they floated off the wall."""
    entry, ring = block()
    art = {"kind": "shape", "points": [[45.0, 5.0], [47.0, 5.0], [47.0, 7.0]], "skin": {"m": "gloss"}}
    entry["volumes"][0]["walls"] = [{"from": 0, "to": 2, "confidence": "observed", "basis": "test", "parts": [art]}]
    pos = meshes((entry, ring))["gloss"].arrays()[0]
    assert np.allclose(pos[:, 0], 40.02, atol=1e-3) and np.allclose([pos[:, 2].min(), pos[:, 2].max()], [23.0, 25.0], atol=1e-3)


def test_a_window_round_a_bend_is_closed_against_what_stands_behind_the_wall():
    """Panes set back from a bent wall left a slit at the bend, and a 0.03 m reveal had no head, sill or jambs: the building behind showed through."""
    entry, ring = block()
    ribbon = {"kind": "windows", "rects": [[38.0, 43.0, 3.0, 5.0]], "glass": "#446655", "reveal": 0.03, "jamb": {"m": "gloss"}}
    entry["volumes"][0]["walls"] = [{"from": 0, "to": 2, "confidence": "observed", "basis": "test", "parts": [ribbon]}]
    built = meshes((entry, ring))
    at_bend = lambda pos: pos[(np.abs(pos[:, 0] - 40.0) < 0.05) & (np.abs(pos[:, 2] - 30.0) < 0.05)][:, [0, 2]]
    pane = at_bend(built["glass"].arrays()[0])
    assert len(pane) == 4 and np.allclose(pane, [39.97, 29.97], atol=1e-4), "both panes end on the bend's mitre"
    pos, tri, attrs = built["gloss"].arrays()
    v = pos[tri].astype("float64")
    area = np.linalg.norm(np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]), axis=1).sum() / 2
    assert area == pytest.approx(2 * (5.0 - 0.03) * 0.03 + 2 * 2.0 * 0.03, rel=1e-3), "head, sill and two jambs close the reveal"


VAULT = {
    "kind": "vault",
    "id": "shell",
    "line": [[0.0, 30.0], [40.0, 30.0]],
    "s": [0.0, 40.0],
    "profile": [[0.0, 20.0], [5.0, 24.0], [15.0, 26.0], [30.0, 20.0]],
    "skin": {"m": "shingle"},
    "caps": [{"s": s, "d": [0.0, 30.0], "z": 20.0, "skin": {"m": "glass"}} for s in (0.0, 40.0)],
}


def test_a_vault_is_a_shell_over_its_line_closed_at_both_ends():
    entry, ring = block()
    entry["items"] = [VAULT]
    built = meshes((entry, ring))
    shell = built["shingle"].arrays()
    assert shell[0].min(0).tolist() == [0.0, 20.0, 0.0] and shell[0].max(0).tolist() == [40.0, 26.0, 30.0]
    for material, outward in (("shingle", None), ("glass", 0)):
        pos, tri, attrs = built[material].arrays()
        v = pos[tri].astype("float64")
        assert (np.einsum("ij,ij->i", np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]), attrs["normal"][tri][:, 0]) > 0).all()
        if outward is not None:
            caps = np.abs(attrs["normal"][:, 0]) > 0.99
            ends = caps & (pos[:, 1] > 20.0 + 1e-6)
            assert set(np.sign(attrs["normal"][ends, 0] * (pos[ends, 0] - 20.0)).tolist()) == {1.0}, "each end wall faces away from the shell"


def test_a_curved_roof_is_held_to_its_crown(tmp_path):
    entry, ring = block()
    entry["items"] = [VAULT]
    assert checks_of(tmp_path, (entry, ring), roof=26.2)["roofs"]["pass"]
    assert "roofs" in failing(checks_of(tmp_path, (entry, ring), roof=22.0)), "a crown 4 m above the lidar"


def test_a_raised_bridge_is_open_underneath_and_its_posts_are_solid():
    dtm, dsm, T, _ = lidar()
    x, _, z = frame.to_world(E0 + 12.0, N0 - 8.0, 0.0)
    s = {"raised": {"underside_y": 180.0 - frame.ORIGIN_H, "post_m": 0.45, "posts": [[float(x), float(z)]]}}
    rows = [("bld:1", buildings.raised(FOOT, s))]
    b = buildings.building(FOOT, dtm, dsm, T, spec=s)
    posts = shapely.union_all(rows[0][1]["posts"])
    check = collision.check_raised(b["pos"], b["tri"], rows, posts, ground, AGENT["player"])
    assert check["pass"] and check["rows"][0]["samples"] > 100, check
    solid = buildings.building(FOOT, dtm, dsm, T)
    assert not collision.check_raised(solid["pos"], solid["tri"], rows, posts, ground, AGENT["player"])["pass"], "a footprint solid to the ground fails"
    for x in (4.1, 0.0):
        block = buildings.prism(shapely.box(E0 + x, N0 - 9.0, E0 + x + 0.6, N0 - 7.0), 170.0, 180.0)
        pos, tri = buildings.merge([(b["pos"], b["tri"]), block])
        assert collision.check_raised(pos, tri, rows, posts, ground, AGENT["player"])["rows"][0]["beside_blocked"], f"a wall under the bridge at {x} m"
    bare = {"raised": {**s["raised"], "posts": []}}
    empty = buildings.building(FOOT, dtm, dsm, T, spec=bare)
    assert not collision.check_raised(empty["pos"], empty["tri"], rows, posts, ground, AGENT["player"])["pass"], "a drawn post one can walk through fails"
    with pytest.raises(ValueError, match="footprint changed"):
        buildings.raised(FOOT, {"raised": {**s["raised"], "posts": [[999.0, 999.0]]}})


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
    png = glb.png(exterior.texture("seam", CONFIG["textures"]["seam"]))
    look = {"metallic": 0.6, "roughness": 0.4, "texture": "seam"}
    glb.write(tmp_path / "t.glb", [("t", pos, tri, {}, ("m", [1, 1, 1, 1], look), attrs)], "test", textures={"seam": png})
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
    img = exterior.texture(name, spec)
    assert img.shape == (spec["size"], spec["size"], 3) and np.array_equal(img, exterior.texture(name, spec))
    data = glb.png(img)
    assert data == glb.png(exterior.texture(name, spec)), "the same pixels always encode to the same bytes"
    body = data[data.index(b"IDAT") + 4 : data.index(b"IEND") - 8]
    rows = np.frombuffer(zlib.decompress(body), "uint8").reshape(spec["size"], 1 + 3 * spec["size"])
    assert (rows[:, 0] == 2).all()
    assert np.array_equal(np.cumsum(rows[:, 1:], axis=0, dtype="uint8").reshape(img.shape), img), "Up-filtered rows decode to the image"
    step = lambda a, b: np.abs(a.astype(int) - b.astype(int)).mean()
    assert step(img[-1], img[0]) <= max(map(step, img[:-1], img[1:])), "the last row continues into the first no worse than rows inside the image do"


@pytest.mark.parametrize("changed", ["facades.json", "exteriors/x.json"])
def test_a_changed_facades_json_or_exterior_changes_the_recorded_bake_inputs(tmp_path, monkeypatch, changed):
    (tmp_path / "exteriors").mkdir()
    for name in ("facades.json", "exteriors/x.json"):
        (tmp_path / name).write_text("{}")
    monkeypatch.setattr(terrain, "FACADES", str(tmp_path / "facades.json"))
    monkeypatch.setattr(terrain, "EXTERIORS", str(tmp_path / "exteriors"))
    monkeypatch.setattr(terrain, "HRDEM", ["TRCA-GTA_2023_meta.json"])
    files = (f"{SLICE}/campus_slice.osm", f"{SLICE}/crossval.json", f"{SLICE}/hrdem", "agent.json")
    old = terrain.bake_inputs(*files)
    (tmp_path / changed).write_text('{"schema": 2}')
    now = terrain.bake_inputs(*files)
    assert {k for k in now if now[k] != old[k]} == {"facades"}
    assert not terrain.same_inputs({"inputs": old}, now), "a bake made from the old description is stale"


def test_wall_pieces_lap_where_they_meet_so_no_light_shows_through_the_joints(monkeypatch):
    """Edge to edge, a long piece under a window met three short edges at T-junctions, and their rounding drew rows of dots along every sill."""
    b = exterior.Builder(lambda x, z: np.zeros(len(np.atleast_1d(x))))
    path = exterior.Path([(0, 0), (10, 0)])
    monkeypatch.setitem(exterior.RECTS, "windows", lambda *_: [(3.0, 4.5, 1.0, 2.0)])
    monkeypatch.setitem(exterior.PARTS, "windows", lambda *_: None)
    pieces = []
    b.quad = lambda path, s0, s1, z0, z1, d, skin, *_, **__: pieces.append((s0, s1, z0, z1, d))
    b.wall(path, 0.0, 3.0, [(0.0, 3.0, ("paint", "#ffffff"))], [{"kind": "windows"}])
    lap = exterior.LAP_M
    assert sorted(np.round(p[:4], 4).tolist() for p in pieces) == sorted(
        [[0, 10, 0, 1 + lap], [0, 3 + lap, 1 - lap, 2 + lap], [4.5 - lap, 10, 1 - lap, 2 + lap], [0, 10, 2 - lap, 3]]
    )
