import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { accounts } from "./accounts.ts";
import approved from "./approved.json" with { type: "json" };
import { inventory, releaseProblems, worldProblems } from "./check.ts";
import { origin, sourceDigest } from "./page.ts";

/**
 * `npm run release:build`: packages the public page into `dist-release/`, the only folder to upload, and writes its
 * inventory to `release-inventory.json` beside it. It refuses any world but the approved one, builds twice to see that
 * both builds are the same, and replaces the last package only with one that passes every check. It publishes nothing.
 */

const WEB = resolve(import.meta.dirname, "..");
const WORLD = join(WEB, "../data/processed/k_cite");
const at = (name: string) => join(WEB, name);

// The tests' own world and account server never reach a package.
delete process.env.RELEASE_WORLD;
delete process.env.ACCOUNTS_API;

function refuse(what: string, problems: readonly string[]): void {
  if (problems.length === 0) return;
  console.error(`${what} refused:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}

const run = (command: string, args: readonly string[]) =>
  execFileSync(command, args, { cwd: WEB, encoding: "utf8" }).trim();

function build(name: string): string {
  const dir = at(name);
  rmSync(dir, { recursive: true, force: true });
  execFileSync(
    "npx",
    ["vite", "build", "--mode", "release", "--outDir", dir, "--emptyOutDir", "--logLevel", "warn"],
    { cwd: WEB, stdio: ["ignore", "ignore", "inherit"] },
  );
  return dir;
}

refuse("the world", worldProblems(WORLD));
const [stage, second] = [build("dist-release-stage"), build("dist-release-again")];
refuse("the build", releaseProblems(stage));
const files = inventory(stage);
const again = new Map(inventory(second).map(({ path, sha256 }) => [path, sha256]));
refuse(
  "the second build differs, so it",
  files.filter(({ path, sha256 }) => again.get(path) !== sha256).map(({ path }) => path),
);
rmSync(second, { recursive: true });
rmSync(at("dist-release"), { recursive: true, force: true });
renameSync(stage, at("dist-release"));

const listed = JSON.stringify(files);
const record = {
  folder: "web/dist-release",
  inventory_sha256: createHash("sha256").update(listed).digest("hex"),
  source_sha256: sourceDigest(),
  commit: run("git", ["rev-parse", "HEAD"]),
  uncommitted_changes: run("git", ["status", "--porcelain", "--", "."]) !== "",
  world_version: approved.world_version,
  manifest_sha256: approved.manifest_sha256,
  origin: origin() ?? "local only",
  accounts: accounts(),
  tools: {
    node: process.version,
    npm: run("npm", ["--version"]),
    vite: JSON.parse(readFileSync(at("node_modules/vite/package.json"), "utf8")).version,
  },
  total_bytes: files.reduce((sum, { bytes }) => sum + bytes, 0),
  largest: files.reduce((a, b) => (b.bytes > a.bytes ? b : a)).path,
  files,
};
writeFileSync(at("release-inventory.json"), `${JSON.stringify(record, null, 2)}\n`);
console.log(
  `web/dist-release: ${files.length} files, ${record.total_bytes} bytes, inventory ${record.inventory_sha256}`,
);
