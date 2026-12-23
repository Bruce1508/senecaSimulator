import json
from types import SimpleNamespace

import numpy as np
import pytest
import shapely
from test_ground import AREA, terrain_mesh
from test_ground import LAYOUT as GROUND

import glb
import ground
import props
import props_models

LAYOUT = GROUND | {"area": shapely.get_coordinates(AREA).tolist(), "walk": {"line": [[-2, 10.2], [32, 10.2]]}}
OSM = SimpleNamespace(ways={}, nodes={}, relations={})
FAR = shapely.Point(-500, -500)
STEP_M, RADIUS_M = 0.35, 0.3


def record(id, model, x, z, yaw=20, **more):
    return {"id": id, "model": model, "at": [x, z], "yaw_deg": yaw, "evidence": ["ortho2025"], "confidence": "observed", **more}


OBJECTS = [
    record("car", "sedan", 4, 15, colour="#8a1f24"),
    record("bin", "bin_litter", 9, 3),
    record("lamp", "lamp_flat", 16, 3),
    record("boulder", "boulder_large", 25, 17),
    record("bench", "bench_slat", 11, 17),
]
RAIL = {"id": "rail", "model": "handrail", "line": [[20.3, 11.8], [17.3, 11.8]], "heights": [0.92], "evidence": ["tour"], "confidence": "observed"}


@pytest.fixture
def stand():
    return props.Stand(LAYOUT, AREA, *terrain_mesh(), OSM)


@pytest.fixture
def bake(tmp_path, stand):
    def run(objects=OBJECTS, lines=(RAIL,), move=(0, 0, 0), off=0.0, footprints=FAR, walk=FAR, entrances=FAR, trunks=FAR, budget=props.BUDGET):
        """The checks on props.glb: of these objects, or with every mesh moved after it was placed, or with the file off from what was placed."""
        placed = props.things({"objects": list(objects), "lines": list(lines)}, stand)
        for t in placed:
            t.at = t.at + move
        path = tmp_path / "props.glb"
        rows, expected = props.write(path, placed, {}, budget)
        expected = {n: e + off for n, e in expected.items()}
        return props.check(path, placed, rows, expected, stand, AREA, footprints, walk, entrances, trunks, RADIUS_M, budget)

    return run


def test_an_instanced_model_comes_back_turned_and_placed(tmp_path):
    pos, tri = np.array([[0, 0, 0], [2.0, 0, 0], [0, 1, 0], [0, 0, 3]]), np.array([[0, 1, 2], [0, 2, 3]])
    turns = [props_models.turn(0), props_models.turn(90), props_models.turn(200)]
    at = np.array([[1.0, 2, 3], [-40.5, 0, 7], [100, 9, 200.25]])
    each = {"translation": at, "rotation": np.array([props.quaternion(r) for r in turns])}
    attrs = {"normal": np.tile([0.0, 1, 0], (4, 1)), "instances": each}
    glb.write(tmp_path / "i.glb", [("n", pos, tri, {}, ("m", [1, 1, 1, 1]), attrs)], "test", quantize=True)
    ((_, got, faces, _),) = glb.read(tmp_path / "i.glb")
    assert np.abs(got - np.concatenate([pos @ r.T + t for r, t in zip(turns, at, strict=True)])).max() < 1e-4
    assert np.array_equal(faces, np.concatenate([tri + 4 * k for k in range(3)])), "each instance keeps its own triangles"
    with pytest.raises(ValueError, match="need a quantized file"):
        glb.write(tmp_path / "i.glb", [("n", pos, tri, {}, ("m", [1, 1, 1, 1]), attrs)], "test")


def test_the_checks_pass_on_objects_that_stand_right(bake):
    good = bake()
    assert all(c["pass"] for c in good.values()), good
    assert good["placed"]["objects"] > len(OBJECTS) + 1 + 4, "the car's wheels and the rail's posts are placed too"


@pytest.mark.parametrize(("name", "wrong"), [
    ("placed", {"off": 0.02}),
    ("placed", {"off": float("nan")}),
    ("placed", {"objects": [record("bin", "bin_litter", 9, 3), record("bin", "bin_litter", 12, 3)]}),
    ("ground", {"move": (0, 0.05, 0)}),
    ("ground", {"move": (0, -0.05, 0)}),
    ("slice", {"objects": [record("bin", "bin_litter", 29.9, 3)]}),
    ("buildings", {"footprints": shapely.box(8, 2, 9, 3)}),
    ("walk_line", {"walk": shapely.LineString([(9.7, 0), (9.7, 9)])}),
    ("entrances", {"entrances": shapely.Point(10.5, 3)}),
    ("trunks", {"trunks": shapely.Point(4, 15)}),
    ("overlap", {"objects": [*OBJECTS, record("bin-2", "bin_litter", 9.3, 3)]}),
    ("evidence", {"objects": [record("bin", "bin_litter", 9, 3) | {"evidence": []}]}),
    ("evidence", {"objects": [record("bin", "bin_litter", 9, 3) | {"confidence": "certain"}]}),
    ("budget", {"budget": props.BUDGET | {"bytes": 1000}}),
])  # fmt: skip
def test_each_check_fails_on_the_mistake_it_is_for(bake, name, wrong):
    assert not bake(**wrong)[name]["pass"], f"{name} passed with {wrong}"


def test_a_car_on_a_slope_leans_with_it_and_a_lamp_stands_plumb(stand):
    car, lamp = (props.Thing(record("t", m, 4, 15, yaw=0), stand) for m in ("sedan", "lamp_flat"))
    assert car.turn[1, 0] == pytest.approx(0.02, abs=1e-3), "the ground rises 2 % east, and so does the car"
    assert np.allclose(lamp.turn[:, 1], [0, 1, 0])


def test_handrails_follow_the_stairs_and_not_the_ground_under_them(stand):
    g = ground.Ground(*terrain_mesh(), AREA)
    x, z = np.linspace(17.8, 19.9, 12), np.full(12, 13.0)
    assert (stand(x, z) >= g.height(x, z) + ground.LIFT_M - 1e-9).all() and (stand(x, z) > g.height(x, z) + 0.05).any()


def test_solids_are_closed_face_out_and_leave_out_what_a_player_steps_over(stand):
    layout = {"objects": OBJECTS, "lines": [RAIL]}
    pos, tri = props.solids(props.obstacles(LAYOUT, layout, AREA, *terrain_mesh(), OSM, STEP_M))
    corner = np.unique(np.round(pos, 4), axis=0, return_inverse=True)[1].reshape(-1)[tri]
    edges = np.concatenate([corner[:, [0, 1]], corner[:, [1, 2]], corner[:, [2, 0]]])
    way, back = ({tuple(e) for e in k} for k in (edges, edges[:, ::-1]))
    assert way == back, "every edge is shared by two triangles that agree on which side is out"
    p = pos[tri].astype("float64")
    assert (p[:, 0] * np.cross(p[:, 1], p[:, 2])).sum() / 6 > 0, "faces point out, or the player is pushed in"
    plan = shapely.union_all(shapely.polygons(p[:, :, [0, 2]]).tolist()).buffer(0.01)
    for o in OBJECTS:
        assert plan.intersects(shapely.Point(o["at"])), f"{o['id']} stops nobody"
    stone = props.Thing(record("stone", "boulder_large", 13, 5), stand)
    tall = stone.mesh("matte")[0][:, 1].max() - stone.at[1]
    assert props.boxes(stone, 0.9 * tall) and not props.boxes(stone, tall), "a step as high as the stone goes over it"


def test_a_lathe_profile_that_runs_down_is_refused():
    """The wheels' tyres were turned inside out this way, and the ground showed through them."""
    with pytest.raises(ValueError, match="inside out"):
        props_models.Shape().lathe("matte", [(1, 1), (1, 0)], "#000000")


@pytest.mark.parametrize("name", ["sedan", "suv"])
def test_a_car_is_closed_below_so_that_it_casts_a_whole_shadow(name):
    """Shadows are drawn from back faces 0.24 m or more above the ground; with an open body the sun shone through the cars."""
    car = props_models.build(name)
    pos, _, tri, _ = car.mesh("matte")
    p = pos[tri]
    down = (np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])[:, 1] < -1e-6) & (p[:, :, 1].min(1) > 0.24)
    floor = shapely.union_all(shapely.polygons(p[down][:, :, [0, 2]]).tolist())
    body = shapely.convex_hull(shapely.MultiPoint(car.mesh("body")[0][:, [0, 2]]))
    assert floor.area > 0.85 * body.area, "the floor of the body is missing, too small or too low"


def test_every_model_stands_on_its_origin_and_every_record_names_one():
    layout = json.load(open(props.LAYOUT))
    used = {r["model"] for r in (*layout["objects"], *layout["lines"])}
    assert used <= set(props_models.BUILDERS) | {"handrail", "fence"}
    for name in props_models.BUILDERS:
        shape = props_models.build(name)
        for m in shape.parts:
            pos, nrm, tri, _ = shape.mesh(m)
            assert np.isfinite(pos).all() and np.allclose(np.linalg.norm(nrm, axis=1), 1, atol=1e-3), f"{name}/{m}: a normal has no length"
            assert tri.max() < len(pos), name
