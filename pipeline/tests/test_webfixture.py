import os

import webfixture

PIPE = os.path.join(os.path.dirname(__file__), "..")
WORLD = os.path.join(PIPE, "..", "contracts", "fixtures", "synthetic")
FILES = ("manifest.json", "terrain.glb", "buildings.glb", "collision.glb", "trees.bin")


def test_the_committed_web_fixture_world_is_what_webfixture_writes(tmp_path):
    assert webfixture.main(os.path.join(PIPE, "agent.json"), str(tmp_path)) == 0
    for name in FILES:
        committed = open(os.path.join(WORLD, name), "rb").read()
        assert (tmp_path / name).read_bytes() == committed, f"contracts/fixtures/synthetic/{name} is stale: run make -C pipeline webfixture"
    assert sum(os.path.getsize(os.path.join(WORLD, n)) for n in FILES) < 1_000_000, "the web fixture world must stay under 1 MB"
