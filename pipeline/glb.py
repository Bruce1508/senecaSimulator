"""glTF 2.0 binary (GLB) with one node and one indexed triangle mesh per entry, positions only, in one buffer."""

import json
import struct

import numpy as np


def write(path, meshes, generator):
    """meshes: [(name, pos (n, 3), tri (m, 3), extras, material)]; material is (name, rgba), or None for no material (collision)."""
    materials = list(dict.fromkeys((m[4][0], tuple(m[4][1])) for m in meshes if m[4] is not None))
    doc = {"asset": {"version": "2.0", "generator": generator}, "scene": 0, "scenes": [{"nodes": list(range(len(meshes)))}], "nodes": [], "meshes": []}
    if materials:
        doc["materials"] = [
            {"name": name, "pbrMetallicRoughness": {"baseColorFactor": list(rgba), "metallicFactor": 0.0, "roughnessFactor": 1.0}} for name, rgba in materials
        ]
    doc.update(buffers=[], bufferViews=[], accessors=[])
    binary = b""
    for i, (name, pos, tri, extras, material) in enumerate(meshes):
        pos, tri = np.asarray(pos, "<f4"), np.asarray(tri, "<u4")
        for data, target in ((tri.tobytes(), 34963), (pos.tobytes(), 34962)):
            doc["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(data), "target": target})
            binary += data
        doc["accessors"] += [
            {"bufferView": 2 * i, "componentType": 5125, "count": int(tri.size), "type": "SCALAR"},
            {"bufferView": 2 * i + 1, "componentType": 5126, "count": len(pos), "type": "VEC3", "min": pos.min(0).tolist(), "max": pos.max(0).tolist()},
        ]
        prim = {"attributes": {"POSITION": 2 * i + 1}, "indices": 2 * i}
        if material is not None:
            prim["material"] = materials.index((material[0], tuple(material[1])))
        doc["meshes"].append({"name": name, "primitives": [prim]})
        doc["nodes"].append({"name": name, "mesh": i, "extras": extras})
    doc["buffers"].append({"byteLength": len(binary)})
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    binary += b"\0" * (-len(binary) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(binary)))
        f.write(struct.pack("<I4s", len(js), b"JSON") + js)
        f.write(struct.pack("<I4s", len(binary), b"BIN\0") + binary)


def read(path):
    """[(name, pos float32 (n, 3), tri uint32 (m, 3), extras)] for each node, read through the file's own accessors."""
    data = open(path, "rb").read()
    magic, version, length = struct.unpack_from("<4sII", data)
    if magic != b"glTF" or version != 2 or length != len(data):
        raise ValueError(f"{path} is not a glTF 2.0 binary")
    jlen = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20 : 20 + jlen])
    binary = data[20 + jlen + 8 :]

    def accessor(i, dtype, width):
        acc = doc["accessors"][i]
        view = doc["bufferViews"][acc["bufferView"]]
        start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        return np.frombuffer(binary, dtype, acc["count"] * width, start).reshape(-1, width)

    out = []
    for node in doc["nodes"]:
        prim = doc["meshes"][node["mesh"]]["primitives"][0]
        out.append(
            (node["name"], accessor(prim["attributes"]["POSITION"], "<f4", 3), accessor(prim["indices"], "<u4", 1).reshape(-1, 3), node.get("extras", {}))
        )
    return out
