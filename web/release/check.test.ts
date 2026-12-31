import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import example from "../../contracts/fixtures/manifest.example.json" with { type: "json" };
import { headers } from "./accounts";
import { type Approved, releaseProblems, worldProblems } from "./check";

const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
const SYNTHETIC = join(import.meta.dirname, "../../contracts/fixtures/synthetic");

const root = mkdtempSync(join(tmpdir(), "release-check-"));
const good = join(root, "good");
let want: Approved;
const NONE = { api: "", entry: false };
const API = { api: "https://api.campus.example", entry: true };

/** A small package shaped like the real one: every kind of file, with a world of three short assets. */
beforeAll(() => {
  mkdirSync(join(good, "assets"), { recursive: true });
  cpSync(join(import.meta.dirname, "public"), good, { recursive: true });
  const assets = example.assets.map((asset) => {
    const data = `glTF ${asset.id}`;
    writeFileSync(join(good, asset.uri), data);
    return { ...asset, bytes: data.length, sha256: sha256(data) };
  });
  const manifest = JSON.stringify({ ...example, assets });
  writeFileSync(join(good, "manifest.json"), manifest);
  want = {
    world_version: example.world_version,
    manifest_sha256: sha256(manifest),
    assets: { render: ["terrain", "buildings"], collision: ["collision"], instances: [] },
    sources: example.sources.length,
  };
  const page = '<script type="module" src="./assets/index-aaaaaaaa.js"></script>';
  writeFileSync(join(good, "index.html"), page);
  writeFileSync(join(good, "licences.txt"), "MIT");
  writeFileSync(join(good, "assets/index-aaaaaaaa.js"), 'import("./main-bbbbbbbb.js")');
  writeFileSync(join(good, "assets/main-bbbbbbbb.js"), 'new Worker("" + "worker-cccccccc.js")');
  writeFileSync(join(good, "assets/worker-cccccccc.js"), "new Worker(`sampler-dddddddd.js`)");
  writeFileSync(join(good, "assets/sampler-dddddddd.js"), "postMessage(1)");
});
afterAll(() => rmSync(root, { recursive: true }));

let copies = 0;
/** The problems of a copy of the good package after `spoil` changed it. */
function after(spoil: (dir: string) => void, offered = NONE): string[] {
  const dir = join(root, `copy-${copies++}`);
  cpSync(good, dir, { recursive: true });
  spoil(dir);
  return releaseProblems(dir, want, offered);
}

test("the unchanged package passes", () => {
  expect(after(() => {})).toEqual([]);
});

const spoiled: [string, (dir: string) => void, string][] = [
  [
    "without its worker",
    (dir) => rmSync(join(dir, "assets/worker-cccccccc.js")),
    "assets/main-bbbbbbbb.js asks for assets/worker-cccccccc.js, which is missing",
  ],
  [
    "with one byte of an asset changed",
    (dir) => writeFileSync(join(dir, "buildings.glb"), "glTF buildingz"),
    "buildings.glb is not the file manifest.json lists: its size or sha256 differs",
  ],
  [
    "with an HTML page at an asset's address",
    (dir) => writeFileSync(join(dir, "terrain.glb"), "<!doctype html><title>404</title>"),
    "terrain.glb is an HTML page, not an asset",
  ],
  ["without an asset", (dir) => rmSync(join(dir, "collision.glb")), "collision.glb is missing"],
  [
    "with a bake report beside the world",
    (dir) => writeFileSync(join(dir, "bake_report.json"), "{}"),
    "bake_report.json does not belong in the release",
  ],
  [
    "with a script nothing asks for",
    (dir) => writeFileSync(join(dir, "assets/old-eeeeeeee.js"), "1"),
    "assets/old-eeeeeeee.js does not belong in the release",
  ],
  [
    "with a hidden file",
    (dir) => writeFileSync(join(dir, ".DS_Store"), "x"),
    ".DS_Store does not belong in the release",
  ],
  [
    "with a path of the machine that built it",
    (dir) => writeFileSync(join(dir, "licences.txt"), "/Users/someone/web"),
    'licences.txt contains "/Users/"',
  ],
  [
    "with the address of a development server",
    (dir) => writeFileSync(join(dir, "licences.txt"), "http://localhost:5173/"),
    'licences.txt contains "//localhost"',
  ],
  [
    "with a source map",
    (dir) => writeFileSync(join(dir, "assets/sampler-dddddddd.js"), "1//# sourceMappingURL=a.map"),
    'assets/sampler-dddddddd.js contains "sourceMappingURL="',
  ],
  [
    "without the page for a missing address",
    (dir) => rmSync(join(dir, "404.html")),
    "404.html is missing",
  ],
  ["without the host's headers", (dir) => rmSync(join(dir, "_headers")), "_headers is missing"],
];
for (const [name, spoil, problem] of spoiled)
  test(`refuses a package ${name}`, () => {
    expect(after(spoil)).toEqual([problem]);
  });

/** Makes the good package one with accounts. */
function withAccounts(dir: string): void {
  for (const page of ["privacy", "signin"]) {
    mkdirSync(join(dir, page));
    writeFileSync(join(dir, page, "index.html"), '<a href="/">Back</a><a href="/privacy/#x">P</a>');
  }
  writeFileSync(join(dir, "signin/index.html"), '<script src="../assets/signin-ffffffff.js">');
  writeFileSync(join(dir, "assets/signin-ffffffff.js"), "1");
  const rules = join(dir, "_headers");
  writeFileSync(rules, headers(readFileSync(rules, "utf8"), API));
}

test("the pages and the address of accounts belong only in a package that has them", () => {
  expect(after(withAccounts, API)).toEqual([]);
  expect(after(() => {}, API)).toEqual([
    "privacy/index.html is missing",
    "signin/index.html is missing",
    `_headers lets scripts call 'self' data: blob:, not 'self' ${API.api} data: blob:`,
  ]);
  expect(after(withAccounts)).toContain("privacy/index.html does not belong in the release");
  expect(after(withAccounts)).toContainEqual(expect.stringMatching(/^_headers lets scripts call/));
  const forgotten = (dir: string) => {
    withAccounts(dir);
    writeFileSync(join(dir, "privacy/index.html"), "Contact: %CONTACT%");
  };
  expect(after(forgotten, API)).toEqual(["privacy/index.html still has a placeholder"]);
});

test("refuses a package with a symbolic link", () => {
  expect(after((dir) => symlinkSync("/etc/hosts", join(dir, "hosts")))).toEqual([
    "hosts is a symbolic link",
  ]);
});

test("refuses a world that lost a required layer, even one whose own digests still agree", () => {
  const dir = join(root, "layer");
  cpSync(good, dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  manifest.assets = manifest.assets.filter((asset: { id: string }) => asset.id !== "buildings");
  const text = JSON.stringify(manifest);
  writeFileSync(join(dir, "manifest.json"), text);
  expect(worldProblems(dir, { ...want, manifest_sha256: sha256(text) })).toEqual([
    'the manifest lists no render asset "buildings"',
  ]);
});

test("refuses every world but the approved bake: a fixture, none at all, a stale manifest", () => {
  const [wrong] = worldProblems(SYNTHETIC);
  expect(wrong).toMatch(/^wrong world: .* not the approved 416c61115416842b/);
  expect(worldProblems(join(root, "nothing"))).toEqual([
    expect.stringMatching(/^no world: .*manifest\.json does not exist/),
  ]);
  const stale = join(root, "stale");
  cpSync(good, stale, { recursive: true });
  writeFileSync(join(stale, "manifest.json"), `${readFileSync(join(good, "manifest.json"))}\n`);
  expect(worldProblems(stale, want)).toEqual([
    expect.stringMatching(/^manifest\.json is not the approved one/),
  ]);
});
