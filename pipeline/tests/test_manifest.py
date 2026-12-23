import copy
import json
import os
import shutil
import subprocess

import jsonschema
import pytest

import fetch
import manifest
import navscene
import terrain

PIPE = os.path.join(os.path.dirname(__file__), "..")
AGENT = os.path.join(PIPE, "agent.json")
SOURCES = os.path.join(PIPE, "sources.json")
SCHEMA = json.load(open(manifest.SCHEMA))
EXAMPLE = json.load(open(os.path.join(PIPE, "..", "contracts", "fixtures", "manifest.example.json")))


def inputs_of(baked):
    raw, out = baked / "raw", baked / "processed"
    return SOURCES, AGENT, raw / "osm" / "campus_bbox.osm", out / "crossval.json", raw / "hrdem", out / "navcheck.json"


def test_schema_accepts_the_example_and_refuses_major_2():
    jsonschema.Draft202012Validator.check_schema(SCHEMA)
    jsonschema.validate(EXAMPLE, SCHEMA)
    for change in (
        {"schema": "2.0.0"},
        {"schema": "1.0"},
        {"schema": "1.0.0\n"},
        {"world_version": EXAMPLE["world_version"] + "\n"},
        {"frame": {**EXAMPLE["frame"], "crs": "EPSG:3857"}},
    ):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**EXAMPLE, **change}, SCHEMA)


@pytest.mark.parametrize("uri", ["../terrain.glb", "https://example.org/terrain.glb", "/terrain.glb", ".hidden.glb", "terrain.glb\n"])
def test_schema_refuses_an_asset_uri_outside_the_manifest_directory(uri):
    bad = copy.deepcopy(EXAMPLE)
    bad["assets"][0]["uri"] = uri
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(bad, SCHEMA)


def test_bake_writes_a_manifest_of_its_own_glbs(baked):
    sources, agent, osm, cv, hrdem, nav = inputs_of(baked)
    k_cite = baked / "processed" / "k_cite"
    m = json.load(open(k_cite / "manifest.json"))
    jsonschema.validate(m, SCHEMA)
    assert m == manifest.build(sources, agent, osm, cv, hrdem, nav, k_cite), "a re-run on the same bake must give the same manifest and world_version"
    assert {a["uri"]: (a["bytes"], a["sha256"]) for a in m["assets"]} == {
        n: (os.path.getsize(k_cite / n), fetch.sha256([k_cite / n]))
        for n in ("hoarding.meshopt.glb", "facades.meshopt.glb", "ground.meshopt.glb", "props.meshopt.glb", "collision.glb", "trees.bin", "shrubs.bin")
    }
    roles = {a["id"]: (a["role"], a["estimated"]) for a in m["assets"]}
    assert roles["trees"] == ("instances", True) and roles["hoarding"] == ("render", True), "trees and hoarding are flagged estimated"
    plants = {a["id"]: a for a in m["assets"] if a["role"] == "instances"}
    assert all(len(a["fields"]) == 6 and a["kinds"] for a in plants.values()), "the browser reads the plants by the field and kind names of schema 1.3"
    assert roles["facades"] == ("render", True), "the facades are a render asset flagged estimated"
    assert roles["collision"] == ("collision", False) and "terrain" not in roles, "ground.glb covers terrain.glb, which is only an input of the other stages"
    assert roles["ground"] == ("render", True), "the ground is a render asset flagged estimated"
    assert m["inputs"] == terrain.bake_inputs(osm, cv, hrdem, agent)
    assert m["agent"] == json.load(open(agent))["player"]
    pins = {s["id"]: s["sha256"] for s in json.load(open(sources))}
    assert {s["id"]: s["sha256"] for s in m["sources"]} == {s: pins[s] for a in m["assets"] for s in a["sources"]}
    assert m["fences"] and all(f["height_m"] == json.load(open(agent))["fence_height_m"] for f in m["fences"])


def test_gameplay_is_the_route_navcheck_passed(baked):
    """Spawn and goal are navcheck's points (OSM nodes moved off walls), the passages are the bake's carved ones, the acceptance is agent.json's."""
    sources, agent, osm, cv, hrdem, nav = inputs_of(baked)
    out = baked / "processed"
    g = json.load(open(out / "k_cite" / "manifest.json"))["gameplay"]
    scene = json.load(open(out / "navscene.json"))
    nodes = json.load(open(cv))["slice"]["geometry_2952"]
    assert g["spawn"] == {"osm_node": nodes["start_node"], "position": [round(v, 3) for v in scene["start"]]}
    assert g["goal"] == {"osm_node": nodes["target_node"], "position": [round(v, 3) for v in scene["target"]]}
    report = json.load(open(out / "k_cite" / "bake_report.json"))["collision"]["checks"]["passages"]["rows"]
    assert sorted((p["osm_way"], p["building"]) for p in g["passages"]) == sorted((r["way_id"], r["building"]) for r in report)
    for p, r in zip(sorted(g["passages"], key=lambda p: p["osm_way"]), sorted(report, key=lambda r: r["way_id"]), strict=True):
        (x0, z0), (x1, z1) = p["centreline"][0], p["centreline"][-1]
        assert abs(((x1 - x0) ** 2 + (z1 - z0) ** 2) ** 0.5 - r["length_m"]) < 0.01, "the centreline is the carved line inside the footprint"
    assert g["acceptance"] == {**json.load(open(agent))["acceptance"], "clearance_tol_m": navscene.CLEARANCE_TOL_M}
    assert g["arrival_m"] == manifest.ARRIVAL_M == 2.0, "the objective triggers within 2 m of the goal (plan M10)"


@pytest.mark.parametrize(
    "change",
    [
        {"spawn": {"osm_node": "node/1", "position": [0, 0, 0]}},
        {"goal": {"osm_node": "1", "position": [0, 0]}},
        {"passages": [{"osm_way": "1", "building": "bld:1", "centreline": [[0, 0]], "width_m": 3}]},
        {"passages": [{"osm_way": "1", "building": "1", "centreline": [[0, 0], [1, 0]], "width_m": 3}]},
        {"acceptance": None},
        {"arrival_m": 0},
        {"arrival_m": "2"},
        {"extra": 1},
    ],
)
def test_schema_refuses_a_malformed_gameplay_block(change):
    play = {
        "spawn": {"osm_node": "1", "position": [0, 0, 0]},
        "goal": {"osm_node": "2", "position": [1, 0, 1]},
        "passages": [],
        "acceptance": {"start_error_m": 1, "endpoint_error_m": 1, "construction_m": 0, "building_m": 0, "clearance_tol_m": 0.01},
    }
    jsonschema.validate({**EXAMPLE, "gameplay": play}, SCHEMA)
    bad = {k: v for k, v in {**play, **change}.items() if v is not None}
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({**EXAMPLE, "gameplay": bad}, SCHEMA)


def test_manifest_refuses_a_stale_or_failed_bake(baked, tmp_path):
    sources, agent, osm, cv, hrdem, nav = inputs_of(baked)
    k_cite = tmp_path / "k_cite"
    shutil.copytree(baked / "processed" / "k_cite", k_cite)

    edited = tmp_path / "campus.osm"
    edited.write_bytes(osm.read_bytes() + b"\n")
    with pytest.raises(ValueError, match="stale.*hoarding.glb.*other inputs"):
        manifest.build(sources, agent, edited, cv, hrdem, nav, k_cite)

    report = json.load(open(k_cite / "bake_report.json"))
    moved = copy.deepcopy(report)
    moved["props"]["inputs"]["ground"] = "0" * 64
    json.dump(moved, open(k_cite / "bake_report.json", "w"))
    with pytest.raises(ValueError, match="stale.*props.glb.*other inputs"):
        manifest.build(sources, agent, osm, cv, hrdem, nav, k_cite)

    failed = copy.deepcopy(report)
    failed["collision"]["checks"]["fence"]["pass"] = False
    json.dump(failed, open(k_cite / "bake_report.json", "w"))
    with pytest.raises(ValueError, match=r"collision.glb failed its bake checks \['fence'\]"):
        manifest.build(sources, agent, osm, cv, hrdem, nav, k_cite)

    other = copy.deepcopy(report)
    other["context"]["ortho_sha256"] = "0" * 64
    json.dump(other, open(k_cite / "bake_report.json", "w"))
    with pytest.raises(ValueError, match="context.glb was baked from another orthophoto"):
        manifest.build(sources, agent, osm, cv, hrdem, nav, k_cite)

    failed = copy.deepcopy(report)
    failed["trees"]["checks"]["placement"]["pass"] = False
    json.dump(failed, open(k_cite / "bake_report.json", "w"))
    with pytest.raises(ValueError, match=r"trees.bin failed its bake checks \['placement'\]"):
        manifest.build(sources, agent, osm, cv, hrdem, nav, k_cite)

    stale = copy.deepcopy(report)
    stale["trees"]["inputs"]["osm"] = "0" * 64
    json.dump(stale, open(k_cite / "bake_report.json", "w"))
    with pytest.raises(ValueError, match="stale.*trees.bin.*other inputs"):
        manifest.build(sources, agent, osm, cv, hrdem, nav, k_cite)

    json.dump(report, open(k_cite / "bake_report.json", "w"))
    (k_cite / "trees.bin").write_bytes((k_cite / "trees.bin").read_bytes() + b"\0\0\0\0")
    with pytest.raises(ValueError, match="stale.*bake_report.json.*trees"):
        manifest.build(sources, agent, osm, cv, hrdem, nav, k_cite)

    (k_cite / "facades.glb").write_bytes((k_cite / "facades.glb").read_bytes() + b"\0\0\0\0")
    with pytest.raises(ValueError, match="stale.*bake_report.json.*facades"):
        manifest.build(sources, agent, osm, cv, hrdem, nav, k_cite)


def test_manifest_refuses_a_failed_or_stale_navcheck(baked, tmp_path):
    sources, agent, osm, cv, hrdem, nav = inputs_of(baked)
    k_cite = baked / "processed" / "k_cite"
    r = json.load(open(nav))
    failed = tmp_path / "failed.json"
    json.dump({**r, "k_cite": {**r["k_cite"], "pass": False}}, open(failed, "w"))
    with pytest.raises(ValueError, match="route fails"):
        manifest.build(sources, agent, osm, cv, hrdem, failed, k_cite)
    other = tmp_path / "other.json"
    json.dump({**r, "inputs": {**r["inputs"], "collision": "0" * 64}}, open(other, "w"))
    with pytest.raises(ValueError, match="stale.*other.json"):
        manifest.build(sources, agent, osm, cv, hrdem, other, k_cite)
    legacy = tmp_path / "legacy.json"
    json.dump({k: v for k, v in r.items() if k != "gameplay"}, open(legacy, "w"))
    with pytest.raises(ValueError, match="stale.*legacy.json.*no gameplay"):
        manifest.build(sources, agent, osm, cv, hrdem, legacy, k_cite)


@pytest.mark.parametrize("target", ["bake", "navcheck"])
def test_a_failed_bake_or_navcheck_leaves_no_manifest(tmp_path, target):
    """make bake and make navcheck delete the old manifest before any step can fail, so it never outlives a changed or failing world."""
    old = tmp_path / "processed" / "k_cite" / "manifest.json"
    old.parent.mkdir(parents=True)
    old.write_text("{}")
    run = subprocess.run(["make", target, f"DATA={tmp_path}"], cwd=PIPE, capture_output=True, text=True)
    assert run.returncode != 0, f"make {target} without raw inputs must fail"
    assert not old.exists(), f"make {target} must delete the previous manifest.json before its first step"


def test_manifest_refuses_a_packed_file_of_another_bake(baked, tmp_path):
    sources, agent, osm, cv, hrdem, nav = inputs_of(baked)
    k_cite = tmp_path / "k_cite"
    shutil.copytree(baked / "processed" / "k_cite", k_cite)
    report = json.load(open(k_cite / "pack_report.json"))
    other = copy.deepcopy(report)
    other["ground.glb"]["source_sha256"] = "0" * 64
    json.dump(other, open(k_cite / "pack_report.json", "w"))
    with pytest.raises(ValueError, match="stale.*pack_report.json.*ground.glb"):
        manifest.build(sources, agent, osm, cv, hrdem, nav, k_cite)
    json.dump(report, open(k_cite / "pack_report.json", "w"))
    (k_cite / "ground.meshopt.glb").write_bytes((k_cite / "ground.meshopt.glb").read_bytes() + b"\0\0\0\0")
    with pytest.raises(ValueError, match="stale.*ground.meshopt.glb"):
        manifest.build(sources, agent, osm, cv, hrdem, nav, k_cite)
