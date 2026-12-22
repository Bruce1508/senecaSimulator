import json
import os
import subprocess

import pytest

import fetch

PIPE = os.path.join(os.path.dirname(__file__), "..")
FIX = os.path.join(PIPE, "tests", "fixtures", "navslice")


@pytest.fixture(scope="session")
def baked(tmp_path_factory):
    """`make fixture-inputs bake navcheck` on the committed fixture, in this run: the slice regression never reads an old result (N-04)."""
    for name, sha in json.load(open(f"{FIX}/fixture.json"))["files"].items():
        assert fetch.sha256([f"{FIX}/{name}"]) == sha, f"fixture {name} differs from fixture.json: regenerate it with make navfixture"
    data = tmp_path_factory.mktemp("data")
    run = subprocess.run(["make", "fixture-inputs", "bake", "navcheck", f"DATA={data}"], cwd=PIPE, capture_output=True, text=True)
    assert run.returncode == 0, f"make bake navcheck failed on the fixture:\n{run.stdout[-4000:]}\n{run.stderr[-4000:]}"
    return data
