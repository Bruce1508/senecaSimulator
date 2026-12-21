import json
import sys

import defusedxml.ElementTree as ET
import numpy as np
from pyproj import Transformer
from rasterio.transform import Affine
from scipy import ndimage
from shapely.geometry import Point, Polygon
from shapely.ops import transform as st

osm, lid, x, y = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4])
meta = json.load(open(f"{lid}/TRCA-GTA_2023_meta.json"))
T = Affine(*meta["dtm"]["window_transform"])
dtm = np.load(f"{lid}/TRCA-GTA_2023_dtm.npy")
dsm = np.load(f"{lid}/TRCA-GTA_2023_dsm.npy")
nd = dsm - dtm
c, r = [int(v) for v in ~T * (x, y)]
lab, _ = ndimage.label(nd > 2.5)
k = lab[r, c]
ys, xs = np.nonzero(lab == k)
print(
    "connected >2.5m region area m2",
    len(ys),
    "extent m",
    xs.max() - xs.min() + 1,
    "x",
    ys.max() - ys.min() + 1,
    "ndsm p10/p50/max",
    *np.round(np.percentile(nd[lab == k], [10, 50, 100]), 1),
)
row = nd[r, max(0, c - 80) : c + 80]
print("E-W profile every 8 m:", np.round(row[::8], 1).tolist())
back = Transformer.from_crs("EPSG:3979", "EPSG:4326", always_xy=True)
print("lon/lat", [round(v, 6) for v in back.transform(x, y)])
fwd = Transformer.from_crs("EPSG:4326", "EPSG:3979", always_xy=True).transform
root = ET.parse(osm).getroot()
nodes = {n.get("id"): (float(n.get("lon")), float(n.get("lat"))) for n in root.iter("node")}
p = Point(x, y)
for w in root.iter("way"):
    refs = [nd_.get("ref") for nd_ in w.findall("nd")]
    if len(refs) < 4 or refs[0] != refs[-1]:
        continue
    pts = [nodes[q] for q in refs if q in nodes]
    if len(pts) < 4:
        continue
    poly = st(fwd, Polygon(pts))
    if poly.is_valid and poly.distance(p) < 15:
        print("OSM way", w.get("id"), {t.get("k"): t.get("v") for t in w.findall("tag")}, "area", round(poly.area), "dist", round(poly.distance(p), 1))
