"""Fetch every input listed in sources.json into <raw_dir>/, verify sha256, and write provenance.json.

Run: python -I fetch.py <raw_dir> [--refresh] [--strict]   (writes <raw_dir>/provenance.json)
Cached files are reused when present. Pinned (non-live) sources must match their sha256 or the run fails.
Live sources (OSM, City ArcGIS layers) change over time; a hash drift is reported, and fails only with --strict.
A traced source is one a committed file was drawn from by hand (ground.json): it is cited, with the sha256 of the window traced, and never fetched.
"""

import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
UA = {"User-Agent": "campus-geodata-validation/0.2"}
BBOX = "-79.3600,43.7905,-79.3395,43.8030"
ARCGIS = "https://gis.toronto.ca/arcgis/rest/services/cot_geospatial3/MapServer"


def sha256(paths):
    h = hashlib.sha256()
    for p in sorted(paths):
        with open(p, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
    return h.hexdigest()


def get(url, dest):
    tmp = dest + ".part"
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=600) as r, open(tmp, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    os.replace(tmp, dest)


def get_json(url, params):
    with urllib.request.urlopen(urllib.request.Request(url + "?" + urllib.parse.urlencode(params), headers=UA), timeout=300) as r:
        return json.load(r)


def arcgis(layer, dest):
    url = f"{ARCGIS}/{layer}/query"
    q = {"geometry": BBOX, "geometryType": "esriGeometryEnvelope", "inSR": "4326", "spatialRel": "esriSpatialRelIntersects", "outSR": "4326"}
    n = get_json(url, {**q, "returnCountOnly": "true", "f": "json"})["count"]
    feats = []
    while len(feats) < n:
        page = get_json(url, {**q, "outFields": "*", "orderByFields": "OBJECTID", "resultOffset": len(feats), "resultRecordCount": 2000, "f": "geojson"})
        if not page.get("features"):
            break
        feats += page["features"]
    unique = list({f["properties"]["OBJECTID"]: f for f in feats}.values())
    with open(dest, "w") as f:
        json.dump({"type": "FeatureCollection", "features": unique}, f)
    return None if len(unique) == n else f"server count {n}, query returned {len(feats)} ({len(unique)} unique OBJECTID)"


def outputs(src, raw):
    d = os.path.join(raw, src["dest"])
    if src["kind"] == "hrdem_window":
        return [os.path.join(d, f"{src['project']}_{k}.npy") for k in ("dtm", "dsm")]
    return [d]


def fetch(src, raw):
    dest = os.path.join(raw, src["dest"])
    os.makedirs(dest if src["kind"] == "hrdem_window" else os.path.dirname(dest), exist_ok=True)
    if src["kind"] == "http":
        get(src["url"], dest)
    elif src["kind"] == "arcgis":
        return arcgis(src["layer"], dest)
    elif src["kind"] == "hrdem_window":
        env = {**os.environ, "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif"}
        subprocess.run([sys.executable, "-I", os.path.join(HERE, "hrdem_window.py"), dest, src["project"]], check=True, env=env, stdout=subprocess.DEVNULL)
    elif src["kind"] == "ortho":
        window = [src["service"], src["level"], *src["extent"], src["m_per_px"], dest]
        subprocess.run([sys.executable, "-I", os.path.join(HERE, "ortho.py"), *map(str, window)], check=True)
    else:
        raise ValueError(src["kind"])


def main(argv, sources_path=None):
    raw = os.path.abspath(argv[0])
    refresh, strict = "--refresh" in argv, "--strict" in argv
    sources = json.load(open(sources_path or os.path.join(HERE, "sources.json")))
    records, failed = [], False
    for src in sources:
        if src["kind"] == "traced":
            continue
        files = outputs(src, raw)
        cached = all(os.path.exists(p) for p in files) and not (refresh and src["live"])
        note = None if cached else fetch(src, raw)
        digest = sha256(files)
        status = "ok" if digest == src.get("sha256") else ("unpinned" if not src.get("sha256") else ("drift" if src["live"] else "MISMATCH"))
        failed |= status == "MISMATCH" or (strict and status in ("drift", "unpinned"))
        records.append(
            {
                "id": src["id"],
                "url": src.get("url") or (f"{ARCGIS}/{src['layer']}/query" if src["kind"] == "arcgis" else src.get("project")),
                "licence": src["licence"],
                "live": src["live"],
                "cached": cached,
                "bytes": sum(os.path.getsize(p) for p in files),
                "sha256": digest,
                "pinned_sha256": src.get("sha256"),
                "status": status,
                "note": note,
                "retrieved_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(min(os.path.getmtime(p) for p in files))),
            }
        )
        print(f"{status:9} {'cached' if cached else 'fetched':7} {src['id']:22} {digest[:16]}")
    json.dump({"bbox": BBOX, "sources": records}, open(os.path.join(raw, "provenance.json"), "w"), indent=1)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
