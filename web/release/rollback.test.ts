import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { serve } from "./serve";

/** Two versions behind one address, and a visitor whose browser keeps what the headers let it keep (docs/RELEASE.md). */

const root = mkdtempSync(join(tmpdir(), "rollback-"));
let live = "a";
let server: Server;
let address = "";

function version(name: string): void {
  const dir = join(root, name);
  mkdirSync(join(dir, "assets"), { recursive: true });
  cpSync(join(import.meta.dirname, "public/_headers"), join(dir, "_headers"));
  cpSync(join(import.meta.dirname, "public/404.html"), join(dir, "404.html"));
  const world = `world ${name}`;
  const sha256 = createHash("sha256").update(world).digest("hex");
  writeFileSync(join(dir, "ground.glb"), world);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ sha256 }));
  writeFileSync(join(dir, "index.html"), `assets/main-${name}.js`);
  writeFileSync(join(dir, `assets/main-${name}.js`), `code ${name}`);
}

/** A browser's cache: an immutable answer is used again unasked, any other is checked by its ETag. */
class Visitor {
  readonly #kept = new Map<string, { body: string; etag: string; immutable: boolean }>();
  /** The status of each answer that came over the network. */
  readonly asked: number[] = [];

  async get(path: string): Promise<{ status: number; body: string }> {
    const kept = this.#kept.get(path);
    if (kept?.immutable) return { status: 200, body: kept.body };
    const headers = new Headers(kept === undefined ? [] : [["if-none-match", kept.etag]]);
    const response = await fetch(new URL(path, address), { headers });
    this.asked.push(response.status);
    if (response.status === 304 && kept !== undefined) return { status: 200, body: kept.body };
    const body = await response.text();
    if (response.ok)
      this.#kept.set(path, {
        body,
        etag: response.headers.get("etag") ?? "",
        immutable: (response.headers.get("cache-control") ?? "").includes("immutable"),
      });
    return { status: response.status, body };
  }

  /** What a visit ends up with: the code, the world, and whether the world is the one its manifest lists. */
  async visit(): Promise<string> {
    const page = (await this.get("/")).body;
    const code = (await this.get(`/${page}`)).body;
    const { sha256 } = JSON.parse((await this.get("/manifest.json")).body);
    const world = (await this.get("/ground.glb")).body;
    const whole = createHash("sha256").update(world).digest("hex") === sha256;
    return `${code}, ${world}, ${whole ? "whole" : "mixed"}`;
  }
}

beforeAll(async () => {
  version("a");
  version("b");
  server = await serve(() => join(root, live), 0);
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  rmSync(root, { recursive: true });
});

test("a returning visitor gets each version whole at the next visit: A, B, and A again after a rollback", async () => {
  const visitor = new Visitor();
  live = "a";
  expect(await visitor.visit()).toBe("code a, world a, whole");
  visitor.asked.length = 0;
  expect(await visitor.visit()).toBe("code a, world a, whole");
  expect(visitor.asked, "a repeat visit downloads nothing again").toEqual([304, 304, 304]);
  live = "b";
  expect(await visitor.visit()).toBe("code b, world b, whole");
  live = "a";
  expect(await visitor.visit()).toBe("code a, world a, whole");
});

test("a tab left open over a deployment can never use a mixed world: its manifest's hash refuses it", async () => {
  const visitor = new Visitor();
  live = "a";
  const { sha256 } = JSON.parse((await visitor.get("/manifest.json")).body);
  live = "b";
  const { status, body } = await visitor.get("/ground.glb");
  expect(status).toBe(200);
  expect(createHash("sha256").update(body).digest("hex")).not.toBe(sha256);
  const gone = await visitor.get("/assets/main-a.js");
  expect(gone.status, "a script of the earlier version is an honest 404").toBe(404);
});
