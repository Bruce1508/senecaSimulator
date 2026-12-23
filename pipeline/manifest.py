"""manifest.json (schema 1): the one file the browser loads, written next to the baked GLBs and validated against contracts/manifest.schema.json.

python -I manifest.py <sources.json> <agent.json> <campus.osm> <crossval.json> <hrdem_dir> <navcheck.json> <out_dir>

Lists hoarding.glb, facades.glb, ground.glb, props.glb, collision.glb and, when the bake has the surroundings, context.glb, with the trees.bin, shrubs.bin and
context_trees.bin instances (estimated; schema 1.3 names their fields and plant kinds), from out_dir with their size, sha256 and source ids (a render GLB
is checked as baked and listed as its meshopt copy of pack_report.json), the
construction fence line, the player from agent.json, the sha256 of the bake inputs (terrain.bake_inputs) and the pinned sha256 and licence of each
cited source (sources.json). The gameplay block (schema 1.1) holds the spawn and goal navcheck routed between, the carved passages and the route
acceptance of agent.json, and since schema 1.2 the arrival radius of the objective. It refuses a GLB node that records other bake inputs than this
run, a bake_report.json entry whose size or sha256 is not the GLB's, a failed bake check, a navcheck.json that failed or was computed on other inputs
or another collision.glb, a source id missing from sources.json, and a manifest the schema rejects. world_version is the sha256 of the rest of the
manifest, so a re-bake of the same inputs gives the same version.
"""

import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import jsonschema
import numpy as np
import shapely

import buildings
import collision
import frame
import glb
import instances
import navscene
import osmgeom
import terrain

SCHEMA_VERSION = "1.3.0"
# The objective "Walk to the CITE building" is reached when the player's feet come within this of the goal (docs/PRODUCT.md, plan M10).
ARRIVAL_M = 2.0
SCHEMA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "contracts", "manifest.schema.json")
# (id, role, file, its section of bake_report.json). terrain.glb is not listed: ground.glb covers it.
ASSETS = (
    ("hoarding", "render", "hoarding.glb", "hoarding"),
    ("facades", "render", "facades.glb", "facades"),
    ("ground", "render", "ground.glb", "ground"),
    ("props", "render", "props.glb", "props"),
    ("collision", "collision", "collision.glb", "collision"),
    ("trees", "instances", "trees.bin", "trees"),
    ("shrubs", "instances", "shrubs.bin", "shrubs"),
)
# The surroundings beyond the slice, left out of the bounds; a bake whose lidar window ends at the slice (the CI fixture) has none.
CONTEXT = (("context", "render", "context.glb", "context"), ("context_trees", "instances", "context_trees.bin", "context"))


def packed(out_dir, uri, sha):
    """The meshopt copy of a render GLB (pack.mjs) as the manifest lists it; refuses a copy of another file, or one changed since."""
    p = json.load(open(f"{out_dir}/pack_report.json")).get(uri)
    if p is None or p["source_sha256"] != sha:
        raise ValueError(f"stale {out_dir}/pack_report.json: it does not describe this {uri}; re-run make navcheck")
    with open(f"{out_dir}/{p['file']}", "rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != p["sha256"]:
            raise ValueError(f"stale {out_dir}/{p['file']}: not the file pack_report.json lists; re-run make navcheck")
    return {"uri": p["file"], "bytes": p["bytes"], "sha256": p["sha256"]}


def asset(out_dir, name, role, uri, stage, inputs):
    """The manifest entry of one baked file, and the world points it spans (for bounds): GLB vertices, or each plant's base and top."""
    path = f"{out_dir}/{uri}"
    with open(path, "rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    entry = {"id": name, "role": role, "uri": uri, "bytes": os.path.getsize(path), "sha256": sha}
    glb_file = uri.endswith(".glb")
    if stage["glb" if glb_file else "bin"] != {"file": uri, "bytes": entry["bytes"], "sha256": sha}:
        raise ValueError(f"stale {out_dir}/bake_report.json: its {name} entry does not describe {path}; re-run make bake")
    checks = [*stage["checks"].items(), *([("gltf_validator", stage["gltf_validator"])] if glb_file else [])]
    failed = sorted(k for k, c in checks if not c["pass"])
    if failed:
        raise ValueError(f"{path} failed its bake checks {failed}")
    if not glb_file:
        entry |= {k: list(stage[k]) for k in ("fields", "kinds")}
        if not terrain.same_inputs(stage, inputs):
            raise ValueError(f"stale {path}: baked from other inputs than this run; re-run make bake")
        t = instances.read(path)
        return entry | {"sources": stage["sources"], "estimated": stage["estimated"]}, np.concatenate([t[:, :3], t[:, :3] + t[:, 3:4] * [0, 1, 0]])
    nodes = glb.read(path)
    # props.glb is too tight for the inputs on each of its nodes: its report entry, tied to it by the sha256 above, holds them.
    stale = [node for node, *_, extras in nodes if not terrain.same_inputs(extras if "inputs" in extras else stage, inputs)]
    if stale:
        raise ValueError(f"stale {path}: nodes {stale[:3]} baked from other inputs than this run; re-run make bake")
    entry |= {"sources": stage["sources"], "estimated": any(extras.get("estimated", False) for *_, extras in nodes)}
    if role == "render":
        entry |= packed(out_dir, uri, sha)
    return entry, np.concatenate([pos for _, pos, _, _ in nodes])


def fences(osm, crossval_path, height):
    area = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    out = []
    for i, line in enumerate(shapely.get_parts(shapely.line_merge(collision.fence_line(buildings.construction(osm), area)))):
        e, n = np.asarray(line.coords).T
        x, _, z = frame.to_world(e, n, 0.0)
        polyline = [[round(float(a), 3), round(float(b), 3)] for a, b in zip(x, z, strict=True)]
        out.append({"id": f"construction_{i}", "polyline": polyline, "height_m": height, "label": "Construction site"})
    return out


def route_passed(navcheck_path, inputs):
    """navcheck.json's spawn and goal, once it is shown to be computed on these inputs and passing."""
    r = json.load(open(navcheck_path))
    if r["inputs"] != inputs:
        raise ValueError(f"stale {navcheck_path}: not computed on this run's inputs and collision.glb; re-run make navcheck")
    if not (r["k_cite"]["pass"] and r["shortest"]["pass"]):
        raise ValueError(f"{navcheck_path}: the K/CITE route fails, so the world gets no manifest")
    if "gameplay" not in r:
        raise ValueError(f"stale {navcheck_path}: written before navcheck recorded spawn and goal (no gameplay); re-run make navcheck")
    return r["gameplay"]


def gameplay(route, osm, crossval_path, agent):
    """Spawn and goal (world frame, mm), each carved passage's centreline inside its footprint (world x, z) and width, the route acceptance and the
    objective's arrival radius."""
    area = shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"])
    passages = []
    for wid, building, line in buildings.solids(osm, area, agent["passage"])[1]:
        width = navscene.passage_width(osm.ways[wid][1], agent["passage"]["default_width_m"])
        for part in shapely.get_parts(line):
            e, n = np.asarray(part.coords).T
            x, _, z = frame.to_world(e, n, 0.0)
            centreline = [[round(float(a), 3), round(float(b), 3)] for a, b in zip(x, z, strict=True)]
            passages.append({"osm_way": wid, "building": building, "centreline": centreline, "width_m": width})
    point = lambda p: {"osm_node": p["osm_node"], "position": [round(float(v), 3) for v in p["position"]]}
    acceptance = {**agent["acceptance"], "clearance_tol_m": navscene.CLEARANCE_TOL_M}
    return {"spawn": point(route["spawn"]), "goal": point(route["goal"]), "passages": passages, "acceptance": acceptance, "arrival_m": ARRIVAL_M}


def build(sources_path, agent_path, osm_path, crossval_path, hrdem_dir, navcheck_path, out_dir):
    inputs = terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path)
    report = json.load(open(f"{out_dir}/bake_report.json"))
    agent = json.load(open(agent_path))
    listed = ASSETS if "skipped" in report["context"] else ASSETS + CONTEXT
    assets, positions = zip(*(asset(out_dir, name, role, uri, report[stage], inputs) for name, role, uri, stage in listed), strict=True)
    route = route_passed(navcheck_path, {**inputs, "collision": next(a["sha256"] for a in assets if a["id"] == "collision")})
    pins = {s["id"]: s for s in json.load(open(sources_path))}
    photo = report["context"].get("ortho_sha256")
    if photo and photo != pins["toronto_orthophoto_campus"]["sha256"]:
        raise ValueError(f"context.glb was baked from another orthophoto ({photo[:12]}) than {sources_path} pins; run make fetch and make bake")
    cited = sorted({s for a in assets for s in a["sources"]})
    missing = [s for s in cited if s not in pins]
    if missing:
        raise ValueError(f"source ids {missing} are not in {sources_path}")
    sources = [{k: pins[s][k] for k in ("id", "licence", "url", "sha256") if k in pins[s]} for s in cited]
    osm = osmgeom.load(osm_path)
    return seal(
        agent["player"],
        assets,
        positions[: len(ASSETS)],
        fences(osm, crossval_path, agent["fence_height_m"]),
        inputs,
        sources,
        gameplay(route, osm, crossval_path, agent),
    )


def seal(player, assets, positions, fence_lines, inputs, sources, play=None):
    """The manifest of these assets (positions: their vertices, for bounds), with world_version, the sha256 of the rest; refuses one the schema rejects.
    play is the optional gameplay block; a world without one (the synthetic fixture) has no spawn or goal."""
    pos = np.concatenate(positions).astype("float64")
    manifest = {
        "schema": SCHEMA_VERSION,
        "frame": {"crs": frame.BAKE_CRS, "vertical": "CGVD2013", "origin": [frame.ORIGIN_E, frame.ORIGIN_N, frame.ORIGIN_H], "axes": "x=E,y=up,z=-N"},
        "agent": player,
        "bounds": {"min": (np.floor(pos.min(0) * 1000) / 1000).tolist(), "max": (np.ceil(pos.max(0) * 1000) / 1000).tolist()},
        "assets": list(assets),
        "fences": fence_lines,
        "inputs": inputs,
        "sources": sources,
    }
    if play is not None:
        manifest["gameplay"] = play
    manifest["world_version"] = hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest()[:16]
    jsonschema.validate(manifest, json.load(open(SCHEMA)))
    return manifest


def main(sources_path, agent_path, osm_path, crossval_path, hrdem_dir, navcheck_path, out_dir):
    manifest = build(sources_path, agent_path, osm_path, crossval_path, hrdem_dir, navcheck_path, out_dir)
    json.dump(manifest, open(f"{out_dir}/manifest.json", "w"), indent=1)
    print(
        "manifest",
        manifest["world_version"],
        {a["id"]: a["sha256"][:12] for a in manifest["assets"]},
        "fences",
        len(manifest["fences"]),
        "passages",
        len(manifest["gameplay"]["passages"]),
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
