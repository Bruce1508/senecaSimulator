"""Build the avatar's six heads (two frames, three faces) from MakeHuman's CC0 base mesh and targets.

Run: python -I avatar_head.py <raw_dir> <out.json>   (raw_dir holds the files avatar_sources.json pins; missing ones are fetched)
The mesh is cut to the head and neck, sized to the avatar's reference frame (metres, Y up, facing +Z, eyes at y = 1.622),
and packed as base64 integers. Only assets are read, all CC0; no MakeHuman program code is used.
"""

import base64
import json
import os
import sys
from collections import defaultdict

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import fetch  # noqa: E402

SOURCES = os.path.join(HERE, "avatar_sources.json")
ORIGINS = ("african", "asian", "caucasian")
EYE = np.array([0.0315, 1.622, 0.0645])
STEP_M = 2e-5
ORIGIN = np.array([0.0, 1.6, 0.0])
# Vertices of the base mesh hm08 on the edge loops used below: middles of the lips and lids.
LIPS, LIPS_FRONT, LIPS_IN = 455, 474, 520
LID_RIM, LID_IN, LID_CUT = 6785, 7748, 7774

BOTH = {
    "mouth/mouth-angles-up": 1.1,
    "mouth/mouth-scale-vert-decr": 0.15,
    "eyes/*-eye-height1-incr": 0.1,
    "eyes/*-eye-height2-incr": 0.15,
    "eyes/*-eye-height3-incr": 0.1,
    "eyes/*-eye-scale-incr": 0.25,
    "nose/nose-scale-horiz-decr": 0.3,
    "ears/*-ear-wing-decr": 0.3,
}
FRAMES = {
    "masc": ("male", 0.95, {}),
    "fem": (
        "female",
        0.955,
        {
            "mouth/mouth-upperlip-volume-incr": 0.25,
            "mouth/mouth-lowerlip-volume-incr": 0.25,
            "eyes/*-eye-scale-incr": 0.2,
            "nose/nose-scale-horiz-decr": 0.25,
            "chin/chin-width-decr": 0.25,
        },
    ),
}
FACES = {
    "soft": {"head/head-oval": 1.0, "chin/chin-width-decr": 0.5, "cheek/*-cheek-volume-incr": 0.12},
    "defined": {
        "head/head-rectangular": 0.15,
        "chin/chin-prominent-incr": 0.4,
        "chin/chin-bones-incr": 0.35,
        "cheek/*-cheek-bones-incr": 0.45,
        "cheek/*-cheek-volume-decr": 0.3,
    },
    "round": {
        "head/head-round": 0.75,
        "head/head-fat-incr": 0.2,
        "cheek/*-cheek-volume-incr": 0.45,
        "chin/chin-height-decr": 0.5,
    },
}


def read_obj(path):
    vertices, groups, group = [], defaultdict(list), None
    with open(path) as f:
        for line in f:
            word = line.split()
            if not word:
                continue
            if word[0] == "v":
                vertices.append([float(x) for x in word[1:4]])
            elif word[0] == "g":
                group = word[1]
            elif word[0] == "f":
                groups[group].append([int(x.split("/")[0]) - 1 for x in word[1:]])
    return np.array(vertices), groups


class Targets:
    def __init__(self, directory, count):
        self.directory, self.count = directory, count

    def one(self, name):
        out = np.zeros((self.count, 3))
        with open(os.path.join(self.directory, name + ".target")) as f:
            for line in f:
                word = line.split()
                if len(word) == 4 and word[0].isdigit():
                    out[int(word[0])] = [float(x) for x in word[1:]]
        return out

    def sum(self, recipe):
        """Every target of a recipe at its weight; `*` stands for the left and the right side."""
        out = np.zeros((self.count, 3))
        for name, weight in recipe.items():
            for one in [name.replace("*", side) for side in "lr"] if "*" in name else [name]:
                out += weight * self.one(one)
        return out


class Quads:
    """The body's quads with the walks along their edges that find loops and what lies inside them."""

    def __init__(self, faces):
        self.faces = faces
        self.around = defaultdict(list)
        for i, face in enumerate(faces):
            for a in face:
                self.around[a].append(i)

    def next_to(self, a):
        out = set()
        for i in self.around[a]:
            face = self.faces[i]
            k = face.index(a)
            out |= {face[k - 1], face[(k + 1) % 4]}
        return out

    def loop(self, start, p):
        """The closed edge loop through `start` that leaves it sideways."""
        out = [start, max(self.next_to(start), key=lambda k: (p[k, 0] - 3 * abs(p[k, 1] - p[start, 1]), k))]
        while True:
            beside = set().union(*[self.faces[i] for i in self.around[out[-1]] if out[-2] in self.faces[i]])
            ahead = [k for k in self.next_to(out[-1]) if k not in beside]
            assert len(ahead) == 1, f"the edge loop from {start} ends at {out[-1]}: is this base mesh hm08?"
            if ahead[0] == start:
                return out
            out.append(ahead[0])

    def inside(self, loop, outer):
        """Everything past `loop`, seen from the loop `outer` round it."""
        wall, out = set(loop), set()
        stack = [k for a in loop for k in self.next_to(a) if k not in wall and k not in outer]
        while stack:
            a = stack.pop()
            if a in out or a in wall:
                continue
            out.add(a)
            stack += self.next_to(a)
        assert len(out) < 1000, f"the loop of {loop[0]} does not close anything off"
        return out


def edge(p, loop, centre, upper, xs):
    """Heights of a loop's upper or lower half at the offsets `xs` from `centre`."""
    q = p[loop]
    a, b = sorted((int(q[:, 0].argmin()), int(q[:, 0].argmax())))
    halves = sorted((q[a : b + 1], np.concatenate([q[b:], q[: a + 1]])), key=lambda h: h[:, 1].mean())
    half = halves[1 if upper else 0]
    order = half[:, 0].argsort(kind="stable")
    return np.interp(xs, half[order, 0] - centre, half[order, 1])


def close_lips(p, front):
    """Lifts the lower lip to the upper one, fading out down to the chin: the base mesh rests with its lips apart."""
    half = p[front][:, 0].max()
    x = np.abs(p[:, 0])
    top, low = edge(p, front, 0, True, x), edge(p, front, 0, False, x)
    near = np.clip(1 - (low - p[:, 1]) / 0.022, 0, 1)
    lift = np.maximum(top - low, 0) * near * near * (3 - 2 * near)
    p[:, 1] += np.where((x < half) & (p[:, 2] > 0.05) & (p[:, 1] <= low + 1e-6) & (near > 0), lift, 0)


def build(raw):
    data = os.path.join(raw, "makehuman", "data")
    v, groups = read_obj(os.path.join(data, "3dobjs", "base.obj"))
    quads = Quads(groups["body"])
    targets = Targets(os.path.join(data, "targets"), len(v))
    middle = {g: np.unique(np.concatenate(groups[g])) for g in ("joint-l-eye", "joint-r-eye")}

    heads = {}
    for frame, (sex, chin, own) in FRAMES.items():
        shape = v + sum(targets.one(f"macrodetails/{o}-{sex}-young") for o in ORIGINS) / len(ORIGINS)
        left, right = (shape[middle[g]].mean(0) for g in ("joint-l-eye", "joint-r-eye"))
        scale = 2 * EYE[0] / abs(left[0] - right[0])
        for face, recipe in FACES.items():
            p = (shape + targets.sum(BOTH) + targets.sum(own) + targets.sum(recipe) - (left + right) / 2) * scale
            # A little shorter from the eyes to the chin than life: the avatar's head is a touch large for its body.
            p[:, 1] *= np.where(p[:, 1] < 0, chin, 1)
            heads[f"{frame}.{face}"] = p + [0, EYE[1], EYE[2]]
    first = heads["masc.soft"]

    lips, lips_front, lips_in = (quads.loop(k, first) for k in (LIPS, LIPS_FRONT, LIPS_IN))
    rim, lid_in, lid_cut = (quads.loop(k, first) for k in (LID_RIM, LID_IN, LID_CUT))
    for p in heads.values():
        close_lips(p, lips_front)
    body = np.unique(np.concatenate(quads.faces))
    mirrored = [[int(body[np.linalg.norm(v[body] - v[k] * [-1, 1, 1], axis=1).argmin()]) for k in loop] for loop in (lid_in, lid_cut)]
    # The mouth's and the eye sockets' insides never show.
    hidden = quads.inside(lips_in, set(lips_front))
    for near, cut in ((lid_in, lid_cut), mirrored):
        hidden |= quads.inside(cut, set(near).union(*[quads.next_to(k) for k in near]))
    low = np.minimum.reduce([p[:, 1] for p in heads.values()])
    faces = [f for f in quads.faces if all(k not in hidden and low[k] > 1.445 for k in f)]
    triangles = []
    for a, b, c, d in faces:
        short = np.linalg.norm(first[a] - first[c]) <= np.linalg.norm(first[b] - first[d])
        triangles += [[a, b, c], [a, c, d]] if short else [[a, b, d], [b, c, d]]
    # The lips are closed behind their edges, seen from both sides, so no gap between them shows through the head.
    half = len(lips_in) // 2
    for k in range(half // 2):
        for s in (1, -1):
            a, b, c, d = (lips_in[s * i] for i in (k, k + 1, half - 1 - k, half - k))
            triangles += [[a, b, c], [a, c, d], [c, b, a], [d, c, a]]

    ids = sorted({k for t in triangles for k in t})
    number = {k: i for i, k in enumerate(ids)}
    size = np.linalg.norm(targets.one("ears/l-ear-scale-incr") + targets.one("ears/r-ear-scale-incr"), axis=1)
    ear = size > 0.25 * size.max()

    def kind(k):
        """2: laid on the sculpted cranium or neck, which hair, hats and collars are fitted to; 1: kept; 0: eased between."""
        _, y, z = first[k]
        if y < 1.482 or y > 1.692 or (z < -0.02 and y < 1.6):
            return 0 if ear[k] and y > 1.482 else 2
        if not ear[k] and z < 0.03 and y > 1.6:
            return 2
        return 1 if z > 0.05 and 1.5 < y < 1.668 else 0

    lines = {}
    for key, p in heads.items():
        across = p[rim][:, 0] - EYE[0]
        us = np.linspace(across.min(), across.max(), 15)
        mouth = p[lips][:, 0].max()
        xs = np.linspace(0, mouth, 12)
        lines[key] = {
            "from": us[0],
            "to": us[-1],
            "upper": edge(p, rim, EYE[0], True, us) - EYE[1],
            "lower": edge(p, rim, EYE[0], False, us) - EYE[1],
            "mouth": mouth,
            "line": (edge(p, lips_front, 0, True, xs) + edge(p, lips_front, 0, False, xs)) / 2,
            "lipUp": edge(p, lips, 0, True, xs),
            "lipLow": edge(p, lips, 0, False, xs),
        }
        lines[key] = {k: np.round(x, 5).tolist() for k, x in lines[key].items()}

    def pack(values, dtype):
        return base64.b64encode(np.asarray(values).astype(dtype).tobytes()).decode()

    steps = {key: np.rint((p[ids] - ORIGIN) / STEP_M).astype(int) for key, p in heads.items()}
    assert max(np.abs(s).max() for s in steps.values()) < 32768
    base = steps["masc.soft"]
    return {
        "source": "MakeHuman base mesh hm08 and targets, CC0 1.0 (github.com/makehumancommunity/makehuman, avatar_sources.json)",
        "step": STEP_M,
        "origin": ORIGIN.tolist(),
        "index": pack([number[k] for t in triangles for k in t], "<u2"),
        "kind": pack([kind(k) for k in ids], "u1"),
        "base": pack(base, "<i2"),
        "offsets": {key: pack(s - base, "<i2") for key, s in steps.items()},
        "lines": lines,
    }


def main(raw, out):
    if fetch.main([raw], SOURCES) != 0:
        return 1
    with open(out, "w") as f:
        json.dump(build(raw), f, indent=1)
        f.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
