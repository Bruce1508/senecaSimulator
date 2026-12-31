import { createHash, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

/** A stand-in for Google on this machine: the same protocol, made-up people, and mistakes to order. Never deployed. */

export const PEOPLE = {
  ada: { sub: "100000000000000000001", email: "ada@example.com", email_verified: true },
  lin: { sub: "100000000000000000002", email: "lin@example.com", email_verified: true },
  sam: { sub: "100000000000000000003", email: "sam@example.com", email_verified: false },
} as const;

/** Anyone else who is asked for by a name is made up on the spot, so that tests running at once need not share one. */
const person = (name: string) =>
  name in PEOPLE
    ? PEOPLE[name as keyof typeof PEOPLE]
    : { sub: sha256(name), email: `${name}@example.com`, email_verified: true };
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export type Fault = "issuer" | "audience" | "nonce" | "expired" | "signature" | "token" | "down";

export interface Issuer {
  readonly url: string;
  /** What is wrong with the next answers. */
  fault: Fault | undefined;
  readonly server: Server;
}

export const CLIENT = { clientId: "local-client", clientSecret: "local-client-secret" } as const;

const page = (links: string) => `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>Pretend provider</title>
<style>body{font:18px system-ui;max-width:26rem;margin:15vh auto;padding:0 1rem}a{display:block;padding:.6rem 0}</style>
<h1>Pretend provider</h1><p>Local testing only. Choose who to be.</p>${links}</html>`;

export async function startIssuer(port = 0): Promise<Issuer> {
  const [real, forged] = await Promise.all([generateKeyPair("RS256"), generateKeyPair("RS256")]);
  const jwk = { ...(await exportJWK(real.publicKey)), kid: "local", alg: "RS256", use: "sig" };
  const codes = new Map<string, { name: string; nonce: string; asked: string; back: string }>();
  let url = "";
  const issuer = { fault: undefined as Fault | undefined };

  async function idToken(name: string, nonce: string): Promise<string> {
    const { fault } = issuer;
    const now = Math.floor(Date.now() / 1000);
    const at = fault === "expired" ? now - 7200 : now;
    const { sub, ...claims } = person(name);
    return new SignJWT({ ...claims, nonce: fault === "nonce" ? "another" : nonce })
      .setProtectedHeader({ alg: "RS256", kid: "local" })
      .setIssuer(fault === "issuer" ? "http://localhost:1" : url)
      .setAudience(fault === "audience" ? "another-client" : CLIENT.clientId)
      .setSubject(sub)
      .setIssuedAt(at)
      .setExpirationTime(at + 3600)
      .sign(fault === "signature" ? forged.privateKey : real.privateKey);
  }

  const server = createServer(async (req, res) => {
    const asked = new URL(req.url ?? "/", url);
    const json = (body: object, status = 200) =>
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (issuer.fault === "down") return json({}, 503);
    if (asked.pathname === "/.well-known/openid-configuration")
      return json({
        issuer: url,
        authorization_endpoint: `${url}/authorize`,
        token_endpoint: `${url}/token`,
        jwks_uri: `${url}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
      });
    if (asked.pathname === "/jwks") return json({ keys: [jwk] });
    if (asked.pathname === "/authorize") {
      const q = asked.searchParams;
      const as = q.get("as");
      if (as === null) {
        const link = (who: string, text: string) =>
          `<a href="${`${asked.pathname}${asked.search}&as=${who}`.replaceAll("&", "&amp;")}">${text}</a>`;
        const people = Object.entries(PEOPLE).map(([who, { email }]) => link(who, email));
        return res
          .writeHead(200, { "Content-Type": "text/html" })
          .end(page([...people, link("nobody", "Cancel")].join("")));
      }
      const back = new URL(q.get("redirect_uri") ?? "");
      back.searchParams.set("state", q.get("state") ?? "");
      if (as !== "nobody") {
        const code = randomUUID();
        codes.set(code, {
          name: as,
          nonce: q.get("nonce") ?? "",
          asked: q.get("code_challenge") ?? "",
          back: q.get("redirect_uri") ?? "",
        });
        back.searchParams.set("code", code);
      } else back.searchParams.set("error", "access_denied");
      return res.writeHead(302, { Location: back.href }).end();
    }
    if (asked.pathname === "/token") {
      const body = new URLSearchParams(Buffer.concat(await req.toArray()).toString());
      const code = body.get("code") ?? "";
      const given = codes.get(code);
      codes.delete(code);
      const verifier = createHash("sha256")
        .update(body.get("code_verifier") ?? "")
        .digest("base64url");
      if (
        issuer.fault === "token" ||
        given === undefined ||
        verifier !== given.asked ||
        body.get("redirect_uri") !== given.back ||
        body.get("client_id") !== CLIENT.clientId ||
        body.get("client_secret") !== CLIENT.clientSecret
      )
        return json({ error: "invalid_grant" }, 400);
      return json({
        access_token: randomUUID(),
        token_type: "Bearer",
        expires_in: 3600,
        id_token: await idToken(given.name, given.nonce),
      });
    }
    return json({}, 404);
  });
  await new Promise<void>((ready) => server.listen(port, "127.0.0.1", ready));
  url = `http://localhost:${(server.address() as AddressInfo).port}`;
  return Object.assign(issuer, { url, server });
}
