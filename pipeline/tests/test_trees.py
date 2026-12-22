import numpy as np
import pytest
import shapely
from test_buildings import AREA, E0, FOOT, N0, lidar

import frame
import terrain
import trees

OPEN = (E0 + 30, N0 + 30)
IN_SITE = (E0 - 30, N0 - 40)
SITE = shapely.box(E0 - 45, N0 - 48, E0 - 15, N0 - 30)
# A flat raised roof OSM does not map: its rough edge pixels are canopy-like peaks at the roof's height.
SHED = shapely.box(E0 + 25, N0 - 40, E0 + 35, N0 - 30)


def forest():
    """test_buildings' lidar plus a 9 m crown in the open, one in the site, and an unmapped 6 m shed."""
    dtm, dsm, T, (e, n) = lidar()
    for ce, cn in (OPEN, IN_SITE):
        dsm = np.maximum(dsm, dtm + 9.0 * np.exp(-((e - ce) ** 2 + (n - cn) ** 2) / 2.5**2))
    return dtm, np.where(shapely.contains_xy(SHED, e, n), dtm + 6.0, dsm), T


def test_detect_keeps_the_open_crown_only():
    dtm, dsm, T = forest()
    e, n, base, h = trees.detect(dtm, dsm, T, AREA, FOOT, SITE)
    assert len(e) == 1, f"one peak per crown; the site crown, the footprint and the shed's edge are dropped: {np.c_[e, n]}"
    assert np.hypot(e[0] - OPEN[0], n[0] - OPEN[1]) < 1.0
    assert h[0] == pytest.approx(9.0, abs=0.5)
    assert base[0] == pytest.approx(170 + 0.03 * (e[0] - E0) + 0.02 * (n[0] - N0), abs=0.05), "the base is the DTM at the peak"


def test_a_flat_unmapped_roof_is_not_a_tree(monkeypatch):
    dtm, dsm, T = forest()
    monkeypatch.setattr(trees, "ROOF_GAP_M", 0.0)
    e, n, _, _ = trees.detect(dtm, dsm, T, AREA, FOOT, SITE)
    assert shapely.contains_xy(SHED.buffer(1.0), e, n).sum() > 0, "without the roof-gap rule the shed's edge gives peaks"


def test_check_fails_for_a_tree_in_a_footprint_the_site_outside_or_off_the_terrain(tmp_path):
    dtm, dsm, T = forest()
    tpos, ttri = terrain.lattice_mesh(dtm, T, None, AREA)
    trees.write(tmp_path / "trees.bin", *trees.detect(dtm, dsm, T, AREA, FOOT, SITE))
    t = trees.read(tmp_path / "trees.bin")
    ok = trees.check(t, AREA, FOOT, SITE, tpos, ttri)
    assert ok["placement"]["pass"] and ok["ground"]["pass"], ok
    for (e, n), key in (((E0, N0 + 10), "in_footprints"), (IN_SITE, "in_construction"), ((E0 + 80, N0), "outside_slice")):
        moved = t.copy()
        x, _, z = frame.to_world(e, n, 0.0)
        moved[0, [0, 2]] = x, z
        r = trees.check(moved, AREA, FOOT, SITE, tpos, ttri)
        assert r["placement"][key] == 1 and not r["placement"]["pass"], key
    lifted = t.copy()
    lifted[:, 1] += 0.5
    assert not trees.check(lifted, AREA, FOOT, SITE, tpos, ttri)["ground"]["pass"], "a tree off the terrain fails"
    assert not trees.check(t[:0], AREA, FOOT, SITE, tpos, ttri)["placement"]["pass"], "no tree is a failure, not a pass"
