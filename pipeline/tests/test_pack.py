import json
import os
import subprocess

import pytest

import fetch

EXP = os.path.join(os.path.dirname(__file__), "..", "experiments")
# Reads the file twice, changes one copy, and prints what `difference` reports.
CHANGED = """
import { readFileSync } from "node:fs";
import { difference, pack, packIO } from "./pack.mjs";
const [file, change] = process.argv.slice(1);
const io = await packIO();
const source = new Uint8Array(readFileSync(file));
const edits = {
  none: () => {},
  vertex: ({ position }) => position.setArray(position.getArray().map((v, i) => (i === 0 ? v + 1 : v))),
  winding: ({ primitive }) => {
    const [a, b, c, ...rest] = primitive.getIndices().getArray();
    primitive.getIndices().setArray(new Uint32Array([b, a, c, ...rest]));
  },
  normalized: ({ position }) => position.setNormalized(true),
  attribute: ({ primitive, position }) => primitive.setAttribute("_EXTRA", position),
  material: ({ primitive }) => primitive.getMaterial().setRoughnessFactor(0.123),
  primitive: ({ mesh, primitive }) => mesh.removePrimitive(primitive),
  mesh: ({ mesh }) => mesh.dispose(),
  extras: ({ node }) => node.setExtras({}),
};
const edit = (document) => {
  const node = document.getRoot().listNodes().find((n) => n.getMesh() !== null);
  const mesh = node.getMesh();
  const primitive = mesh.listPrimitives()[0];
  edits[change]({ node, mesh, primitive, position: primitive.getAttribute("POSITION") });
  return document;
};
console.log(String(difference(await io.readBinary(source), edit(await io.readBinary(source)))));
// The same change made while packing must stop the bake.
const lossy = { readBinary: (glb) => io.readBinary(glb), writeBinary: (document) => io.writeBinary(edit(document)) };
if (process.argv.includes("pack")) await pack(lossy, source);
"""


def changed(baked, *args):
    glb = baked / "processed" / "k_cite" / "hoarding.glb"
    return subprocess.run(["node", "--input-type=module", "-e", CHANGED, str(glb), *args], cwd=EXP, capture_output=True, text=True)


def test_every_render_glb_is_packed_smaller_and_the_report_names_both_files(baked):
    k_cite = baked / "processed" / "k_cite"
    report = json.load(open(k_cite / "pack_report.json"))
    assert set(report) >= {"hoarding.glb", "facades.glb", "ground.glb", "props.glb"} and "collision.glb" not in report
    for source, packed in report.items():
        assert packed["source_sha256"] == fetch.sha256([k_cite / source])
        assert packed["sha256"] == fetch.sha256([k_cite / packed["file"]])
        assert packed["bytes"] == os.path.getsize(k_cite / packed["file"]) < os.path.getsize(k_cite / source)


@pytest.mark.parametrize(
    ("change", "found"),
    [
        ("none", "undefined"),
        ("vertex", "triangles"),
        ("winding", "triangles"),
        ("normalized", "attribute layout"),
        ("attribute", "attribute layout"),
        ("material", "material "),
        ("primitive", "primitives"),
        ("mesh", "listMeshes"),
        ("extras", "node "),
    ],
)
def test_the_lossless_check_sees_each_change(baked, change, found):
    run = changed(baked, change)
    assert run.returncode == 0, run.stderr
    assert found in run.stdout


def test_packing_fails_when_the_packed_copy_differs(baked):
    assert changed(baked, "none", "pack").returncode == 0
    run = changed(baked, "extras", "pack")
    assert run.returncode != 0, "a lossy copy was accepted"
    assert "packing changed node" in run.stderr
