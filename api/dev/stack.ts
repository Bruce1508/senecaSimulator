import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttp, request } from "node:http";
import { createServer as createHttps } from "node:https";
import { connect as dial } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createApp } from "../src/app.ts";
import { readConfig } from "../src/config.ts";
import { connect, prepare } from "../src/db.ts";
import { CLIENT, startIssuer } from "./issuer.ts";
import { startMongod } from "./mongod.ts";

/**
 * `node dev/stack.ts`: everything accounts need, on this machine and gone when it stops (docs/AUTH.md). It puts https in
 * front of the game that `--game` serves over http, at https://localhost:8443, and the account server beside it at
 * https://localhost:8444. With `--proxy <port>` they are https://playseneca.test and https://api.playseneca.test instead,
 * for a browser that uses that port as its proxy: two hosts of one site, as in production,
 * and https://www.playseneca.test shows the game too.
 */
const { game, proxy } = parseArgs({
  options: { game: { type: "string", default: "4340" }, proxy: { type: "string" } },
}).values;
const [WEB_PORT, API_PORT, ISSUER_PORT] = [8443, 8444, 8445];
const [web, api] =
  proxy === undefined
    ? [`https://localhost:${WEB_PORT}`, `https://localhost:${API_PORT}`]
    : ["https://playseneca.test", "https://api.playseneca.test"];

function certificate(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), "playseneca-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  try {
    execFileSync(
      "openssl",
      [
        ..."req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext".split(" "),
        "subjectAltName=DNS:localhost,DNS:playseneca.test,DNS:www.playseneca.test,DNS:api.playseneca.test",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore" },
    );
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const tls = certificate();
const [mongod, issuer] = await Promise.all([startMongod(), startIssuer(ISSUER_PORT)]);
const config = readConfig({
  APP_ENV: "local",
  WEB_ORIGIN: web,
  API_ORIGIN: api,
  MONGODB_URI: mongod.getUri(),
  MONGODB_DB: "playseneca_local",
  SESSION_SECRET: "only-for-this-machine-0123456789abcdef",
  GOOGLE_CLIENT_ID: CLIENT.clientId,
  GOOGLE_CLIENT_SECRET: CLIENT.clientSecret,
  OIDC_ISSUER: issuer.url,
});
const store = await connect(config.mongo);
await prepare(store);
const limits = { logins: 10_000, requests: 100_000 };
createHttps(tls, createApp(config, store, { limits })).listen(API_PORT, "127.0.0.1");

createHttps(tls, (req, res) => {
  const { method, url, headers } = req;
  const forward = request(
    { host: "127.0.0.1", port: game, method, path: url, headers },
    (found) => {
      res.writeHead(found.statusCode ?? 502, found.headers);
      found.pipe(res);
    },
  );
  forward.on("error", () => res.writeHead(502).end("the game is not being served"));
  req.pipe(forward);
}).listen(WEB_PORT, "127.0.0.1");

if (proxy !== undefined) {
  const ports: Readonly<Record<string, number>> = {
    "playseneca.test:443": WEB_PORT,
    "www.playseneca.test:443": WEB_PORT,
    "api.playseneca.test:443": API_PORT,
  };
  // The provider's pages are plain http, which a browser asks a proxy for by their whole address.
  createHttp((req, res) => {
    const to = URL.parse(req.url ?? "");
    if (to?.origin !== issuer.url) return res.writeHead(403).end();
    const path = `${to.pathname}${to.search}`;
    request({ host: "127.0.0.1", port: ISSUER_PORT, path, headers: req.headers }, (found) => {
      res.writeHead(found.statusCode ?? 502, found.headers);
      found.pipe(res);
    }).end();
  })
    .on("connect", (req, socket) => {
      const port = ports[req.url ?? ""];
      if (port === undefined) return socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      const there = dial(port, "127.0.0.1", () => {
        socket.write("HTTP/1.1 200 OK\r\n\r\n");
        there.pipe(socket).pipe(there);
      });
      there.on("error", () => socket.destroy());
      socket.on("error", () => there.destroy());
    })
    .listen(Number(proxy), "127.0.0.1");
}
console.log(`the game: ${web}/  the account server: ${api}/healthz`);
const stop = async () => {
  await store.client.close();
  await mongod.stop();
  process.exit();
};
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void stop());
