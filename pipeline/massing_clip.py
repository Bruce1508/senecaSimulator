"""Clip the City of Toronto 3D Massing shapefile (read inside its zip) to the study bbox, written as GeoJSON in EPSG:3857.

Run: python -I massing_clip.py <3dmassingshapefile_YYYY_wgs84.zip> <out.geojson>
"""

import json
import sys

import pyogrio
from pyogrio import raw
from pyproj import Transformer
from shapely import from_wkb
from shapely.geometry import mapping

BBOX_LL = (-79.3600, 43.7905, -79.3395, 43.8030)
zip_path, out_path = sys.argv[1:3]
name = zip_path.rsplit("/", 1)[-1].replace("3dmassingshapefile", "3DMassingShapefile").replace("_wgs84.zip", "_WGS84.shp")
src = f"/vsizip/{zip_path}/{name}"
info = pyogrio.read_info(src)
assert info["crs"] == "EPSG:3857", info["crs"]
bbox = Transformer.from_crs(4326, 3857, always_xy=True).transform_bounds(*BBOX_LL)
meta, fids, geoms, fields = raw.read(src, bbox=tuple(bbox), return_fids=True)
feats = []
for i, g in enumerate(geoms):
    props = {n: (v.item() if hasattr(v, "item") else v) for n, v in zip(meta["fields"], (f[i] for f in fields), strict=False)}
    props["_fid"] = int(fids[i])
    feats.append({"type": "Feature", "properties": props, "geometry": mapping(from_wkb(g))})
json.dump({"type": "FeatureCollection", "crs_epsg": 3857, "source": name, "features": feats}, open(out_path, "w"))
print(json.dumps({"source_features": info["features"], "fields": list(info["fields"]), "clipped": len(feats)}))
