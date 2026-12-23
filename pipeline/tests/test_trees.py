import numpy as np
import pytest
import shapely
from test_buildings import AREA, E0, FOOT, N0, lidar

import frame
import instances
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
    e, n, h, radius = trees.detect(dtm, dsm, T, AREA, FOOT, SITE)
    assert len(e) == 1, f"one peak per crown; the site crown, the footprint and the shed's edge are dropped: {np.c_[e, n]}"
    assert np.hypot(e[0] - OPEN[0], n[0] - OPEN[1]) < 1.0
    assert h[0] == pytest.approx(9.0, abs=0.5)
    assert radius[0] == pytest.approx(2.5 * np.sqrt(np.log(1 / trees.CROWN_FRAC)), abs=0.4), "the radius where the crown falls to CROWN_FRAC of its height"


def test_a_flat_unmapped_roof_is_not_a_tree(monkeypatch):
    dtm, dsm, T = forest()
    monkeypatch.setattr(trees, "ROOF_GAP_M", 0.0)
    e, n, _, _ = trees.detect(dtm, dsm, T, AREA, FOOT, SITE)
    assert shapely.contains_xy(SHED.buffer(1.0), e, n).sum() > 0, "without the roof-gap rule the shed's edge gives peaks"


def test_the_lidar_ramp_up_to_a_mapped_roof_is_not_a_tree():
    """The roof stands 1 m past the footprint and the 1 m grid smears its edge into a ramp that ends 4 m out, past the building buffer."""
    dtm, dsm, T, (e, n) = lidar()
    out = shapely.distance(FOOT, shapely.points(e, n))
    ramp = np.where(out > 0, dtm + 15.0 * np.clip((4.0 - out) / 3.0, 0, 1), dsm)
    crown = dtm + 9.0 * np.exp(-((e - OPEN[0]) ** 2 + (n - OPEN[1]) ** 2) / 2.5**2)
    te, tn, *_ = trees.detect(dtm, np.maximum(ramp, crown), T, AREA, FOOT, SITE)
    assert len(te) == 1, f"a peak must be the highest lidar pixel around it, roofs included, not the highest one left after masking them: {np.c_[te, tn]}"


def test_the_smeared_top_of_a_retaining_wall_is_not_a_tree():
    """A terrace 6 m above the lot: the DTM slopes up to it over 4 m where the DSM steps, so DSM - DTM is high along the wall with nothing growing there."""
    dtm, _, T, (e, n) = lidar()
    west = E0 - 28 - e
    level = dtm
    dtm = level + 6.0 * np.clip((west + 4.0) / 4.0, 0, 1)
    rail = np.where(np.abs(west + 3.5) < 0.6, 0.6 + 0.4 * np.sin(n), 0)
    dsm = np.where(west > -4.0, level + 6.0 + rail, dtm)
    crown = dtm + 9.0 * np.exp(-((e - OPEN[0]) ** 2 + (n - OPEN[1]) ** 2) / 2.5**2)
    te, tn, *_ = trees.detect(dtm, np.maximum(dsm, crown), T, AREA, FOOT, SITE)
    assert len(te) == 1, f"a crown must rise above the highest ground around it, not only above the slope the lidar draws at a wall: {np.c_[te, tn]}"


def test_check_fails_for_a_tree_in_a_footprint_the_site_outside_or_off_the_terrain(tmp_path):
    dtm, dsm, T = forest()
    tpos, ttri = terrain.lattice_mesh(dtm, T, None, AREA)
    e, n, h, radius = trees.detect(dtm, dsm, T, AREA, FOOT, SITE)
    x, _, z = frame.to_world(e, n, 0.0)
    instances.write(tmp_path / "trees.bin", x, terrain.surface(tpos, ttri, x, z)[1], z, h, radius, np.zeros(len(x)))
    t = instances.read(tmp_path / "trees.bin")
    ok = trees.check(t, AREA, FOOT, SITE, tpos, ttri)
    assert ok["placement"]["pass"] and ok["ground"]["pass"], ok
    for (e, n), key in (((E0, N0 + 10), "in_footprints"), (IN_SITE, "in_site"), ((E0 + 80, N0), "outside_slice")):
        moved = t.copy()
        x, _, z = frame.to_world(e, n, 0.0)
        moved[0, [0, 2]] = x, z
        r = trees.check(moved, AREA, FOOT, SITE, tpos, ttri)
        assert r["placement"][key] == 1 and not r["placement"]["pass"], key
    moved = t.copy()
    x, _, z = frame.to_world(*IN_SITE, 0.0)
    moved[0, [0, 2]] = x, z
    assert trees.check(moved, AREA, FOOT, SITE, tpos, ttri, kept=shapely.MultiPoint([(x, z)]))["placement"]["pass"], "a surveyed tree the site kept is named"
    lifted = t.copy()
    lifted[:, 1] += 0.5
    assert not trees.check(lifted, AREA, FOOT, SITE, tpos, ttri)["ground"]["pass"], "a tree off the terrain fails"
    assert not trees.check(t[:0], AREA, FOOT, SITE, tpos, ttri)["placement"]["pass"], "no tree is a failure, not a pass"


def test_a_trunk_over_paving_stands_on_the_nearest_planted_ground():
    walk, lawn = shapely.box(0, 0, 10, 4), shapely.box(0, 4, 10, 20)
    x, z, keep, moved = trees.plant(np.array([5.0, 5.0, 5.0]), np.array([3.0, 1.0, 10.0]), walk, lawn)
    assert moved == 1 and np.allclose(np.c_[x, z], [[5, 4 + trees.TRUNK_M], [5, 1], [5, 10]]), "only a peak within SNAP_M of planted ground moves"
    assert keep.tolist() == [True, False, True], "a peak over paving with no planted ground near is a canopy or a lamp"


def test_check_fails_for_a_trunk_on_paving_or_at_an_entrance():
    dtm, _, T = forest()
    tpos, ttri = terrain.lattice_mesh(dtm, T, None, AREA)
    x, _, z = frame.to_world(*OPEN, 0.0)
    t = np.array([[x, terrain.surface(tpos, ttri, np.array([x]), np.array([z]))[1][0], z, 9.0, 2.0]], "<f4")
    access = lambda paved, door: trees.check(t, AREA, FOOT, SITE, tpos, ttri, paved, shapely.MultiPoint([door]))["access"]
    assert access(shapely.box(x + 1, z, x + 5, z + 5), (x + 3, z))["pass"]
    assert access(shapely.box(x - 1, z - 1, x + 5, z + 5), (x + 3, z)) == access(shapely.Polygon(), (x + 3, z)) | {"on_paving": 1, "pass": False}
    assert not access(shapely.Polygon(), (x + 1, z))["pass"], "a trunk 1 m from an entrance blocks it"


def test_the_survey_names_known_kinds_and_every_tree_becomes_a_solid_trunk():
    rows = trees.json.load(open(trees.SURVEY))["trees"]
    assert len(rows) > 200 and {t["kind"] for t in rows} <= set(trees.KINDS), "a kind the runtime has no model for"
    at = np.array([t["at"] for t in rows])
    gap = np.hypot(*(at[:, None] - at[None]).transpose(2, 0, 1)) + np.eye(len(at)) * 9
    assert gap.min() > 0.8, f"two trees in one place: {at[np.unravel_index(gap.argmin(), gap.shape)[0]]}"
    pos, tri = trees.solids(np.array([0.0, 5.0]), np.array([0.0, 5.0]), np.array([4.0, 14.0]), np.array([1.0, 2.0]))
    assert pos[:, 1].min() < 1.0 and pos[:, 1].max() > 3.7, "a trunk is rooted in the ground and taller than the player"
    wide = [np.ptp(pos[np.hypot(pos[:, 0] - c, pos[:, 2] - c) < 2][:, 0]) for c in (0, 5)]
    assert wide[0] < wide[1] and len(tri), "a taller tree has a thicker trunk"
