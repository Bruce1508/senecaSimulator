// Lossless meshopt copies of baked render GLBs (pipeline stage 11): <name>.meshopt.glb beside each <name>.glb, and pack_report.json.
// node pack.mjs <dir> <file.glb>...
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeIO, VertexLayout } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTMeshoptCompression } from "@gltf-transform/extensions";
import { reorder } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Every triangle as the bytes of its corners' attributes, in the least of its three rotations (the encoder turns triangles), sorted. */
function triangles(primitive) {
  const columns = primitive
    .listSemantics()
    .sort()
    .map((semantic) => {
      const accessor = primitive.getAttribute(semantic);
      const array = accessor.getArray();
      const stride = accessor.getElementSize() * array.BYTES_PER_ELEMENT;
      return { bytes: Buffer.from(array.buffer, array.byteOffset, array.byteLength), stride };
    });
  const corner = (i) => columns.map(({ bytes, stride }) => bytes.toString("latin1", i * stride, (i + 1) * stride)).join("");
  const count = primitive.getAttribute("POSITION").getCount();
  const index = primitive.getIndices()?.getArray() ?? Array.from({ length: count }, (_, i) => i);
  const out = [];
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [corner(index[t]), corner(index[t + 1]), corner(index[t + 2])];
    out.push([a + b + c, b + c + a, c + a + b].sort()[0]);
  }
  return sha256(Buffer.from(out.sort().join(""), "latin1"));
}

const layout = (primitive) =>
  primitive
    .listSemantics()
    .sort()
    .map((s) => {
      const a = primitive.getAttribute(s);
      return [s, a.getType(), a.getComponentType(), a.getNormalized()];
    });

/** What a packed file must keep: the first difference from its source, or undefined. */
export function difference(source, packed) {
  const [a, b] = [source.getRoot(), packed.getRoot()];
  for (const list of ["listNodes", "listMeshes", "listMaterials", "listTextures"])
    if (a[list]().length !== b[list]().length) return `${list}: ${a[list]().length} became ${b[list]().length}`;
  for (const [i, material] of a.listMaterials().entries())
    if (!material.equals(b.listMaterials()[i])) return `material ${material.getName()}`;
  for (const [i, node] of a.listNodes().entries()) {
    const other = b.listNodes()[i];
    if (!node.equals(other, new Set(["mesh"]))) return `node ${node.getName()}`;
    const [mine, theirs] = [node.getMesh(), other.getMesh()].map((mesh) => mesh?.listPrimitives() ?? []);
    if (mine.length !== theirs.length) return `node ${node.getName()}: primitives`;
    for (const [j, primitive] of mine.entries()) {
      const twin = theirs[j];
      if (JSON.stringify(layout(primitive)) !== JSON.stringify(layout(twin))) return `node ${node.getName()}: attribute layout`;
      if ((primitive.getMaterial()?.getName() ?? "") !== (twin.getMaterial()?.getName() ?? "")) return `node ${node.getName()}: material`;
      if (triangles(primitive) !== triangles(twin)) return `node ${node.getName()}: triangles`;
    }
  }
  return undefined;
}

export async function packIO() {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  return new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder })
    .setVertexLayout(VertexLayout.SEPARATE);
}

export async function pack(io, source) {
  const document = await io.readBinary(source);
  await document.transform(reorder({ encoder: MeshoptEncoder, target: "size" }));
  document
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const packed = await io.writeBinary(document);
  const changed = difference(await io.readBinary(source), await io.readBinary(packed));
  if (changed !== undefined) throw new Error(`packing changed ${changed}`);
  return packed;
}

if (import.meta.main) {
  const [dir, ...files] = process.argv.slice(2);
  const io = await packIO();
  const report = {};
  for (const file of files) {
    const source = new Uint8Array(readFileSync(join(dir, file)));
    const packed = await pack(io, source);
    const name = file.replace(/\.glb$/, ".meshopt.glb");
    writeFileSync(join(dir, name), packed);
    report[file] = { source_sha256: sha256(source), file: name, bytes: packed.byteLength, sha256: sha256(packed) };
    console.log("pack", file, source.byteLength, "->", packed.byteLength);
  }
  writeFileSync(join(dir, "pack_report.json"), JSON.stringify(report, null, 1));
}
