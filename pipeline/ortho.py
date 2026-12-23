"""The City of Toronto's orthophoto as one PNG in the world plan (x right, z down), from the map service's cached tiles.

python -I ortho.py <service> <level> <x0> <z0> <x1> <z1> <metres per pixel> <out.png>
"""

import concurrent.futures
import os
import sys
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np
from pyproj import Transformer
from rasterio.io import MemoryFile

import fetch
import frame
import glb

SERVICES = "https://gis.toronto.ca/arcgis/rest/services/basemap"
HALF_WORLD_M, TILE_PX = 20037508.342787, 256


def tile(url):
    """A tile's (3, 256, 256) RGB pixels; the last of three failures is raised."""
    for tries_left in (2, 1, 0):
        try:
            with (
                urllib.request.urlopen(urllib.request.Request(url, headers=fetch.UA), timeout=60) as r,
                MemoryFile(r.read()) as f,
                f.open(driver="JPEG") as image,
            ):
                pixels = image.read()
                break
        except OSError:
            if not tries_left:
                raise
    if pixels.shape != (3, TILE_PX, TILE_PX) or pixels.dtype != np.uint8:
        raise ValueError(f"{url} is not a {TILE_PX} px RGB tile: {pixels.shape} {pixels.dtype}")
    return pixels


def main(service, level, x0, z0, x1, z1, res, out):
    level, x0, z0, x1, z1, res = int(level), *map(float, (x0, z0, x1, z1, res))
    nx, nz = round((x1 - x0) / res), round((z1 - z0) / res)
    x, z = np.meshgrid(x0 + (np.arange(nx) + 0.5) * res, z0 + (np.arange(nz) + 0.5) * res)
    e, n, _ = frame.from_world(x.ravel(), 0.0, z.ravel())
    east, north = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True).transform(*frame.bake_to_lonlat(e, n))
    pitch = 2 * HALF_WORLD_M / TILE_PX / 2**level
    px, py = np.floor((HALF_WORLD_M + east) / pitch).astype(int), np.floor((HALF_WORLD_M - north) / pitch).astype(int)
    c0, r0 = px.min() // TILE_PX, py.min() // TILE_PX
    cells = [(r, c) for r in range(r0, py.max() // TILE_PX + 1) for c in range(c0, px.max() // TILE_PX + 1)]
    mosaic = np.zeros(((cells[-1][0] - r0 + 1) * TILE_PX, (cells[-1][1] - c0 + 1) * TILE_PX, 3), np.uint8)
    with concurrent.futures.ThreadPoolExecutor(12) as pool:
        images = pool.map(tile, [f"{SERVICES}/{service}/MapServer/tile/{level}/{r}/{c}" for r, c in cells])
        for (r, c), image in zip(cells, images, strict=True):
            mosaic[(r - r0) * TILE_PX :, (c - c0) * TILE_PX :][:TILE_PX, :TILE_PX] = image.transpose(1, 2, 0)
    with open(out + ".part", "wb") as f:
        f.write(glb.png(mosaic[py - r0 * TILE_PX, px - c0 * TILE_PX].reshape(nz, nx, 3)))
    os.replace(out + ".part", out)


if __name__ == "__main__":
    main(*sys.argv[1:])
