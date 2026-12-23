"""glTF 2.0 binary (GLB) with one node and one indexed triangle mesh per entry, in one buffer: positions only, or with a 6th mesh element also NORMAL and
TEXCOORD_0 and, in the material, PBR factors and an embedded PNG (facades). Entries without them are written exactly as before.
A quantized file (ground) stores the same meshes in half the bytes: KHR_mesh_quantization integers on a fixed grid, and 16-bit indices where they fit.
A mesh with "instances" is stored once and drawn at each of them (EXT_mesh_gpu_instancing)."""

import json
import struct
import zlib

import numpy as np

# Quantized positions sit on this grid (x, y, z in metres) and texture coordinates on UV_GRID_M.
GRID_M = np.array([0.005, 0.001, 0.005])
UV_GRID_M = 0.008
# An instanced model has its own origin, so 16 bits reach 32 m on a finer grid; it is the same on every axis, because instances turn the model.
MODEL_GRID_M = 0.001
COMPONENT = {5120: "i1", 5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def png(rgb):
    """An 8-bit RGB PNG of an (h, w, 3) uint8 array: every row Up-filtered, zlib level 9, no metadata, so equal pixels always give equal bytes."""
    h, w, _ = rgb.shape
    rows = rgb.reshape(h, w * 3).astype(np.int16)
    up = rows.copy()
    up[1:] -= rows[:-1]
    data = np.concatenate([np.full((h, 1), 2, np.uint8), (up % 256).astype(np.uint8)], 1).tobytes()
    chunk = lambda kind, body: struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(data, 9)) + chunk(b"IEND", b"")


def fit(values, dtype):
    """values rounded to an integer dtype; a value outside its range is refused, never wrapped."""
    v, limit = np.rint(values), np.iinfo(dtype)
    if len(v) and (v.min() < limit.min or v.max() > limit.max):
        raise ValueError(f"a mesh leaves the {dtype} range of the quantization grid: {v.min()} to {v.max()}")
    return v.astype(dtype)


def weld(pos, tri):
    """The same triangles in the same order over each position once: for a mesh without normals, whose faces are flat anyway."""
    pos, at = np.unique(pos, axis=0, return_inverse=True)
    return pos, at.reshape(-1)[tri].astype(tri.dtype)


def write(path, meshes, generator, textures=None, quantize=False, grid_m=GRID_M):
    """meshes: [(name, pos (n, 3), tri (m, 3), extras, material[, attrs])]; material is (name, rgba[, look]), or None for no material (collision).
    attrs is {"normal": (n, 3) float32, "uv": (n, 2) float32}. look is {"metallic", "roughness", "texture"}: texture names a PNG or JPEG (bytes) in `textures`.
    look may name a second one as "mask": data for our own shader, in the occlusion slot with strength 0, which any other renderer ignores.
    attrs may also hold "colour": (n, 4) RGBA in 0-1, blended over what is behind it. With quantize, uv is in metres and look has "tile", the metres one
    texture repeat covers; grid_m is the positions' grid, which has to span the file's meshes in 65,535 steps.
    attrs may hold "instances": {"translation": (k, 3), "rotation": (k, 4) xyzw[, "colour": (k, 3)]}, in a quantized file: pos is then the model's own."""
    textures = textures or {}
    materials = list({m[4][0]: m[4] for m in meshes if m[4] is not None}.values())
    doc = {"asset": {"version": "2.0", "generator": generator}, "scene": 0, "scenes": [{"nodes": list(range(len(meshes)))}], "nodes": [], "meshes": []}
    if materials:
        doc["materials"] = [
            {"name": m[0], "pbrMetallicRoughness": {"baseColorFactor": list(m[1]), "metallicFactor": 0.0, "roughnessFactor": 1.0}} for m in materials
        ]
        used = sorted({m[2][k] for m in materials if len(m) > 2 for k in ("texture", "mask") if m[2].get(k)})
        if used:
            doc.update(
                images=[{"bufferView": None, "mimeType": "image/jpeg" if textures[t][:2] == b"\xff\xd8" else "image/png", "name": t} for t in used],
                textures=[{"source": i, "sampler": 0} for i in range(len(used))],
            )
            doc["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
        for entry, m in zip(doc["materials"], materials, strict=True):
            if len(m) > 2:
                pbr = entry["pbrMetallicRoughness"]
                pbr.update(metallicFactor=m[2].get("metallic", 0.0), roughnessFactor=m[2].get("roughness", 1.0))
                if m[2].get("texture"):
                    pbr["baseColorTexture"] = {"index": used.index(m[2]["texture"])}
                    if quantize:
                        scale = UV_GRID_M / m[2]["tile"]
                        pbr["baseColorTexture"]["extensions"] = {"KHR_texture_transform": {"scale": [scale, scale]}}
                if m[2].get("mask"):
                    entry["occlusionTexture"] = pbr["baseColorTexture"] | {"index": used.index(m[2]["mask"]), "strength": 0}
                if m[2].get("blend"):
                    entry["alphaMode"] = "BLEND"
    doc.update(buffers=[], bufferViews=[], accessors=[])
    binary = b""
    if quantize:
        doc["extensionsUsed"] = ["KHR_mesh_quantization", *(["KHR_texture_transform"] if textures else [])]
        doc["extensionsRequired"] = ["KHR_mesh_quantization"]
        # One origin for every node, so vertices two meshes share stay equal.
        placed = [np.min(m[1], 0) for m in meshes if "instances" not in (m[5] if len(m) > 5 else {})]
        origin = np.floor(np.min(placed, 0) / grid_m) * grid_m if placed else np.zeros(3)
        if len(placed) < len(meshes):
            for key in ("extensionsUsed", "extensionsRequired"):
                doc[key].append("EXT_mesh_gpu_instancing")

    def accessor(data, kind, target, stride=None, **extra):
        nonlocal binary
        view = {"buffer": 0, "byteOffset": len(binary), "byteLength": data.nbytes} | ({"target": target} if target else {})
        doc["bufferViews"].append(view | ({"byteStride": stride} if stride else {}))
        binary += data.tobytes() + b"\0" * (-data.nbytes % 4)
        code = next(c for c, t in COMPONENT.items() if data.dtype == np.dtype(t))
        count = data.size if kind == "SCALAR" else len(data)
        doc["accessors"].append({"bufferView": len(doc["bufferViews"]) - 1, "componentType": code, "count": int(count), "type": kind, **extra})
        return len(doc["accessors"]) - 1

    def padded(values, width):
        """Integer rows padded to a multiple of 4 bytes, as glTF aligns vertex attributes."""
        return np.pad(values, ((0, 0), (0, width - values.shape[1])))

    for i, (name, pos, tri, extras, material, *rest) in enumerate(meshes):
        attrs = rest[0] if rest else {}
        node = {"name": name, "mesh": i, "extras": extras}
        instances = attrs.get("instances")
        if instances and not quantize:
            raise ValueError(f"{name}: instances need a quantized file")
        step = np.full(3, MODEL_GRID_M) if instances else grid_m
        if instances:
            grid = fit(np.asarray(pos, "float64") / step, "int16")
            tri = np.asarray(tri, "<u2" if len(pos) < 65535 else "<u4")
            index = accessor(tri, "SCALAR", 34963)
            at = {"POSITION": accessor(padded(grid, 4), "VEC3", 34962, 8, min=grid.min(0).tolist(), max=grid.max(0).tolist())}
            each = {"TRANSLATION": (instances["translation"] / step, "VEC3"), "ROTATION": (instances["rotation"], "VEC4")}
            if "colour" in instances:
                each["_COLOR_0"] = (instances["colour"], "VEC3")
            each = {k: accessor(np.asarray(v, "<f4"), kind, None) for k, (v, kind) in each.items()}
            node |= {"scale": step.tolist(), "extensions": {"EXT_mesh_gpu_instancing": {"attributes": each}}}
        elif quantize:
            grid = fit((np.asarray(pos, "float64") - origin) / grid_m, "uint16")
            tri = np.asarray(tri, "<u2" if len(pos) < 65535 else "<u4")
            index = accessor(tri, "SCALAR", 34963)
            at = {"POSITION": accessor(padded(grid, 4), "VEC3", 34962, 8, min=grid.min(0).tolist(), max=grid.max(0).tolist())}
            node |= {"translation": origin.tolist(), "scale": grid_m.tolist()}
        else:
            pos, tri = np.asarray(pos, "<f4"), np.asarray(tri, "<u4")
            index = accessor(tri, "SCALAR", 34963)
            at = {"POSITION": accessor(pos, "VEC3", 34962, min=pos.min(0).tolist(), max=pos.max(0).tolist())}
        if "normal" in attrs and quantize:
            # The node's scale differs per axis, and a renderer divides normals by it.
            n = np.asarray(attrs["normal"], "float64") * step
            at["NORMAL"] = accessor(padded(fit(127 * n / np.linalg.norm(n, axis=1)[:, None], "int8"), 4), "VEC3", 34962, 4, normalized=True)
        elif "normal" in attrs:
            at["NORMAL"] = accessor(np.asarray(attrs["normal"], "<f4"), "VEC3", 34962)
        if "uv" in attrs:
            uv = fit(np.asarray(attrs["uv"]) / UV_GRID_M, "int16") if quantize else np.asarray(attrs["uv"], "<f4")
            at["TEXCOORD_0"] = accessor(uv, "VEC2", 34962)
        if "colour" in attrs:
            at["COLOR_0"] = accessor(fit(255 * np.asarray(attrs["colour"]), "uint8"), "VEC4", 34962, normalized=True)
        prim = {"attributes": at, "indices": index}
        if material is not None:
            prim["material"] = next(k for k, m in enumerate(materials) if m[0] == material[0])
        doc["meshes"].append({"name": name, "primitives": [prim]})
        doc["nodes"].append(node)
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
    """[(name, pos (n, 3), tri uint32 (m, 3), extras)] for each node, read through the file's own accessors: float32, or float64 from quantized integers.
    An instanced node gives the triangles of all its instances, one after another."""
    data = open(path, "rb").read()
    magic, version, length = struct.unpack_from("<4sII", data)
    if magic != b"glTF" or version != 2 or length != len(data):
        raise ValueError(f"{path} is not a glTF 2.0 binary")
    jlen = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20 : 20 + jlen])
    binary = data[20 + jlen + 8 :]

    def accessor(i):
        acc = doc["accessors"][i]
        view = doc["bufferViews"][acc["bufferView"]]
        dtype, width = np.dtype(COMPONENT[acc["componentType"]]), WIDTH[acc["type"]]
        start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        columns = view.get("byteStride", dtype.itemsize * width) // dtype.itemsize
        return np.frombuffer(binary, dtype, acc["count"] * columns, start).reshape(-1, columns)[:, :width]

    out = []
    for node in doc["nodes"]:
        prim = doc["meshes"][node["mesh"]]["primitives"][0]
        pos, tri = accessor(prim["attributes"]["POSITION"]), accessor(prim["indices"]).reshape(-1, 3)
        each = node.get("extensions", {}).get("EXT_mesh_gpu_instancing", {}).get("attributes")
        if each:
            q = accessor(each["ROTATION"]).astype("float64")
            u, w = q[:, None, :3], q[:, None, 3:]
            turn = pos + 2 * np.cross(u, np.cross(u, pos[None].astype("float64")) + w * pos)
            tri = (tri[None] + np.arange(len(q))[:, None, None] * len(pos)).reshape(-1, 3)
            pos = (turn + accessor(each["TRANSLATION"])[:, None]).reshape(-1, 3)
        if "scale" in node:
            pos = pos * np.array(node["scale"]) + node.get("translation", [0, 0, 0])
        out.append((node["name"], pos, tri if tri.dtype == np.dtype("<u4") else tri.astype("<u4"), node.get("extras", {})))
    return out
