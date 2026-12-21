import hashlib
import json
import os
import shutil

import numpy as np
import pyproj
import pytest
from pyproj import Geod, Transformer
from pyproj.transformer import TransformerGroup

import frame

FIXTURE = json.load(open(os.path.join(os.path.dirname(__file__), "fixtures", "frame_points.json")))
# 6x6-pixel crops, centred on campus, of the two pinned PROJ-data grids (NRCan, OGL-Canada); values are unchanged.
GRIDS = os.path.join(os.path.dirname(__file__), "fixtures", "geoid")
CAMPUS_CENTROID = (-79.34908448547908, 43.796860141054836)
# Measured 2026-12-21 with the full pinned grids, PROJ 9.8.1; equal to the pre-N-06 EPSG transformer result.
CAMPUS_CGVD2013_MINUS_CGVD28 = -0.3828412734281841
GEOD = Geod(ellps="GRS80")
CAMPUS_LON = np.linspace(-79.3600, -79.3395, 9)
CAMPUS_LAT = np.linspace(43.7905, 43.8030, 9)
LON, LAT = (a.ravel() for a in np.meshgrid(CAMPUS_LON, CAMPUS_LAT))


def test_origin_and_crs_match_architecture():
    assert frame.BAKE_CRS == "EPSG:2952"
    assert (frame.ORIGIN_E, frame.ORIGIN_N, frame.ORIGIN_H) == (317000.0, 4850700.0, 160.0), "docs/ARCHITECTURE.md §2 fixes the world origin"
    assert FIXTURE["origin"] == [317000.0, 4850700.0, 160.0]


def test_world_axes_are_east_up_south():
    assert frame.to_world(317000.0, 4850700.0, 160.0) == (0.0, 0.0, 0.0)
    assert frame.to_world(317010.0, 4850700.0, 160.0) == (10.0, 0.0, 0.0), "east is +X"
    assert frame.to_world(317000.0, 4850700.0, 165.0) == (0.0, 5.0, 0.0), "up is +Y"
    assert frame.to_world(317000.0, 4850710.0, 160.0) == (0.0, 0.0, -10.0), "north is -Z"


def test_mtm_zone_10_central_meridian():
    e, _ = Transformer.from_crs("EPSG:4617", frame.BAKE_CRS, always_xy=True).transform(-79.5, 43.8)
    assert e == pytest.approx(304800.0, abs=0.001), "EPSG:2952 is MTM zone 10 on NAD83(CSRS): false easting 304800 m on 79.5° W"


def test_wgs84_input_gets_a_datum_shift_not_just_a_projection():
    projected_only = Transformer.from_crs("EPSG:4617", frame.BAKE_CRS, always_xy=True).transform(-79.5, 43.8)
    shift = np.hypot(*np.subtract(frame.lonlat_to_bake(-79.5, 43.8), projected_only))
    assert 0.05 < shift < 2.0, f"OSM lon/lat is WGS84; PROJ must shift it to NAD83(CSRS) (measured {shift:.3f} m)"


def test_round_trip_lonlat_bake_world_within_1mm():
    e, n = frame.lonlat_to_bake(LON, LAT)
    h = np.full_like(e, 175.0)
    e2, n2, h2 = frame.from_world(*frame.to_world(e, n, h))
    lon2, lat2 = frame.bake_to_lonlat(e2, n2)
    _, _, err = GEOD.inv(LON, LAT, lon2, lat2)
    assert np.max(err) <= 0.001, f"4326 -> 2952 -> world -> 2952 -> 4326 drifts {np.max(err) * 1000:.3f} mm"
    assert np.max(np.abs(h2 - h)) <= 0.001


def test_grid_distance_is_ground_distance_within_0_01_percent():
    e, n = frame.lonlat_to_bake(LON, LAT)
    grid = np.hypot(e - e[0], n - n[0])[1:]
    _, _, geodesic = GEOD.inv(np.full(len(LON) - 1, LON[0]), np.full(len(LAT) - 1, LAT[0]), LON[1:], LAT[1:])
    assert np.max(np.abs(grid / geodesic - 1)) < 1e-4, "ARCHITECTURE §2 claims scale error under 0.01 % on campus"


def test_float32_keeps_campus_world_coordinates_within_0_1_mm():
    x = np.linspace(-1200.0, 1200.0, 100001)
    assert np.max(np.abs(x.astype(np.float32).astype(np.float64) - x)) <= 1e-4, "ARCHITECTURE §2: no rebasing needed within 1.2 km"


@pytest.mark.parametrize("p", FIXTURE["points"], ids=lambda p: p["name"])
def test_golden_points(p):
    e, n = frame.lonlat_to_bake(p["lon"], p["lat"])
    assert e == pytest.approx(p["e"], abs=FIXTURE["tolerance_m"]) and n == pytest.approx(p["n"], abs=FIXTURE["tolerance_m"]), (
        "PROJ or the frame changed: the bake no longer lands where the fixture says"
    )


def pins(d):
    return {n: hashlib.sha256(open(os.path.join(d, n), "rb").read()).hexdigest() for n in frame.GEOID_GRIDS}


def grid_copy(tmp_path, names=frame.GEOID_GRIDS):
    for n in names:
        shutil.copy(os.path.join(GRIDS, n), tmp_path / n)
    return tmp_path


def test_cgvd28_to_cgvd2013_keeps_the_measured_campus_offset():
    h = frame.cgvd28_to_cgvd2013(GRIDS, pins(GRIDS))(*CAMPUS_CENTROID, 100.0)
    assert h - 100.0 == pytest.approx(CAMPUS_CGVD2013_MINUS_CGVD28, abs=1e-6), "the pinned grids no longer give the campus CGVD28 offset"


@pytest.mark.filterwarnings("ignore:Best transformation is not available")
def test_pinned_pipeline_is_the_operation_proj_picks_for_cgvd28():
    ops = TransformerGroup("EPSG:4617+5713", "EPSG:4617+6647")
    defs = [t.to_proj4() for t in ops.transformers] + [o.to_proj4() for o in ops.unavailable_operations]
    assert frame.CGVD28_TO_CGVD2013.format(*frame.GEOID_GRIDS) in defs, "PROJ's EPSG operation changed: re-derive CGVD28_TO_CGVD2013 and its grids"


def test_missing_grid_fails_instead_of_downloading(tmp_path):
    d = grid_copy(tmp_path, frame.GEOID_GRIDS[1:])
    with pytest.raises(FileNotFoundError, match=frame.GEOID_GRIDS[0]):
        frame.cgvd28_to_cgvd2013(d, pins(GRIDS))


def test_altered_grid_fails_its_sha256_pin(tmp_path):
    d = grid_copy(tmp_path)
    with open(d / frame.GEOID_GRIDS[1], "r+b") as f:
        f.seek(-1, os.SEEK_END)
        last = f.read(1)
        f.seek(-1, os.SEEK_END)
        f.write(bytes([last[0] ^ 1]))
    with pytest.raises(ValueError, match="sha256"):
        frame.cgvd28_to_cgvd2013(d, pins(GRIDS))


def test_unpinned_or_unexpected_grid_set_fails():
    with pytest.raises(ValueError, match="pins"):
        frame.cgvd28_to_cgvd2013(GRIDS, {**pins(GRIDS), "us_noaa_g2018u0.tif": "0" * 64})


def test_runs_offline_and_ignores_grids_on_the_proj_search_path(tmp_path):
    cache = tmp_path / "cache"
    cache.mkdir()
    shutil.copy(os.path.join(GRIDS, frame.GEOID_GRIDS[1]), cache / frame.GEOID_GRIDS[0])
    original = pyproj.datadir.get_data_dir()
    pyproj.network.set_network_enabled(True)
    pyproj.datadir.append_data_dir(str(cache))
    try:
        h = frame.cgvd28_to_cgvd2013(GRIDS, pins(GRIDS))(*CAMPUS_CENTROID, 100.0)
        assert not pyproj.network.is_network_enabled(), "PROJ may fetch grids from cdn.proj.org"
    finally:
        pyproj.network.set_network_enabled(False)
        pyproj.datadir.set_data_dir(original)
    assert h - 100.0 == pytest.approx(CAMPUS_CGVD2013_MINUS_CGVD28, abs=1e-6), "a grid from the PROJ search path or cache was used"


def test_point_outside_the_grids_raises_instead_of_a_ballpark_fallback():
    with pytest.raises(pyproj.exceptions.ProjError):
        frame.cgvd28_to_cgvd2013(GRIDS, pins(GRIDS))(-70.0, 43.8, 100.0)
