"""glTF 2.0 binary (GLB) with one node and one indexed triangle mesh per entry, in one buffer: positions only, or with a 6th mesh element also NORMAL and
TEXCOORD_0 and, in the material, PBR factors and an embedded PNG (facades). Entries without them are written exactly as before."""

import json
import struct

import numpy as np


def write(path, meshes, generator, textures=None):
    """meshes: [(name, pos (n, 3), tri (m, 3), extras, material[, attrs])]; material is (name, rgba[, look]), or None for no material (collision).
    attrs is {"normal": (n, 3) float32, "uv": (n, 2) float32}. look is {"metallic", "roughness", "texture"}: texture names a PNG (bytes) in `textures`."""
    textures = textures or {}
    materials = list({m[4][0]: m[4] for m in meshes if m[4] is not None}.values())
    doc = {"asset": {"version": "2.0", "generator": generator}, "scene": 0, "scenes": [{"nodes": list(range(len(meshes)))}], "nodes": [], "meshes": []}
    if materials:
        doc["materials"] = [
            {"name": m[0], "pbrMetallicRoughness": {"baseColorFactor": list(m[1]), "metallicFactor": 0.0, "roughnessFactor": 1.0}} for m in materials
        ]
        used = sorted({m[2]["texture"] for m in materials if len(m) > 2 and m[2].get("texture")})
        if used:
            doc.update(
                images=[{"bufferView": None, "mimeType": "image/png", "name": t} for t in used],
                textures=[{"source": i, "sampler": 0} for i in range(len(used))],
            )
            doc["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
        for entry, m in zip(doc["materials"], materials, strict=True):
            if len(m) > 2:
                pbr = entry["pbrMetallicRoughness"]
                pbr.update(metallicFactor=m[2].get("metallic", 0.0), roughnessFactor=m[2].get("roughness", 1.0))
                if m[2].get("texture"):
                    pbr["baseColorTexture"] = {"index": used.index(m[2]["texture"])}
    doc.update(buffers=[], bufferViews=[], accessors=[])
    binary = b""
    for i, (name, pos, tri, extras, material, *rest) in enumerate(meshes):
        pos, tri = np.asarray(pos, "<f4"), np.asarray(tri, "<u4")
        attrs = rest[0] if rest else {}
        for data, target in ((tri.tobytes(), 34963), (pos.tobytes(), 34962)):
            doc["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(data), "target": target})
            binary += data
        doc["accessors"] += [
            {"bufferView": len(doc["bufferViews"]) - 2, "componentType": 5125, "count": int(tri.size), "type": "SCALAR"},
            {
                "bufferView": len(doc["bufferViews"]) - 1,
                "componentType": 5126,
                "count": len(pos),
                "type": "VEC3",
                "min": pos.min(0).tolist(),
                "max": pos.max(0).tolist(),
            },
        ]
        prim = {"attributes": {"POSITION": len(doc["accessors"]) - 1}, "indices": len(doc["accessors"]) - 2}
        for key, semantic, kind in (("normal", "NORMAL", "VEC3"), ("uv", "TEXCOORD_0", "VEC2")):
            if key in attrs:
                data = np.asarray(attrs[key], "<f4")
                doc["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": data.nbytes, "target": 34962})
                binary += data.tobytes()
                doc["accessors"].append({"bufferView": len(doc["bufferViews"]) - 1, "componentType": 5126, "count": len(data), "type": kind})
                prim["attributes"][semantic] = len(doc["accessors"]) - 1
        if material is not None:
            prim["material"] = next(k for k, m in enumerate(materials) if m[0] == material[0])
        doc["meshes"].append({"name": name, "primitives": [prim]})
        doc["nodes"].append({"name": name, "mesh": i, "extras": extras})
    for t in doc.get("images", []):
        png = textures[t["name"]]
        doc["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(png)})
        t["bufferView"] = len(doc["bufferViews"]) - 1
        binary += png + b"\0" * (-len(png) % 4)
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
