"""Bake frame and runtime world frame (docs/ARCHITECTURE.md §2).

Bake: EPSG:2952 (NAD83(CSRS) / MTM zone 10) horizontally, CGVD2013 heights, metres.
World: X = east, Y = up, Z = south, metres from the fixed campus origin.
"""

from pyproj import Transformer

BAKE_CRS = "EPSG:2952"
ORIGIN_E, ORIGIN_N, ORIGIN_H = 317000.0, 4850700.0, 160.0

lonlat_to_bake = Transformer.from_crs("EPSG:4326", BAKE_CRS, always_xy=True).transform
bake_to_lonlat = Transformer.from_crs(BAKE_CRS, "EPSG:4326", always_xy=True).transform


def to_world(e, n, h):
    """EPSG:2952 easting, northing and CGVD2013 height to world (x, y, z)."""
    return e - ORIGIN_E, h - ORIGIN_H, -(n - ORIGIN_N)


def from_world(x, y, z):
    """World (x, y, z) to EPSG:2952 easting, northing and CGVD2013 height."""
    return x + ORIGIN_E, -z + ORIGIN_N, y + ORIGIN_H
