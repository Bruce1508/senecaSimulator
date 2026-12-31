import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, normalize, resolve } from "node:path";

/** `node release/serve.ts <dir> [port]`: serves a packaged folder as Cloudflare Pages would (docs/RELEASE.md). */

const TYPES: Readonly<Record<string, string>> = {
  ".bin": "application/octet-stream",
  ".css": "text/css; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".html": "text/html; charset=utf-8",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
};

/** The headers a `_headers` file gives `path`: every rule that matches, in order. */
export function headersFor(rules: string, path: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let matches = false;
  for (const line of rules.split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    if (/^\S/.test(line)) {
      const pattern = line.trim();
      matches = pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : path === pattern;
    } else if (matches) {
      const at = line.indexOf(":");
      headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
    }
  }
  return headers;
}

/** The path of the file a request names; one that cannot be read names no file, and is answered as such. */
function pathOf(url: string): string {
  try {
    return decodeURIComponent(new URL(url, "http://local").pathname);
  } catch {
    return "";
  }
}

function read(dir: string, path: string): Buffer | undefined {
  const file = join(dir, normalize(path));
  // The host reads this file itself and never serves it.
  if (path === "/_headers" || path === "") return undefined;
  try {
    return lstatSync(file).isFile() ? readFileSync(file) : undefined;
  } catch {
    return undefined;
  }
}

/** Serves the folder `dir()` names at each request: a rollback is a different answer. */
export function serve(dir: () => string, port: number): Promise<Server> {
  const server = createServer((request, response) => {
    const path = pathOf(request.url ?? "/");
    const root = resolve(dir());
    const file = path.endsWith("/") ? `${path}index.html` : path;
    const found = read(root, file);
    const body = found ?? read(root, "/404.html") ?? Buffer.from("Not found");
    const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
    const headers = {
      "cache-control": "public, max-age=0, must-revalidate",
      "content-type":
        TYPES[found === undefined ? ".html" : extname(file)] ?? "application/octet-stream",
      etag,
      ...headersFor(read(root, "/./_headers")?.toString("utf8") ?? "", path),
    };
    if (found !== undefined && request.headers["if-none-match"] === etag)
      return response.writeHead(304, headers).end();
    response
      .writeHead(found === undefined ? 404 : 200, { ...headers, "content-length": body.length })
      .end(request.method === "HEAD" ? undefined : body);
  });
  return new Promise((done) => server.listen(port, "127.0.0.1", () => done(server)));
}

if (import.meta.main) {
  const [dir = "dist-release", port = "4321"] = process.argv.slice(2);
  await serve(() => dir, Number(port));
  console.log(`${resolve(dir)} on http://127.0.0.1:${port}/`);
}
