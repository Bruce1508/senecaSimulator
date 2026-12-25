import { expect, test } from "vitest";
import { type Evidence, ownerProblems, staleProblems } from "./gate";
import { origin } from "./page";

const HERE = "https://campus.example";
const passed = (gates: Evidence["gates"] = {}): Evidence => ({
  candidate: "this",
  gates: {
    ...Object.fromEntries([..."ABCDEFGHI"].map((l) => [`${l} · x`, { status: "PASS", note: "" }])),
    ...gates,
  },
});

test("a package that is not the one built from the files here is refused", () => {
  const record = { inventory_sha256: "this", source_sha256: "source" };
  expect(staleProblems(record, "this", "source")).toEqual([]);
  expect(staleProblems(record, "other", "source")).toEqual([
    "the folder is not the package release-inventory.json lists",
  ]);
  expect(staleProblems(record, "this", "edited")).toEqual([
    "the source changed since this package was built: run npm run release:build",
  ]);
});

test("production needs an address and a met result for every gate", () => {
  expect(ownerProblems(HERE, passed(), "this")).toEqual([]);
  expect(
    ownerProblems(HERE, passed({ "I · x": { status: "PENDING DEPLOYMENT", note: "" } }), "this"),
  ).toEqual([]);
  expect(ownerProblems(undefined, passed(), "this")[0]).toContain("no address");
  expect(ownerProblems(HERE, undefined, "this")[0]).toContain("no evidence");
  expect(
    ownerProblems(HERE, passed({ "D · x": { status: "UNVERIFIED", note: "no M1" } }), "this"),
  ).toEqual(["gate D · x is UNVERIFIED: no M1"]);
  expect(ownerProblems(HERE, { candidate: "this", gates: {} }, "this")).toHaveLength(9);
});

test("results recorded for an earlier package do not approve this one", () => {
  expect(ownerProblems(HERE, passed(), "later")).toEqual([
    "gates.json is about another package (this): check this one and record its results",
  ]);
});

test("the address is a bare https origin or not set", () => {
  expect(origin(null)).toBeUndefined();
  expect(origin(`${HERE}/`)).toBe(HERE);
  for (const wrong of ["http://campus.example", `${HERE}/play`, `${HERE}/?a=1`, `${HERE}/#a`])
    expect(() => origin(wrong), wrong).toThrow("must be https://host with nothing after it");
});
