import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, posix } from "node:path";
import { overBudget } from "../budget.ts";
import { isManifest, type Manifest } from "../src/contracts.ts";
import { accounts, PAGES } from "./accounts.ts";
import approved from "./approved.json" with { type: "json" };

/** The world the owner approved for release (release/approved.json): its bake, and what it must hold. */
export type Approved = typeof approved;

/** The files of `release/public`, by name: a stray one there must not be shipped, nor a deleted one go unnoticed. */
const PUBLIC = [
  "404.css",
  "404.html",
  "_headers",
  "favicon.svg",
  "guard.js",
  "hero-small.webp",
  "hero.webp",
  "share.jpg",
];
/** Cloudflare Pages: 25 MiB a file and 20,000 files (docs/RELEASE.md). */
const HOST = { file_bytes: 25 * 1024 * 1024, files: 20_000 } as const;
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const isHtml = (data: Buffer) =>
  /^\s*<(!doctype html|html)/i.test(data.subarray(0, 256).toString("utf8"));

export interface Listed {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** Every entry under `dir` but folders, sorted by path; a link is listed, never followed. */
function entries(dir: string): { path: string; link: boolean }[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => ({
      path: join(entry.parentPath, entry.name)
        .slice(dir.length + 1)
        .replaceAll("\\", "/"),
      link: entry.isSymbolicLink(),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Every file of a packaged folder with its size and digest, sorted by path. */
export const inventory = (dir: string): Listed[] =>
  entries(dir).map(({ path }) => {
    const data = readFileSync(join(dir, path));
    return { path, bytes: data.length, sha256: sha256(data) };
  });

function readManifest(dir: string, problems: string[]): Manifest | undefined {
  const file = join(dir, "manifest.json");
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) {
    problems.push(`no world: ${file} does not exist; bake it with make -C pipeline navcheck`);
    return undefined;
  }
  const data = readFileSync(file);
  if (isHtml(data)) {
    problems.push("manifest.json is an HTML page, not a manifest");
    return undefined;
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(data.toString("utf8"));
  } catch {
    problems.push("manifest.json is not JSON");
    return undefined;
  }
  if (isManifest(manifest)) return manifest;
  problems.push("manifest.json is not a valid schema 1 manifest");
  return undefined;
}

/** What is wrong with the world in `dir`: one message each, none for the approved bake with every asset it lists. */
export function worldProblems(dir: string, want: Approved = approved): string[] {
  const problems: string[] = [];
  const manifest = readManifest(dir, problems);
  if (manifest === undefined) return problems;
  if (manifest.world_version !== want.world_version)
    problems.push(
      `wrong world: ${manifest.world_version}, not the approved ${want.world_version} (a fixture, or a bake nobody approved)`,
    );
  for (const [role, ids] of Object.entries(want.assets))
    for (const id of ids)
      if (!manifest.assets.some((asset) => asset.role === role && asset.id === id))
        problems.push(`the manifest lists no ${role} asset "${id}"`);
  if (manifest.gameplay === undefined) problems.push("the manifest has no spawn and goal");
  if (manifest.fences.length === 0) problems.push("the manifest has no construction fence");
  if (manifest.sources.length !== want.sources)
    problems.push(`the manifest credits ${manifest.sources.length} sources, not ${want.sources}`);
  const digest = sha256(readFileSync(join(dir, "manifest.json")));
  if (digest !== want.manifest_sha256)
    problems.push(`manifest.json is not the approved one (sha256 ${digest.slice(0, 12)}…)`);
  for (const { uri, bytes, sha256: listed } of manifest.assets) {
    const found = lstatSync(join(dir, uri), { throwIfNoEntry: false });
    if (found === undefined) {
      problems.push(`${uri} is missing`);
      continue;
    }
    const data = readFileSync(join(dir, uri));
    if (isHtml(data)) problems.push(`${uri} is an HTML page, not an asset`);
    else if (data.length !== bytes || sha256(data) !== listed)
      problems.push(`${uri} is not the file manifest.json lists: its size or sha256 differs`);
  }
  return problems;
}

/** The names a page, style or script gives to other files of the build: `./assets/x.js`, `/privacy/`, `"worker-abc.js"`. */
function references(path: string, text: string): string[] {
  if (path.endsWith(".js"))
    return [...text.matchAll(/["'`]([^"'`\s]*?)([\w-]+-[\w-]{8}\.(?:js|css))["'`]/g)].map((m) =>
      posix.join(dirname(path), m[2] ?? ""),
    );
  return [...text.matchAll(/(?:src|href|srcset)="((?:\.{1,2}\/|\/)[^"?#]*)[^"]*"/g)].map((m) => {
    const file = posix.join("/", m[1]?.startsWith("/") ? "" : dirname(path), m[1] ?? "").slice(1);
    return file === "" || file.endsWith("/") ? `${file}index.html` : file;
  });
}

const SECRET =
  /\/Users\/|\/home\/\w|\/\/localhost|localhost:\d|127\.0\.0\.1|sourceMappingURL=|BEGIN [A-Z ]*PRIVATE KEY/;
const TEXT = new Set([".html", ".js", ".css", ".txt", ".json", ".svg", ""]);

/** What is wrong with the packaged folder `dir`: one message each, none for a folder that is safe to upload. */
export function releaseProblems(
  dir: string,
  want: Approved = approved,
  { api } = accounts(),
): string[] {
  if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) return [`${dir} does not exist`];
  const found = entries(dir);
  const links = found.filter(({ link }) => link).map(({ path }) => `${path} is a symbolic link`);
  if (links.length > 0) return links;
  const paths = new Set(found.map(({ path }) => path));
  const problems = worldProblems(dir, want);

  const pages = ["index.html", ...(api === "" ? [] : PAGES)];
  const wanted = new Set([...pages, "licences.txt", "manifest.json", ...PUBLIC]);
  if (paths.has("manifest.json") && !problems.some((p) => p.startsWith("manifest.json is")))
    for (const { uri } of (JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest)
      .assets)
      wanted.add(uri);
  for (const file of wanted)
    if (!paths.has(file) && !problems.includes(`${file} is missing`))
      problems.push(`${file} is missing`);

  const reached = new Set([...pages, "404.html"]);
  let whole = true;
  for (const path of reached) {
    if (!paths.has(path)) continue;
    for (const next of references(path, readFileSync(join(dir, path), "utf8"))) {
      if (!paths.has(next)) {
        problems.push(`${path} asks for ${next}, which is missing`);
        whole = false;
      } else if (/\.(js|css)$/.test(next)) reached.add(next);
    }
  }
  // Past a missing script nothing can be reached, and the message above names that cause.
  for (const kind of ["main", "worker", "sampler"])
    if (whole && ![...reached].some((path) => basename(path).startsWith(`${kind}-`)))
      problems.push(`no ${kind} script is reached from index.html`);

  for (const { path } of found) {
    if (!wanted.has(path) && !(path.startsWith("assets/") && (reached.has(path) || !whole)))
      problems.push(`${path} does not belong in the release`);
    const data = readFileSync(join(dir, path));
    if (data.length === 0) problems.push(`${path} is empty`);
    if (data.length > HOST.file_bytes) problems.push(`${path} is over the host's file limit`);
    if (/\.(js|css|svg|webp|jpg)$/.test(path) && isHtml(data))
      problems.push(`${path} is an HTML page`);
    if (!TEXT.has(extname(path))) continue;
    const leak = SECRET.exec(data.toString("utf8"));
    if (leak !== null) problems.push(`${path} contains "${leak[0]}"`);
  }
  if (found.length > HOST.files) problems.push("more files than the host accepts");
  for (const page of pages)
    if (
      paths.has(page) &&
      /%[A-Z]+%|<!--(share|credits|if|end)/.test(readFileSync(join(dir, page), "utf8"))
    )
      problems.push(`${page} still has a placeholder`);
  if (paths.has("_headers")) {
    const asked = /connect-src ([^;]*)/.exec(readFileSync(join(dir, "_headers"), "utf8"))?.[1];
    const right = ["'self'", ...(api === "" ? [] : [api]), "data:", "blob:"].join(" ");
    if (asked !== right) problems.push(`_headers lets scripts call ${asked}, not ${right}`);
  }
  if (problems.length === 0) problems.push(...overBudget(dir));
  return problems;
}
