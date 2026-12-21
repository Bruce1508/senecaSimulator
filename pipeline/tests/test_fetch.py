import hashlib
import json
import os
import re

import fetch
import frame

CONTENT = b"pinned bytes"
DIGEST = hashlib.sha256(CONTENT).hexdigest()


def run(tmp_path, live, pinned, *flags):
    raw = tmp_path / "raw"
    (raw / "src").mkdir(parents=True, exist_ok=True)
    (raw / "src" / "f.bin").write_bytes(CONTENT)
    sources = tmp_path / "sources.json"
    sources.write_text(
        json.dumps([{"id": "s", "kind": "http", "url": "https://invalid.example/f", "dest": "src/f.bin", "licence": "test", "live": live, "sha256": pinned}])
    )
    code = fetch.main([str(raw), *flags], sources_path=str(sources))
    return code, json.load(open(raw / "provenance.json"))["sources"][0]


def test_cached_file_matching_its_pin_passes_without_network(tmp_path):
    code, rec = run(tmp_path, False, DIGEST)
    assert code == 0 and rec["status"] == "ok" and rec["cached"]


def test_pinned_source_with_a_different_hash_fails(tmp_path):
    code, rec = run(tmp_path, False, "0" * 64)
    assert code == 1 and rec["status"] == "MISMATCH"


def test_live_drift_is_reported_and_fails_only_when_strict(tmp_path):
    assert run(tmp_path, True, "0" * 64)[0] == 0
    code, rec = run(tmp_path, True, "0" * 64, "--strict")
    assert code == 1 and rec["status"] == "drift"


def test_every_geoid_grid_proj_uses_is_a_pinned_fetch_source():
    grids = {os.path.basename(s["dest"]): s for s in json.load(open(fetch.os.path.join(fetch.HERE, "sources.json"))) if s["dest"].endswith(".tif")}
    assert set(grids) == set(frame.GEOID_GRIDS), "frame.CGVD28_TO_CGVD2013 reads grids that fetch does not place and verify"
    for name, src in grids.items():
        assert src["url"] == f"https://cdn.proj.org/{name}" and not src["live"] and "OGL-Canada" in src["licence"]


def test_every_source_is_pinned_and_licensed():
    for src in json.load(open(fetch.os.path.join(fetch.HERE, "sources.json"))):
        assert re.fullmatch(r"[0-9a-f]{64}", src.get("sha256") or ""), f"{src['id']} has no sha256 pin"
        assert src.get("licence"), f"{src['id']} has no licence"
