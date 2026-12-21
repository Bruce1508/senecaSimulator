"""OSM XML to shapely geometry in lon/lat, keeping multipolygon holes and split rings."""

import defusedxml.ElementTree as ET
from shapely.geometry import LineString, Polygon
from shapely.ops import polygonize, unary_union


class Osm:
    def __init__(self, root):
        tags = lambda e: {t.get("k"): t.get("v") for t in e.findall("tag")}
        self.nodes = {n.get("id"): (float(n.get("lon")), float(n.get("lat")), tags(n)) for n in root.iter("node")}
        self.ways = {w.get("id"): ([nd.get("ref") for nd in w.findall("nd")], tags(w)) for w in root.iter("way")}
        self.rels = {r.get("id"): ([(m.get("type"), m.get("ref"), m.get("role")) for m in r.findall("member")], tags(r)) for r in root.iter("relation")}
        self.way_ts = {w.get("id"): (w.get("timestamp"), w.get("version")) for w in root.iter("way")}


def load(path):
    return Osm(ET.parse(path).getroot())


def parse_string(text):
    return Osm(ET.fromstring(text))


def coords(osm, wid):
    return [osm.nodes[r][:2] for r in osm.ways[wid][0] if r in osm.nodes]


def way_geom(osm, wid):
    refs, tags = osm.ways[wid]
    pts = coords(osm, wid)
    if len(pts) >= 4 and refs[0] == refs[-1]:
        return Polygon(pts), tags
    return (LineString(pts) if len(pts) >= 2 else None), tags


def _rings(osm, wids):
    lines = [LineString(c) for c in (coords(osm, w) for w in wids if w in osm.ways) if len(c) >= 2]
    return list(polygonize(unary_union(lines))) if lines else []


def relation_geom(osm, rid):
    members, tags = osm.rels[rid]
    outer = _rings(osm, [ref for kind, ref, role in members if kind == "way" and role in ("outer", "")])
    inner = _rings(osm, [ref for kind, ref, role in members if kind == "way" and role == "inner"])
    polys = []
    for o in outer:
        holes = [i for i in inner if o.contains(i.representative_point())]
        polys.append(o.difference(unary_union(holes)) if holes else o)
    return (unary_union(polys) if polys else None), tags


def areas(osm, pred):
    """Yield (id, lon/lat geometry, tags) for closed ways and multipolygon relations whose tags match pred."""
    for wid, (_, tags) in osm.ways.items():
        if pred(tags):
            g, _ = way_geom(osm, wid)
            if isinstance(g, Polygon) and g.is_valid and g.area > 0:
                yield wid, g, tags
    for rid, (_, tags) in osm.rels.items():
        if tags.get("type") in ("multipolygon", "building") and pred(tags):
            g, _ = relation_geom(osm, rid)
            if g is not None and not g.is_empty:
                yield "r" + rid, g, tags


NO_ACCESS = {"private", "no"}


def is_public_pedestrian(tags):
    """Open to the public on foot. `foot` overrides `access` when present (OSM access precedence)."""
    return tags.get("foot", tags.get("access")) not in NO_ACCESS
