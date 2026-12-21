import osmgeom

XML = """<osm>
<node id="1" lon="0" lat="0"/><node id="2" lon="10" lat="0"/><node id="3" lon="10" lat="10"/><node id="4" lon="0" lat="10"/>
<node id="5" lon="4" lat="4"/><node id="6" lon="6" lat="4"/><node id="7" lon="6" lat="6"/><node id="8" lon="4" lat="6"/>
<way id="10"><nd ref="1"/><nd ref="2"/><nd ref="3"/></way>
<way id="11"><nd ref="3"/><nd ref="4"/><nd ref="1"/></way>
<way id="12"><nd ref="5"/><nd ref="6"/><nd ref="7"/><nd ref="8"/><nd ref="5"/></way>
<way id="13"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="4"/><nd ref="1"/><tag k="building" v="yes"/></way>
<relation id="20"><member type="way" ref="10" role="outer"/><member type="way" ref="11" role="outer"/><member type="way" ref="12" role="inner"/>
<tag k="type" v="multipolygon"/><tag k="building" v="college"/></relation>
</osm>"""


def test_multipolygon_keeps_hole_and_joins_split_outer():
    osm = osmgeom.parse_string(XML)
    got = {i: g for i, g, _ in osmgeom.areas(osm, lambda t: "building" in t)}
    rel = got["r20"]
    assert rel.geom_type == "Polygon"
    assert len(rel.interiors) == 1
    assert abs(rel.area - (100 - 4)) < 1e-9


def test_closed_way_is_polygon_and_open_way_is_line():
    osm = osmgeom.parse_string(XML)
    assert osmgeom.way_geom(osm, "13")[0].geom_type == "Polygon"
    assert osmgeom.way_geom(osm, "10")[0].geom_type == "LineString"


def test_public_pedestrian_access_lets_foot_override_access():
    assert osmgeom.is_public_pedestrian({})
    assert osmgeom.is_public_pedestrian({"access": "permissive"})
    assert not osmgeom.is_public_pedestrian({"access": "private"})
    assert not osmgeom.is_public_pedestrian({"access": "no"})
    assert not osmgeom.is_public_pedestrian({"foot": "no"})
    assert not osmgeom.is_public_pedestrian({"access": "yes", "foot": "private"})
    assert osmgeom.is_public_pedestrian({"access": "private", "foot": "yes"}), "foot overrides access"
