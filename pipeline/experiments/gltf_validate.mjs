// Khronos glTF validator on a baked GLB; records the issue counts under <key> in bake_report.json and exits 1 on any error.
// node gltf_validate.mjs <file.glb> <bake_report.json> <key>
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import validator from "gltf-validator";

const [glb, reportPath, key] = process.argv.slice(2);
const result = await validator.validateBytes(new Uint8Array(readFileSync(glb)), { uri: basename(glb) });
const { numErrors, numWarnings, numInfos, numHints, messages } = result.issues;
const report = JSON.parse(readFileSync(reportPath, "utf8"));
report[key].gltf_validator = { version: validator.version(), numErrors, numWarnings, numInfos, numHints, pass: numErrors === 0 };
writeFileSync(reportPath, JSON.stringify(report, null, 1));
for (const m of messages) console.log(m.severity, m.code, m.pointer ?? "", m.message);
console.log(basename(glb), "glTF validator", validator.version(), { numErrors, numWarnings, numInfos, numHints });
process.exit(numErrors === 0 ? 0 : 1);
