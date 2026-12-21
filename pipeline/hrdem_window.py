import json
import sys

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.windows import from_bounds

BASE = "/vsicurl/https://canelevation-dem.s3.ca-central-1.amazonaws.com/hrdem-lidar/"
BBOX = (-79.3600, 43.7905, -79.3395, 43.8030)
out_dir, project = sys.argv[1], sys.argv[2]
meta = {}
for kind in ("dtm", "dsm"):
    with rasterio.open(f"{BASE}{project}-1m-{kind}.tif") as ds:
        t = Transformer.from_crs("EPSG:4326", ds.crs, always_xy=True)
        xs, ys = zip(*[t.transform(x, y) for x in BBOX[0::2] for y in BBOX[1::2]], strict=False)
        win = from_bounds(min(xs), min(ys), max(xs), max(ys), ds.transform).round_offsets().round_lengths()
        a = ds.read(1, window=win, masked=False).astype("float32")
        nod = ds.nodata
        valid = a != nod if nod is not None else np.isfinite(a)
        np.save(f"{out_dir}/{project}_{kind}.npy", a)
        meta[kind] = {
            "crs": ds.crs.to_string(),
            "crs_wkt_name": ds.crs.to_wkt().split('"')[1],
            "res": ds.res,
            "size": [ds.width, ds.height],
            "nodata": nod,
            "dtype": ds.dtypes[0],
            "compression": str(ds.compression),
            "blocks": ds.block_shapes[0],
            "overviews": ds.overviews(1),
            "tags": ds.tags(),
            "window": [int(win.col_off), int(win.row_off), int(win.width), int(win.height)],
            "window_transform": list(ds.window_transform(win))[:6],
            "valid_frac": float(valid.mean()),
            "min": float(a[valid].min()),
            "max": float(a[valid].max()),
        }
json.dump(meta, open(f"{out_dir}/{project}_meta.json", "w"), indent=1, default=str)
for k, v in meta.items():
    print(k, {x: v[x] for x in v if x != "tags"})
    print(k, "tags", json.dumps(v["tags"])[:600])
