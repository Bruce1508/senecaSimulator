import json
import struct

import numpy as np
import pytest

import glb

POS = np.array([[-70.0, 8.0, -34.5], [118.215, 8.5, -34.5], [118.215, 23.123, 214.7], [-70.0, 9.0, 214.7]])
TRI = np.array([[0, 2, 1], [0, 3, 2]])
NORMAL = np.array([[0.0, 1, 0], [0.6, 0.8, 0], [1, 0, 0], [0, 0.6, -0.8]])


def test_a_quantized_mesh_keeps_its_vertices_its_normals_and_its_texture_scale(tmp_path):
    attrs = {"normal": NORMAL, "uv": POS[:, [0, 2]], "colour": np.array([[1, 1, 1, 0.5]] * 4)}
    look = {"texture": "t", "mask": "a", "tile": 2.0, "blend": True}
    glb.write(tmp_path / "q.glb", [("n", POS, TRI, {"k": 1}, ("m", [1, 1, 1, 1], look), attrs)], "test", textures={"t": b"png", "a": b"kinds"}, quantize=True)
    ((name, pos, tri, extras),) = glb.read(tmp_path / "q.glb")
    assert name == "n" and extras == {"k": 1} and np.array_equal(tri, TRI)
    assert np.abs(pos - POS).max() < 1e-6, "vertices on the grid come back exactly"
    data = (tmp_path / "q.glb").read_bytes()
    size = struct.unpack("<I", data[12:16])[0]
    doc, binary = json.loads(data[20 : 20 + size]), data[28 + size :]
    accessor = lambda key: doc["accessors"][doc["meshes"][0]["primitives"][0]["attributes"][key]]
    start = doc["bufferViews"][accessor("NORMAL")["bufferView"]]["byteOffset"]
    stored = np.frombuffer(binary, "i1", 16, start).reshape(4, 4)[:, :3] / np.array(doc["nodes"][0]["scale"])
    seen = stored / np.linalg.norm(stored, axis=1)[:, None]
    assert (seen * NORMAL).sum(1).min() > 0.99, "a renderer divides normals by the node's scale: they must come out as given"
    texture = doc["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["extensions"]["KHR_texture_transform"]
    assert texture["scale"][0] * 2.0 == pytest.approx(glb.UV_GRID_M) and doc["materials"][0]["alphaMode"] == "BLEND"
    assert doc["extensionsRequired"] == ["KHR_mesh_quantization"]
    mask = doc["materials"][0]["occlusionTexture"]
    assert doc["images"][mask["index"]]["name"] == "a" and mask["strength"] == 0, "the mask is for our shader: another renderer must not darken by it"
    assert mask["extensions"] == doc["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["extensions"], "both textures lie on the same ground"


def test_weld_keeps_every_triangle_and_stores_each_position_once():
    pos = np.array([[0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 0], [1, 0, 1], [0, 0, 1]], "<f4")
    tri = np.array([[0, 1, 2], [3, 4, 5]], "<u4")
    once, welded = glb.weld(pos, tri)
    assert len(once) == 4 and np.array_equal(once[welded], pos[tri]), "same corners in the same order: checks and collision slice by triangle"


def test_a_mesh_too_large_for_the_grid_is_refused(tmp_path):
    with pytest.raises(ValueError, match="leaves the uint16 range"):
        glb.write(tmp_path / "q.glb", [("n", POS * 3, TRI, {}, None)], "test", quantize=True)
