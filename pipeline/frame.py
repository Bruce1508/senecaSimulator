"""Bake frame and runtime world frame (docs/ARCHITECTURE.md §2).

Bake: EPSG:2952 (NAD83(CSRS) / MTM zone 10) horizontally, CGVD2013 heights, metres.
World: X = east, Y = up, Z = south, metres from the fixed campus origin.
"""

import hashlib
import os

import pyproj
from pyproj import Transformer

BAKE_CRS = "EPSG:2952"
GEOID_GRIDS = ("ca_nrc_HT2_2010v70.tif", "ca_nrc_CGG2013n83.tif")
# PROJ's operation for EPSG:4617+5713 -> EPSG:4617+6647 (CGVD28 -> CGVD2013), with each grid as a path so no search path, cache or CDN is consulted.
CGVD28_TO_CGVD2013 = (
    "+proj=pipeline +step +proj=axisswap +order=2,1 +step +proj=unitconvert +xy_in=deg +xy_out=rad"
    " +step +proj=vgridshift +grids={0} +multiplier=1 +step +inv +proj=vgridshift +grids={1} +multiplier=1"
    " +step +proj=unitconvert +xy_in=rad +xy_out=deg +step +proj=axisswap +order=2,1"
)
ORIGIN_E, ORIGIN_N, ORIGIN_H = 317000.0, 4850700.0, 160.0

lonlat_to_bake = Transformer.from_crs("EPSG:4326", BAKE_CRS, always_xy=True).transform
bake_to_lonlat = Transformer.from_crs(BAKE_CRS, "EPSG:4326", always_xy=True).transform


def to_world(e, n, h):
    """EPSG:2952 easting, northing and CGVD2013 height to world (x, y, z)."""
    return e - ORIGIN_E, h - ORIGIN_H, -(n - ORIGIN_N)


def from_world(x, y, z):
    """World (x, y, z) to EPSG:2952 easting, northing and CGVD2013 height."""
    return x + ORIGIN_E, -z + ORIGIN_N, y + ORIGIN_H


def cgvd28_to_cgvd2013(grid_dir, pins):
    """Return height(lon, lat, h_cgvd28) -> CGVD2013 height, on NAD83(CSRS), using only the grids in grid_dir whose sha256 match pins.

    PROJ network access is disabled. A missing, altered or unpinned grid raises; a point outside the grids raises instead of falling back.
    """
    pyproj.network.set_network_enabled(False)
    if set(pins) != set(GEOID_GRIDS):
        raise ValueError(f"geoid grid pins {sorted(pins)} != {sorted(GEOID_GRIDS)}")
    paths = [os.path.abspath(os.path.join(grid_dir, name)) for name in GEOID_GRIDS]
    for name, path in zip(GEOID_GRIDS, paths, strict=True):
        if not os.path.isfile(path):
            raise FileNotFoundError(f"geoid grid {path} is missing: run make fetch")
        with open(path, "rb") as f:
            digest = hashlib.file_digest(f, "sha256").hexdigest()
        if digest != pins[name]:
            raise ValueError(f"geoid grid {path} has sha256 {digest}, pinned {pins[name]}")
    t = Transformer.from_pipeline(CGVD28_TO_CGVD2013.format(*paths))
    return lambda lon, lat, h: t.transform(lat, lon, h, errcheck=True)[2]
