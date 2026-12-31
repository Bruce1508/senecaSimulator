import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { overBudget } from "./budget.ts";
import { accounts, PAGES } from "./release/accounts.ts";
import { publicPage } from "./release/page.ts";

// The page loads the world in publicDir: the committed synthetic fixture, with --mode bake the pipeline's K/CITE bake,
// with --mode slice the navslice fixture bake of `make slice` (or the bake in SLICE_WORLD) that the route test walks.
const WORLDS: Record<string, string> = {
  bake: "../data/processed/k_cite",
  slice: process.env.SLICE_WORLD ?? "../data/slice/processed/k_cite",
};

/** Fails every `vite build` whose JS or world is over the download budget. */
function downloadBudget(): Plugin {
  let outDir = "";
  return {
    name: "download-budget",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle(failed) {
      if (failed) return;
      const over = overBudget(outDir);
      if (over.length > 0) this.error(over.join("\n"));
    },
  };
}

const root = import.meta.dirname;
const SHARED =
  /modulepreload-polyfill|\/src\/(shell|dom|report|lessons|account\/(entry|hint)|avatar\/appearance)\.ts$/;

// --mode release builds the public page (docs/RELEASE.md): release/index.html around the same game, with the K/CITE
// bake's manifest and the assets it lists, or those of the bake in RELEASE_WORLD (its tests).
export default defineConfig(({ mode }) => {
  const offered = mode === "release" ? accounts() : { api: "", entry: false };
  const define = {
    __PUBLIC__: mode === "release",
    __ACCOUNTS__: JSON.stringify(offered.api),
    __ACCOUNTS_ENTRY__: offered.entry,
    __PROVIDER__: JSON.stringify(
      process.env.ACCOUNTS_API === undefined ? "https://accounts.google.com" : "",
    ),
  };
  return mode === "release"
    ? {
        root: resolve(root, "release"),
        base: "./",
        publicDir: resolve(root, "release/public"),
        define,
        ...(offered.api === ""
          ? {}
          : {
              build: {
                rolldownOptions: {
                  input: ["index.html", ...PAGES].map((page) => resolve(root, "release", page)),
                  // What the title and the account's pages share is one file, or a guest would ask for six more.
                  output: { codeSplitting: { groups: [{ name: "shell", test: SHARED }] } },
                },
              },
            }),
        plugins: [
          publicPage(
            resolve(root, process.env.RELEASE_WORLD ?? "../data/processed/k_cite"),
            offered,
          ),
          downloadBudget(),
        ],
      }
    : {
        publicDir: WORLDS[mode] ?? "../contracts/fixtures/synthetic",
        define,
        plugins: [downloadBudget()],
      };
});
