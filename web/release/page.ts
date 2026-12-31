import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";
import type { Manifest } from "../src/contracts.ts";
import { type Accounts, accounts, assemble, headers } from "./accounts.ts";
import { credits } from "./credits.ts";
import site from "./site.json" with { type: "json" };

const WEB = resolve(import.meta.dirname, "..");
/** What the build reads: the same files give the same version, committed or not. */
const INPUTS = [
  "src",
  "release",
  "vite.config.ts",
  "budget.ts",
  "package.json",
  "package-lock.json",
];
const NOT_SHIPPED = /\.(test|spec)\.ts$/;
export const TITLE = "Seneca Simulator: walk Newnham Campus in your browser";
const PREVIEW = "The south face of the CITE building at Newnham Campus, in the game";
/** The packages whose code the page ships, with their licence texts. */
const PACKAGES = ["three", "three-mesh-bvh"] as const;

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** A digest of the path and content of every file the public page is built from, and its settings, but not its world. */
export function sourceDigest(): string {
  const listed = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...INPUTS],
    { cwd: WEB, encoding: "utf8" },
  );
  // Git still lists a file that was deleted but not staged.
  const files = [...new Set(listed.split("\0"))].filter(
    (f) => f !== "" && !NOT_SHIPPED.test(f) && existsSync(join(WEB, f)),
  );
  return sha256(
    [
      ...files.sort().map((f) => `${f} ${sha256(readFileSync(join(WEB, f)))}`),
      JSON.stringify(accounts()),
    ].join("\n"),
  );
}

/** The address the page will have, from release/site.json: undefined until its owner has chosen one. */
export function origin(chosen: string | null = site.origin): string | undefined {
  if (chosen === null) return undefined;
  const url = new URL(chosen);
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search !== "" || url.hash !== "")
    throw new Error(
      `release/site.json: origin ${chosen} must be https://host with nothing after it`,
    );
  return url.origin;
}

/** The tags a link preview reads. Those with an address are left out until the address is known. */
function shareTags(at: string | undefined): string {
  const property = (name: string, content: string | number) =>
    `<meta property="og:${name}" content="${content}" />`;
  return [
    property("type", "website"),
    property("site_name", "Seneca Simulator"),
    property("title", TITLE),
    property(
      "description",
      "Find the CITE entrance, then explore the grounds. An independent student project.",
    ),
    '<meta name="twitter:card" content="summary_large_image" />',
    ...(at === undefined
      ? []
      : [
          `<link rel="canonical" href="${at}/" />`,
          property("url", `${at}/`),
          property("image", `${at}/share.jpg`),
          property("image:width", 1200),
          property("image:height", 627),
          property("image:alt", PREVIEW),
        ]),
  ].join("\n    ");
}

function licences(): string {
  const packages = PACKAGES.map((name) => {
    const at = join(WEB, "node_modules", name);
    const { version } = JSON.parse(readFileSync(join(at, "package.json"), "utf8"));
    return `${name} ${version}\n\n${readFileSync(join(at, "LICENSE"), "utf8").trim()}`;
  });
  const decoder = readFileSync(
    join(WEB, "node_modules/three/examples/jsm/libs/meshopt_decoder.module.js"),
    "utf8",
  );
  const notice = decoder.split("\n").slice(0, 3).join("\n");
  if (!notice.includes("meshoptimizer") || !notice.includes("MIT"))
    throw new Error("three's meshopt decoder no longer starts with its licence notice");
  const mit = readFileSync(join(WEB, "release/mit.txt"), "utf8").trim();
  return `${[...packages, `meshoptimizer (decoder shipped with three.js)\n\n${notice}\n\n${mit}`].join("\n\n----\n\n")}\n`;
}

/**
 * Builds the public page around the world baked in `world`: the page's credits, version and preview tags, the licences
 * of its code, and of the world only `manifest.json` and the assets it lists.
 */
export function publicPage(world: string, offered: Accounts): Plugin[] {
  const manifest = readFileSync(join(world, "manifest.json"));
  const { assets, sources, world_version }: Manifest = JSON.parse(manifest.toString("utf8"));
  const build = `alpha ${sourceDigest().slice(0, 8)} · world ${world_version.slice(0, 8)}`;
  const parts: Plugin = {
    name: "public-page-parts",
    transformIndexHtml: { order: "pre", handler: (html) => assemble(html, offered) },
  };
  const page: Plugin = {
    name: "public-page",
    apply: "build",
    generateBundle() {
      const emit = (fileName: string, source: Buffer | string) =>
        this.emitFile({ type: "asset", fileName, source });
      emit("manifest.json", manifest);
      for (const { uri } of assets) emit(uri, readFileSync(join(world, uri)));
      emit("licences.txt", licences());
      // Written over the copy that the build makes of release/public.
      if (offered.api !== "")
        emit(
          "_headers",
          headers(readFileSync(join(WEB, "release/public/_headers"), "utf8"), offered),
        );
    },
    transformIndexHtml: {
      order: "post",
      handler(html, { bundle }) {
        const game = Object.values(bundle ?? {}).find(
          (file) => file.type === "chunk" && file.facadeModuleId?.endsWith("/src/main.ts"),
        );
        if (game === undefined) throw new Error("the build has no chunk of src/main.ts to preload");
        // The entry asks for the game only once it runs: a computer fetches both at once instead, a phone neither.
        const preload = `<link rel="modulepreload" crossorigin href="./${game.fileName}" media="(any-pointer: fine) and (min-width: 500px) and (min-height: 500px)" />`;
        return html
          .replaceAll("%BUILD%", build)
          .replace("<!--share-->", `${shareTags(origin())}\n    ${preload}`)
          .replace("<!--credits-->", credits({ sources }));
      },
    },
  };
  return [parts, page];
}
