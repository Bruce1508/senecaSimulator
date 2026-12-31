import { once } from "node:events";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "vitest";
import { credits } from "./credits";
import { headersFor, serve } from "./serve";

test("every source gets its name and licence; one without a public credit stops the build", () => {
  const osm = { id: "osm", licence: "ODbL 1.0, (c) OpenStreetMap contributors", sha256: "" };
  const list = credits({ sources: [osm] });
  expect(list).toContain('href="https://www.openstreetmap.org/copyright"');
  expect(list).toContain("© OpenStreetMap contributors");
  expect(() => credits({ sources: [{ ...osm, id: "new_survey" }] })).toThrow(
    "source new_survey (ODbL 1.0, (c) OpenStreetMap contributors) has no public credit",
  );
});

test("the local server applies every matching rule of a _headers file, in order", () => {
  const rules = "/*\n  X-A: 1\n  X-B: a: b\n# note\n/assets/*\n  X-A: 2\n/one\n  X-C: 3\n";
  expect(headersFor(rules, "/")).toEqual({ "x-a": "1", "x-b": "a: b" });
  expect(headersFor(rules, "/assets/x.js")).toEqual({ "x-a": "2", "x-b": "a: b" });
  expect(headersFor(rules, "/one")).toEqual({ "x-a": "1", "x-b": "a: b", "x-c": "3" });
});

test("an address the local server cannot read is a 404, not the end of the server", async () => {
  const server = await serve(() => import.meta.dirname, 0);
  const { port } = server.address() as AddressInfo;
  for (const path of ["/%", "//", "/page.ts", "/privacy/", "/public/"]) {
    const [response] = await once(request({ host: "127.0.0.1", port, path }).end(), "response");
    response.resume();
    expect(response.statusCode, path).toBe(["/page.ts", "/privacy/"].includes(path) ? 200 : 404);
    if (path === "/privacy/")
      expect(response.headers["content-type"]).toBe("text/html; charset=utf-8");
  }
  server.close();
});
