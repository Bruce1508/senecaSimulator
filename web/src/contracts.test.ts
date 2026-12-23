import { expect, test } from "vitest";
import example from "../../contracts/fixtures/manifest.example.json";
import { isManifest } from "./contracts";

const asset = example.assets[0];
const fence = example.fences[0];
const gameplay = example.gameplay;
const passage = gameplay.passages[0];
const source = example.sources[0];

test("accepts the committed example manifest", () => {
  expect(isManifest(example)).toBe(true);
});

test("accepts a later minor or patch of schema major 1", () => {
  expect(isManifest({ ...example, schema: "1.4.2" })).toBe(true);
});

test("accepts a manifest without a gameplay block (schema 1.0, the synthetic fixture)", () => {
  expect(isManifest({ ...example, gameplay: undefined })).toBe(true);
});

test("accepts a schema 1.1 gameplay block, without arrival_m, and a source without a URL", () => {
  const { arrival_m: _, ...older } = gameplay;
  expect(isManifest({ ...example, gameplay: older })).toBe(true);
  expect(isManifest({ ...example, sources: [{ ...source, url: undefined }] })).toBe(true);
});

test.each([
  ["schema major 2", { ...example, schema: "2.0.0" }],
  ["schema major 0", { ...example, schema: "0.9.0" }],
  ["a schema that is not semver", { ...example, schema: "1.0" }],
  ["an empty world_version", { ...example, world_version: "" }],
  ["another frame", { ...example, frame: { ...example.frame, crs: "EPSG:3857" } }],
  ["another origin", { ...example, frame: { ...example.frame, origin: [317000, 4850700, 0] } }],
  ["no agent", { ...example, agent: undefined }],
  ["a zero player radius", { ...example, agent: { ...example.agent, radius_m: 0 } }],
  ["no assets", { ...example, assets: [] }],
  [
    "an asset outside the manifest directory",
    { ...example, assets: [{ ...asset, uri: "../x.glb" }] },
  ],
  [
    "an absolute asset URL",
    { ...example, assets: [{ ...asset, uri: "https://example.org/x.glb" }] },
  ],
  ["an asset without sha256", { ...example, assets: [{ ...asset, sha256: "" }] }],
  ["an asset without sources", { ...example, assets: [{ ...asset, sources: [] }] }],
  ["an unknown asset role", { ...example, assets: [{ ...asset, role: "audio" }] }],
  ["bounds of two values", { ...example, bounds: { ...example.bounds, min: [0, 0] } }],
  ["no fences", { ...example, fences: undefined }],
  ["a fence of one point", { ...example, fences: [{ ...fence, polyline: [[0, 0]] }] }],
  [
    "a spawn without an OSM node",
    { ...example, gameplay: { ...gameplay, spawn: { ...gameplay.spawn, osm_node: "" } } },
  ],
  [
    "a goal of two values",
    { ...example, gameplay: { ...gameplay, goal: { ...gameplay.goal, position: [0, 0] } } },
  ],
  [
    "a passage of one point",
    {
      ...example,
      gameplay: { ...gameplay, passages: [{ ...passage, centreline: [[0, 0]] }] },
    },
  ],
  [
    "a passage of no width",
    { ...example, gameplay: { ...gameplay, passages: [{ ...passage, width_m: 0 }] } },
  ],
  ["gameplay without acceptance", { ...example, gameplay: { ...gameplay, acceptance: undefined } }],
  ["an arrival radius of 0", { ...example, gameplay: { ...gameplay, arrival_m: 0 } }],
  ["no sources", { ...example, sources: [] }],
  ["a source without a licence", { ...example, sources: [{ ...source, licence: "" }] }],
  [
    "a source URL that is not https",
    { ...example, sources: [{ ...source, url: "javascript:alert(1)" }] },
  ],
  ["a source without sha256", { ...example, sources: [{ ...source, sha256: undefined }] }],
  [
    "a negative tolerance",
    {
      ...example,
      gameplay: { ...gameplay, acceptance: { ...gameplay.acceptance, clearance_tol_m: -1 } },
    },
  ],
])("refuses %s", (_, manifest) => {
  expect(isManifest(manifest)).toBe(false);
});

test("accepts plant records with kinds (schema 1.3) on instances only, their five measures first and a name for every kind", () => {
  const fields = ["x", "y", "z", "height", "radius", "kind"];
  const kinds = ["maple", "blue_spruce"];
  const asset = (over: object) => ({
    ...example,
    assets: [{ ...example.assets[0], role: "instances", ...over }, ...example.assets.slice(1)],
  });
  expect(isManifest(asset({}))).toBe(true);
  expect(isManifest(asset({ fields, kinds }))).toBe(true);
  expect(isManifest(asset({ fields: fields.slice(0, 5) }))).toBe(true);
  for (const bad of [
    { fields },
    { kinds },
    { fields, kinds: [] },
    { fields, kinds: ["maple", "maple"] },
    { fields: fields.slice(0, 5), kinds },
    { fields: ["y", "x", "z", "height", "radius", "kind"], kinds },
    { fields: [...fields, "x"], kinds },
    { fields, kinds, role: "render" },
  ])
    expect(isManifest(asset(bad))).toBe(false);
});
test("refuses values that are not objects", () => {
  for (const value of [null, undefined, "manifest", 1, [example]]) {
    expect(isManifest(value)).toBe(false);
  }
});
