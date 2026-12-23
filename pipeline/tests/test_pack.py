import json
import os
import subprocess

import pytest

import fetch

EXP = os.path.join(os.path.dirname(__file__), "..", "experiments")
# Reads the file twice, changes one copy, and prints what `difference` reports.
CHANGED = """
import { readFileSync } from "node:fs";
import { difference, packIO } from "./pack.mjs";
const [file, change] = process.argv.slice(1);
const io = await packIO();
const source = new Uint8Array(readFileSync(file));
const [a, b] = [await io.readBinary(source), await io.readBinary(source)];
const node = b.getRoot().listNodes().find((n) => n.getMesh() !== null);
if (change === "vertex") {
  const position = node.getMesh().listPrimitives()[0].getAttribute("POSITION");
  const array = position.getArray().slice();
  array[0] += 1;
  position.setArray(array);
}
if (change === "extras") node.setExtras({});
console.log(String(difference(a, b)));
"""


def test_every_render_glb_is_packed_smaller_and_the_report_names_both_files(baked):
    k_cite = baked / "processed" / "k_cite"
    report = json.load(open(k_cite / "pack_report.json"))
    assert set(report) >= {"hoarding.glb", "facades.glb", "ground.glb", "props.glb"} and "collision.glb" not in report
    for source, packed in report.items():
        assert packed["source_sha256"] == fetch.sha256([k_cite / source])
        assert packed["sha256"] == fetch.sha256([k_cite / packed["file"]])
        assert packed["bytes"] == os.path.getsize(k_cite / packed["file"]) < os.path.getsize(k_cite / source)


@pytest.mark.parametrize(("change", "found"), [("none", "undefined"), ("vertex", "triangles"), ("extras", "node ")])
def test_the_lossless_check_sees_a_changed_vertex_and_lost_extras(baked, change, found):
    glb = baked / "processed" / "k_cite" / "hoarding.glb"
    run = subprocess.run(["node", "--input-type=module", "-e", CHANGED, str(glb), change], cwd=EXP, capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    assert found in run.stdout
