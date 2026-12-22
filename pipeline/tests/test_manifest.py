import copy
import json
import os
import shutil

import jsonschema
import pytest

import fetch
import manifest
import terrain

PIPE = os.path.join(os.path.dirname(__file__), "..")
AGENT = os.path.join(PIPE, "agent.json")
SOURCES = os.path.join(PIPE, "sources.json")
SCHEMA = json.load(open(manifest.SCHEMA))
EXAMPLE = json.load(open(os.path.join(PIPE, "..", "contracts", "fixtures", "manifest.example.json")))


def inputs_of(baked):
    raw, out = baked / "raw", baked / "processed"
    return SOURCES, AGENT, raw / "osm" / "campus_bbox.osm", out / "crossval.json", raw / "hrdem"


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
    sources, agent, osm, cv, hrdem = inputs_of(baked)
    k_cite = baked / "processed" / "k_cite"
    m = json.load(open(k_cite / "manifest.json"))
    jsonschema.validate(m, SCHEMA)
    assert m == manifest.build(sources, agent, osm, cv, hrdem, k_cite), "a re-run on the same bake must give the same manifest and world_version"
    assert {a["uri"]: (a["bytes"], a["sha256"]) for a in m["assets"]} == {
        f"{n}.glb": (os.path.getsize(k_cite / f"{n}.glb"), fetch.sha256([k_cite / f"{n}.glb"])) for n in ("terrain", "buildings", "collision")
    }
    assert m["inputs"] == terrain.bake_inputs(osm, cv, hrdem, agent)
    assert m["agent"] == json.load(open(agent))["player"]
    pins = {s["id"]: s["sha256"] for s in json.load(open(sources))}
    assert {s["id"]: s["sha256"] for s in m["sources"]} == {s: pins[s] for a in m["assets"] for s in a["sources"]}
    assert m["fences"] and all(f["height_m"] == json.load(open(agent))["fence_height_m"] for f in m["fences"])


def test_manifest_refuses_a_stale_or_failed_bake(baked, tmp_path):
    sources, agent, osm, cv, hrdem = inputs_of(baked)
    k_cite = tmp_path / "k_cite"
    shutil.copytree(baked / "processed" / "k_cite", k_cite)

    edited = tmp_path / "campus.osm"
    edited.write_bytes(osm.read_bytes() + b"\n")
    with pytest.raises(ValueError, match="stale.*terrain.glb.*other inputs"):
        manifest.build(sources, agent, edited, cv, hrdem, k_cite)

    report = json.load(open(k_cite / "bake_report.json"))
    failed = copy.deepcopy(report)
    failed["collision"]["checks"]["fence"]["pass"] = False
    json.dump(failed, open(k_cite / "bake_report.json", "w"))
    with pytest.raises(ValueError, match=r"collision.glb failed its bake checks \['fence'\]"):
        manifest.build(sources, agent, osm, cv, hrdem, k_cite)

    json.dump(report, open(k_cite / "bake_report.json", "w"))
    (k_cite / "buildings.glb").write_bytes((k_cite / "buildings.glb").read_bytes() + b"\0\0\0\0")
    with pytest.raises(ValueError, match="stale.*bake_report.json.*buildings"):
        manifest.build(sources, agent, osm, cv, hrdem, k_cite)
