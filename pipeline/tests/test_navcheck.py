import json
import os
import subprocess

import pytest

import buildings
import collision
import fetch
import glb
import navcheck

PIPE = os.path.join(os.path.dirname(__file__), "..")
FIX = os.path.join(PIPE, "tests", "fixtures", "navslice")
AGENT = os.path.join(PIPE, "agent.json")


def recast(scene, collision, paths):
    subprocess.run(["node", "navmesh_check.mjs", scene, collision, paths], cwd=os.path.join(PIPE, "experiments"), check=True)


@pytest.fixture(scope="module")
def baked(tmp_path_factory):
    """`make fixture-inputs bake navcheck` on the committed fixture, in this run: the slice regression never reads an old result (N-04)."""
    for name, sha in json.load(open(f"{FIX}/fixture.json"))["files"].items():
        assert fetch.sha256([f"{FIX}/{name}"]) == sha, f"fixture {name} differs from fixture.json: regenerate it with make navfixture"
    data = tmp_path_factory.mktemp("data")
    run = subprocess.run(["make", "fixture-inputs", "bake", "navcheck", f"DATA={data}"], cwd=PIPE, capture_output=True, text=True)
    assert run.returncode == 0, f"make bake navcheck failed on the fixture:\n{run.stdout[-4000:]}\n{run.stderr[-4000:]}"
    return data


def test_slice_route_passes_on_baked_collision(baked):
    raw, out = baked / "raw", baked / "processed"
    r = json.load(open(out / "navcheck.json"))
    now = navcheck.input_hashes(raw / "osm" / "campus_bbox.osm", out / "crossval.json", raw / "hrdem", AGENT, out / "k_cite" / "collision.glb")
    assert r["inputs"] == now, "navcheck.json must record the inputs of this run"
    k = r["k_cite"]
    assert k["complete"] and k["pass"], f"the K/CITE route must pass on the baked collision.glb: {k}"
    assert k["construction_m"] == 0 and k["building_m"] == 0 and k["endpoint_error_m"] <= 1.0


def test_stale_inputs_are_refused(baked, tmp_path):
    """N-04: check rehashes every input; a change to any of them since build, or a collision.glb baked from other inputs, is refused."""
    raw, out = baked / "raw", baked / "processed"
    osm, cv, hrdem, collision = raw / "osm" / "campus_bbox.osm", out / "crossval.json", raw / "hrdem", out / "k_cite" / "collision.glb"
    scene, paths, result = out / "navscene.json", out / "navpaths.json", tmp_path / "navcheck.json"
    copy = lambda src, name, extra=b"": (tmp_path / name).write_bytes(src.read_bytes() + extra) and tmp_path / name

    other_agent = tmp_path / "agent.json"
    json.dump({**json.load(open(AGENT)), "fence_height_m": 3.5}, open(other_agent, "w"))
    with pytest.raises(ValueError, match="stale.*agent"):
        navcheck.check(scene, paths, osm, cv, hrdem, collision, other_agent, result)
    with pytest.raises(ValueError, match="stale.*osm"):
        navcheck.check(scene, paths, copy(osm, "campus.osm", b"\n"), cv, hrdem, collision, AGENT, result)
    with pytest.raises(ValueError, match="stale.*crossval"):
        navcheck.check(scene, paths, osm, copy(cv, "crossval.json", b"\n"), hrdem, collision, AGENT, result)
    other_hrdem = tmp_path / "hrdem"
    other_hrdem.mkdir()
    for f in navcheck.HRDEM:
        (other_hrdem / f).write_bytes((hrdem / f).read_bytes() + (b" " if f.endswith(".json") else b""))
    with pytest.raises(ValueError, match="stale.*hrdem_window"):
        navcheck.check(scene, paths, osm, cv, other_hrdem, collision, AGENT, result)
    with pytest.raises(ValueError, match="not computed on"):
        navcheck.check(scene, paths, osm, cv, hrdem, copy(collision, "collision.glb", b"\0\0\0\0"), AGENT, result)
    moved = json.load(open(scene))
    moved["target"][0] += 5
    json.dump(moved, open(tmp_path / "navscene.json", "w"))
    with pytest.raises(ValueError, match="not computed on"):
        navcheck.check(tmp_path / "navscene.json", paths, osm, cv, hrdem, collision, AGENT, result)
    with pytest.raises(FileNotFoundError):
        navcheck.check(scene, tmp_path / "missing.json", osm, cv, hrdem, collision, AGENT, result)

    ((name, pos, tri, extras),) = glb.read(collision)
    rebaked = tmp_path / "rebaked.glb"
    glb.write(rebaked, [(name, pos, tri, {**extras, "inputs": {**extras["inputs"], "osm": "0" * 64}}, None)], "test")
    with pytest.raises(ValueError, match="baked from other inputs"):
        navcheck.build(osm, cv, AGENT, hrdem, rebaked, tmp_path / "rebaked.json")


def test_collision_refuses_terrain_or_buildings_from_other_inputs(baked, tmp_path):
    """collision.py must not stamp current input hashes onto a terrain.glb or buildings.glb baked from other inputs."""
    raw, out = baked / "raw", baked / "processed"
    for f in ("terrain.glb", "buildings.glb"):
        (tmp_path / f).write_bytes((out / "k_cite" / f).read_bytes())
    other_osm = tmp_path / "campus.osm"
    other_osm.write_bytes((raw / "osm" / "campus_bbox.osm").read_bytes() + b"\n")
    with pytest.raises(ValueError, match="stale.*terrain.glb"):
        collision.main(other_osm, out / "crossval.json", AGENT, raw / "hrdem", tmp_path)


def test_navcheck_fails_when_the_bake_opens_the_construction_shortcut(baked, tmp_path, monkeypatch):
    """With neither carved passages nor the fence, the shortest K/CITE path cuts through the construction site; navcheck must exit 1."""
    raw, out = baked / "raw", baked / "processed"
    osm, cv, hrdem = raw / "osm" / "campus_bbox.osm", out / "crossval.json", raw / "hrdem"
    monkeypatch.setattr(buildings, "passage_ways", lambda osm, area: [])
    assert buildings.main(osm, cv, AGENT, hrdem, tmp_path) == 0
    _, tpos, ttri, _ = glb.read(out / "k_cite" / "terrain.glb")[0]
    pos, tri = buildings.merge([(tpos, ttri)] + [(p, t) for _, p, t, _ in glb.read(tmp_path / "buildings.glb")])
    bare = tmp_path / "collision.glb"
    glb.write(bare, [("collision", pos, tri, glb.read(out / "k_cite" / "collision.glb")[0][3], None)], "test")
    navcheck.build(osm, cv, AGENT, hrdem, bare, tmp_path / "navscene.json")
    recast(tmp_path / "navscene.json", bare, tmp_path / "navpaths.json")
    assert navcheck.check(tmp_path / "navscene.json", tmp_path / "navpaths.json", osm, cv, hrdem, bare, AGENT, tmp_path / "navcheck.json") == 1
    r = json.load(open(tmp_path / "navcheck.json"))["k_cite"]
    assert r["complete"] and r["construction_m"] > 0, f"the unfenced path must be scored inside the construction site: {r}"


def test_fixture_inputs_never_overwrites_default_data():
    run = subprocess.run(["make", "-n", "fixture-inputs"], cwd=PIPE, capture_output=True, text=True)
    assert run.returncode != 0 and "give DATA=" in run.stdout + run.stderr, "fixture-inputs must refuse to run without DATA= on the command line"
