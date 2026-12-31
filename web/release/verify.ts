import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { undecided } from "./accounts.ts";
import { inventory, releaseProblems } from "./check.ts";
import { ownerProblems, staleProblems } from "./gate.ts";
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
  digest = createHash("sha256")
    .update(JSON.stringify(inventory(join(WEB, "dist-release"))))
    .digest("hex");
  const record = JSON.parse(readFileSync(join(WEB, "release-inventory.json"), "utf8"));
  problems.push(...staleProblems(record, digest, sourceDigest()));
}
if (process.argv.includes("--production")) {
  const file = join(WEB, "../data/release/5.2/review/gates.json");
  const evidence = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  problems.push(...ownerProblems(origin(), evidence, digest), ...undecided());
}
if (problems.length > 0) {
  console.error(`dist-release refused:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`dist-release passes: inventory ${digest}`);
