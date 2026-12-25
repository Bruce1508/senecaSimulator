import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inventory, releaseProblems } from "./check.ts";
import { origin, sourceDigest } from "./page.ts";

/**
 * `npm run release:check`: refuses `dist-release/` unless it passes every check and is byte for byte the package its
 * inventory lists, built from the files here now. With `--production` (`npm run release:preflight`) it also refuses to
 * call it ready without what only its owner can give, and lists all of it.
 */

const WEB = resolve(import.meta.dirname, "..");
const problems = releaseProblems(join(WEB, "dist-release"));
let digest = "";
if (problems.length === 0) {
  const record = JSON.parse(readFileSync(join(WEB, "release-inventory.json"), "utf8"));
  digest = createHash("sha256")
    .update(JSON.stringify(inventory(join(WEB, "dist-release"))))
    .digest("hex");
  if (digest !== record.inventory_sha256)
    problems.push("the folder is not the package release-inventory.json lists");
  if (sourceDigest() !== record.source_sha256)
    problems.push("the source changed since this package was built: run npm run release:build");
}
if (process.argv.includes("--production")) {
  if (origin() === undefined)
    problems.push(
      "no address: set origin in release/site.json, then build again for its preview tags",
    );
  const gates: Record<string, { status: string; note: string }> = (() => {
    try {
      return JSON.parse(readFileSync(join(WEB, "../data/release/5.2/review/gates.json"), "utf8"))
        .gates;
    } catch {
      problems.push("no evidence: data/release/5.2/review/gates.json does not exist");
      return {};
    }
  })();
  for (const letter of "ABCDEFGHI")
    if (!Object.keys(gates).some((gate) => gate.startsWith(`${letter} `)))
      problems.push(`gate ${letter} has no result in gates.json`);
  for (const [gate, { status, note }] of Object.entries(gates))
    if (status !== "PASS" && status !== "N/A" && status !== "PENDING DEPLOYMENT")
      problems.push(`gate ${gate} is ${status}: ${note}`);
}
if (problems.length > 0) {
  console.error(`dist-release refused:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`dist-release passes: inventory ${digest}`);
