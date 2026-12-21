import json
import os

import numpy as np
import pytest
from pyproj import Geod, Transformer

import frame

FIXTURE = json.load(open(os.path.join(os.path.dirname(__file__), "fixtures", "frame_points.json")))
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
