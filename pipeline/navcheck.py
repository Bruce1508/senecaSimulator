"""Stage 8, navcheck: Recast on the baked collision.glb with the player from agent.json, scored by navscene.check_path.

build:   python -I navcheck.py build <campus.osm> <crossval.json> <agent.json> <hrdem_dir> <collision.glb> <scene.json>
         node experiments/navmesh_check.mjs <scene.json> <collision.glb> <paths.json>
check:   python -I navcheck.py check <scene.json> <paths.json> <campus.osm> <crossval.json> <hrdem_dir> <collision.glb> <agent.json> <out.json>
fixture: python -I navcheck.py fixture <campus.osm> <crossval.json> <hrdem_dir> <out_dir>

The scene holds what Recast needs (navscene.recast_config, spawn and goal in the world frame, and their OSM node ids) and what check scores against,
in EPSG:2952: the walls buildings.glb makes solid (collision.walls) with the ground.json walls too high to step onto, and the construction sites.
Two paths are scored, and both must pass: k_cite, which goes leg by leg through the bends of ground.json's walk (the paving that carries OSM's route, traced
on the orthophoto) and must stay on the paved surfaces, and shortest, which takes any short cut the navmesh offers and so shows whether the site and the
buildings are closed. Spawn and goal are the slice's OSM nodes, moved one player radius off any wall (navscene.clear_point). The scene, the paths and
navcheck.json record the sha256 of every input; build and check refuse a collision.glb baked from other inputs (its extras, terrain.bake_inputs), and check
refuses any input that changed since build (N-04).
navcheck.json carries spawn and goal on to the manifest's gameplay block (manifest.py).
fixture clips what bake and navcheck read to the slice, so CI runs `make bake navcheck` on it without GIS downloads.
"""

import gzip
import json
import os
import sys
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
import shapely
from rasterio.transform import Affine
from shapely import wkt

import buildings
import collision
import fetch
import frame
import glb
import ground
import navscene
import osmgeom
import terrain

HRDEM = terrain.HRDEM
FIXTURE_PAD_M = 10.0
# Traced outlines that meet at a shared edge may leave a gap this narrow between them.
PAVING_SEAM_M = 0.02
FIXTURE_TAGS = {"building", "landuse", "highway", "type", "width", "foot", "access", "name", "ref", *(k for k, _ in navscene.PASSAGE_TAGS)}


def input_hashes(osm_path, crossval_path, hrdem_dir, agent_path, collision_path):
    return {**terrain.bake_inputs(osm_path, crossval_path, hrdem_dir, agent_path), "collision": fetch.sha256([collision_path])}


def baked_from(collision_path, inputs):
    """Refuse a collision.glb whose recorded bake inputs differ from these (an input changed after the bake)."""
    baked = glb.read(collision_path)[0][3].get("inputs")
    if baked != {k: v for k, v in inputs.items() if k != "collision"}:
        raise ValueError(f"stale {collision_path}: baked from other inputs {baked}; re-run make bake")


def build(osm_path, crossval_path, agent_path, hrdem_dir, collision_path, out_path):
    agent = json.load(open(agent_path))
    g = json.load(open(crossval_path))["slice"]["geometry_2952"]
    osm = osmgeom.load(osm_path)
    inputs = input_hashes(osm_path, crossval_path, hrdem_dir, agent_path, collision_path)
    baked_from(collision_path, inputs)
    area = shapely.Polygon(g["envelope"])
    layout = json.load(open(ground.LAYOUT))
    walls = ground.blocking(layout, ground.to_plan(area), agent["player"]["step_height_m"])
    to_bake = lambda c: np.stack(frame.from_world(c[:, 0], np.zeros(len(c)), c[:, 1])[:2], 1)
    solids = shapely.union(collision.walls(osm, area, agent["passage"])[0], shapely.transform(walls, to_bake))
    dtm, T, _ = terrain.load_dtm(hrdem_dir)

    def world(e, n, name):
        p = navscene.clear_point(shapely.Point(e, n), solids, agent["player"]["radius_m"], agent["acceptance"]["endpoint_error_m"])
        c, r = (int(np.floor(v)) for v in ~T @ terrain.bake_to_dtm(p.x, p.y))
        if not (0 <= r < dtm.shape[0] and 0 <= c < dtm.shape[1]):
            raise ValueError(f"{name} lies outside the HRDEM window in {hrdem_dir}")
        # Only seeds Recast's nearest-polygon search; the path is scored in plan view.
        return [float(v) for v in frame.to_world(p.x, p.y, dtm[r, c])]

    node = lambda i: world(*frame.lonlat_to_bake(*osm.nodes[i][:2]), f"OSM node {i}")
    scene = {
        "inputs": inputs,
        "recast": navscene.recast_config(agent),
        "start": node(g["start_node"]),
        "via": [world(e, n, f"walk point {i}") for i, (e, n) in enumerate(to_bake(np.array(layout["walk"]["line"])), 1)],
        "snap_m": agent["acceptance"]["endpoint_error_m"],
        "target": node(g["target_node"]),
        "nodes": {"start": g["start_node"], "target": g["target_node"]},
        "check": {"solids": solids.wkt, "construction": buildings.construction(osm).wkt, "reference_route": shapely.LineString(g["route"]).wkt},
    }
    json.dump(scene, open(out_path, "w"), indent=1)
    print(
        "navscene",
        {k: scene[k] for k in ("start", "target")},
        "recast",
        {k: scene["recast"][k] for k in ("cs", "walkableRadius", "walkableClimb", "walkableHeight")},
    )


def off_paving(path, layout, slice_area):
    """Metres of an EPSG:2952 path that run over the layout's lawns and planting beds, or outside the modelled ground."""
    paved = shapely.union_all([g for f, g in ground.paint(layout["features"], ground.modelled(layout, slice_area)) if f["kind"] not in ground.SOFT])
    return float(shapely.difference(ground.to_plan(path), paved.buffer(PAVING_SEAM_M)).length)


def check(scene_path, paths_path, osm_path, crossval_path, hrdem_dir, collision_path, agent_path, out_path):
    agent = json.load(open(agent_path))
    s, p = json.load(open(scene_path)), json.load(open(paths_path))
    now = input_hashes(osm_path, crossval_path, hrdem_dir, agent_path, collision_path)
    if p.get("scene_sha256") != fetch.sha256([scene_path]) or p.get("collision_sha256") != now["collision"]:
        raise ValueError(f"stale {paths_path}: not computed on {scene_path} and {collision_path}; re-run navmesh_check.mjs")
    if s["inputs"] != now:
        changed = sorted(k for k in now if s["inputs"].get(k) != now[k])
        raise ValueError(f"stale {scene_path}: {changed} changed since navcheck.py build; re-run make bake navcheck")
    plan = lambda q: frame.from_world(*q)[:2]
    c = s["check"]
    score = lambda k: navscene.check_path(
        [plan(q) for q in p[k]["path"]], plan(s["start"]), plan(s["target"]), wkt.loads(c["construction"]), wkt.loads(c["solids"]), agent, p[k]["success"]
    )
    ref = wkt.loads(c["reference_route"])
    r, shortest = score("walkways"), score("shortest")
    line = [plan(q) for q in p["walkways"]["path"]]
    slice_area = ground.to_plan(shapely.Polygon(json.load(open(crossval_path))["slice"]["geometry_2952"]["envelope"]))
    off = off_paving(shapely.LineString(line), json.load(open(ground.LAYOUT)), slice_area) if len(line) > 1 else None
    r["pass"] = r["pass"] and off == 0
    r.update(
        off_paving_m=None if off is None else round(off, 2),
        reference_route_m=round(ref.length, 2),
        ratio_to_reference=round(r["length_m"] / ref.length, 3) if r["length_m"] else None,
        navmesh_ms=round(p["navmesh_ms"]),
        polygons=p.get("polygons"),
        triangles=p["triangles"],
        recast=s["recast"],
        path_error=p["walkways"].get("error"),
        path_2952=[[round(v, 2) for v in q] for q in line],
    )
    gameplay = {"spawn": {"osm_node": s["nodes"]["start"], "position": s["start"]}, "goal": {"osm_node": s["nodes"]["target"], "position": s["target"]}}
    json.dump({"inputs": s["inputs"], "k_cite": r, "shortest": shortest, "gameplay": gameplay}, open(out_path, "w"), indent=1)
    keys = ("success", "complete", "pass", "length_m", "start_error_m", "endpoint_error_m", "construction_m", "building_m", "building_clearance_m")
    print("navcheck", {k: r[k] for k in (*keys, "off_paving_m")}, "shortest", {k: shortest[k] for k in keys})
    return 0 if r["pass"] and shortest["pass"] else 1


def fixture(osm_path, crossval_path, hrdem_dir, out_dir):
    """Clip what bake and navcheck read to the slice envelope plus FIXTURE_PAD_M; `make fixture-inputs` unpacks it as raw inputs (N-04)."""
    g = json.load(open(crossval_path))["slice"]["geometry_2952"]
    region = shapely.Polygon(g["envelope"]).buffer(FIXTURE_PAD_M)
    osm = osmgeom.load(osm_path)
    near = lambda gm: gm is not None and not gm.is_empty and buildings.from_lonlat(gm).intersects(region)
    used = lambda t: "building" in t or t.get("landuse") == "construction" or t.get("highway") in navscene.WALK
    ways = {wid for wid, (_, t) in osm.ways.items() if used(t) and near(osmgeom.way_geom(osm, wid)[0])}
    rels = {rid for rid, (_, t) in osm.rels.items() if used(t) and near(osmgeom.relation_geom(osm, rid)[0])}
    ways |= {ref for rid in rels for kind, ref, _ in osm.rels[rid][0] if kind == "way" and ref in osm.ways}
    nodes = {r for wid in ways for r in osm.ways[wid][0] if r in osm.nodes} | {g["start_node"], g["target_node"]}

    os.makedirs(f"{out_dir}/hrdem", exist_ok=True)
    root = ET.Element("osm", version="0.6", generator="navcheck.py fixture")
    for nid in sorted(nodes, key=int):
        lon, lat, _ = osm.nodes[nid]
        ET.SubElement(root, "node", id=nid, lat=repr(lat), lon=repr(lon))
    for kind, ids, table in (("way", ways, osm.ways), ("relation", rels, osm.rels)):
        for i in sorted(ids, key=int):
            members, tags = table[i]
            el = ET.SubElement(root, kind, id=i)
            for m in members:
                if kind == "way":
                    ET.SubElement(el, "nd", ref=m)
                elif m[0] == "way" and m[1] in ways:
                    ET.SubElement(el, "member", type="way", ref=m[1], role=m[2])
            for k, v in sorted(tags.items()):
                if k in FIXTURE_TAGS:
                    ET.SubElement(el, "tag", k=k, v=v)
    ET.ElementTree(root).write(f"{out_dir}/campus_slice.osm", encoding="utf-8", xml_declaration=True)

    dtm, dsm, T = buildings.load_lidar(hrdem_dir)
    x0, y0, x1, y1 = buildings.to_dtm(region).bounds
    c0, r0 = (int(np.floor(v)) for v in ~T @ (x0, y1))
    c1, r1 = (int(np.ceil(v)) for v in ~T @ (x1, y0))
    if c0 < 0 or r0 < 0 or c1 > dtm.shape[1] or r1 > dtm.shape[0]:
        raise ValueError(f"the slice region is outside the HRDEM window in {hrdem_dir}")
    meta = json.load(open(f"{hrdem_dir}/{HRDEM[2]}"))
    window = list(T @ Affine.translation(c0, r0))[:6]
    for name, grid in (("dtm", dtm), ("dsm", dsm)):
        with open(f"{out_dir}/hrdem/TRCA-GTA_2023_{name}.npy.gz", "wb") as f, gzip.GzipFile(filename="", mode="wb", fileobj=f, mtime=0) as z:
            np.save(z, grid[r0:r1, c0:c1].astype(meta[name]["dtype"]))
        meta[name] = {"crs": meta[name]["crs"], "nodata": meta[name]["nodata"], "window_transform": window}
    json.dump(meta, open(f"{out_dir}/hrdem/{HRDEM[2]}", "w"), indent=1)
    json.dump({"slice": {"geometry_2952": g}}, open(f"{out_dir}/crossval.json", "w"), indent=1)

    files = ["campus_slice.osm", "hrdem/TRCA-GTA_2023_dtm.npy.gz", "hrdem/TRCA-GTA_2023_dsm.npy.gz", f"hrdem/{HRDEM[2]}", "crossval.json"]
    manifest = {
        "made_by": "make -C pipeline navfixture (navcheck.py fixture): the slice envelope plus 10 m; make fixture-inputs unpacks it",
        "sources": {
            "osm": {"sha256": fetch.sha256([osm_path]), "licence": "ODbL 1.0, (c) OpenStreetMap contributors; this extract is also ODbL 1.0"},
            "hrdem_window": {
                "sha256": fetch.sha256([f"{hrdem_dir}/{f}" for f in HRDEM]),
                "licence": "Contains information licensed under the Open Government Licence - Canada (NRCan HRDEM, CGVD2013)",
            },
            "crossval": {"sha256": fetch.sha256([crossval_path]), "licence": "derived from the OSM and HRDEM sources above"},
        },
        "files": {f: fetch.sha256([f"{out_dir}/{f}"]) for f in files},
    }
    json.dump(manifest, open(f"{out_dir}/fixture.json", "w"), indent=1)
    print("fixture", {f: os.path.getsize(f"{out_dir}/{f}") for f in files})


if __name__ == "__main__":
    if sys.argv[1] == "build":
        build(*sys.argv[2:8])
    elif sys.argv[1] == "fixture":
        fixture(*sys.argv[2:6])
    else:
        sys.exit(check(*sys.argv[2:10]))
