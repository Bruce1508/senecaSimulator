import base64
import json
import os

import numpy as np

import avatar_head

PIPE = os.path.join(os.path.dirname(__file__), "..")
HEAD = os.path.join(PIPE, "..", "contracts", "avatar", "head.json")


def test_every_file_the_heads_are_built_from_is_pinned_and_cc0():
    sources = json.load(open(avatar_head.SOURCES))
    pinned = {s["dest"] for s in sources}
    recipes = [avatar_head.BOTH, *avatar_head.FACES.values(), *(own for _, _, own in avatar_head.FRAMES.values())]
    used = {name.replace("*", side) for recipe in recipes for name in recipe for side in "lr"}
    used |= {f"macrodetails/{o}-{sex}-young" for o in avatar_head.ORIGINS for sex, _, _ in avatar_head.FRAMES.values()}
    used |= {"ears/l-ear-scale-incr", "ears/r-ear-scale-incr"}
    want = {f"makehuman/data/targets/{name}.target" for name in used} | {"makehuman/data/3dobjs/base.obj", "LICENSE.md", "LICENSE.ASSETS.md"}
    assert pinned == want
    for s in sources:
        assert len(s["sha256"]) == 64 and not s["live"]
        assert "/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/" in s["url"], "a pin to a branch would drift"
        assert s["dest"].startswith("LICENSE") or s["licence"].startswith("CC0")


def test_the_committed_heads_are_whole_and_small():
    head = json.load(open(HEAD))
    index, kind, base = (np.frombuffer(base64.b64decode(head[k]), t) for k, t in (("index", "<u2"), ("kind", "u1"), ("base", "<i2")))
    n = len(kind)
    assert len(base) == 3 * n and index.max() == n - 1 and len(index) % 3 == 0
    names = {f"{frame}.{face}" for frame in avatar_head.FRAMES for face in avatar_head.FACES}
    assert set(head["offsets"]) == set(head["lines"]) == names
    for key, text in head["offsets"].items():
        p = (base.astype(int) + np.frombuffer(base64.b64decode(text), "<i2")).reshape(-1, 3) * head["step"] + head["origin"]
        assert 1.4 < p[:, 1].min() < p[:, 1].max() < 1.8, key
        # Each vertex has its mirror image: MakeHuman's base is symmetric, and so is every recipe.
        for x, y, z in p[::97]:
            assert np.linalg.norm(p - [-x, y, z], axis=1).min() < 0.001, key
    assert os.path.getsize(HEAD) < 300_000
