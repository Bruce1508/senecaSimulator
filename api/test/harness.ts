import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { CLIENT, type Issuer, startIssuer } from "../dev/issuer.ts";
import { startMongod } from "../dev/mongod.ts";
import { createApp, type Options } from "../src/app.ts";
import { type Config, readConfig } from "../src/config.ts";
import { connect, prepare, type Store } from "../src/db.ts";

export const WEB = "https://playseneca.test";
export const API = "https://api.playseneca.test";
export const CODE = "1.000000000000000000";
export const OTHER = "1.100000000000000000";

export interface Bench {
  readonly config: Config;
  readonly store: Store;
  readonly issuer: Issuer;
  readonly logs: string[];
  /** Starts one more server on the same database, as `options` says. */
  serve(options?: Options, env?: Record<string, string>): Promise<Host>;
  close(): Promise<void>;
}

export interface Host {
  /** A browser of its own: it keeps cookies, and forgets those that expire. */
  browser(): Browser;
}

export interface Reply {
  readonly status: number;
  readonly headers: Headers;
  // biome-ignore lint/suspicious/noExplicitAny: a test reads what the server claims to send
  readonly body: any;
}

export class Browser {
  readonly cookies = new Map<string, string>();
  readonly #at: string;
  csrf = "";

  constructor(at: string) {
    this.#at = at;
  }

  /** A browser with the same cookies: a second tab, or a thief's copy. */
  copy(): Browser {
    const copy = new Browser(this.#at);
    for (const [name, value] of this.cookies) copy.cookies.set(name, value);
    copy.csrf = this.csrf;
    return copy;
  }

  /** Asks as the game's script does. */
  ask(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    return this.#send(method, path, { Origin: WEB, ...headers }, body);
  }

  async #send(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ): Promise<Reply> {
    const answer = await fetch(`${this.#at}${path}`, {
      method,
      redirect: "manual",
      headers: {
        // What the one proxy in front of the server says (TRUST_PROXY_HOPS is 1).
        "X-Forwarded-Proto": "https",
        Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(this.csrf === "" ? {} : { "X-CSRF-Token": this.csrf }),
        "X-PlaySeneca": "1",
        ...headers,
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    for (const line of answer.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split("; ");
      const at = pair.indexOf("=");
      const gone = attributes.some((a) => a === "Expires=Thu, 01 Jan 1970 00:00:00 GMT");
      if (gone) this.cookies.delete(pair.slice(0, at));
      else this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const text = await answer.text();
    return {
      status: answer.status,
      headers: answer.headers,
      body: text.startsWith("{") ? JSON.parse(text) : text,
    };
  }

  /** Opens `path` as a page: a browser names no origin then. */
  navigate(path: string): Promise<Reply> {
    return this.#send("GET", path, {});
  }

  /** Follows `url` to the provider as `person`, and answers with the path that leads back to the server. */
  async choose(url: string, person: string): Promise<string> {
    const answer = await fetch(`${url}&as=${person}`, { redirect: "manual" });
    const back = answer.headers.get("location") ?? "";
    assert.ok(back.startsWith(`${API}/v1/auth/google/callback?`), back);
    return back.slice(API.length);
  }

  async start(path = "/v1/auth/google/start", context = "title"): Promise<string> {
    const { status, body } = await this.ask("POST", path, { context });
    assert.equal(status, 200, JSON.stringify(body));
    return body.url;
  }

  /** Opens the way back, as a page and not as a script does, and answers with the page it ends on. */
  async land(back: string): Promise<string> {
    const { status, headers } = await this.navigate(back);
    assert.equal(status, 303);
    return (headers.get("location") ?? "").replace(`${WEB}/signin/#`, "");
  }

  async signIn(person: string): Promise<Reply["body"]> {
    assert.equal(await this.land(await this.choose(await this.start(), person)), "done-title");
    return this.session();
  }

  async session(): Promise<Reply["body"]> {
    const { status, body } = await this.ask("GET", "/v1/session");
    assert.equal(status, 200);
    this.csrf = body.csrf ?? "";
    return body;
  }

  /** Checks the account's owner again, as `person`. */
  async prove(person: string): Promise<string> {
    return this.land(await this.choose(await this.start("/v1/me/reauth"), person));
  }
}

export async function bench(): Promise<Bench> {
  const [mongod, issuer] = await Promise.all([startMongod(), startIssuer()]);
  const env = {
    APP_ENV: "local",
    WEB_ORIGIN: WEB,
    API_ORIGIN: API,
    TRUST_PROXY_HOPS: "1",
    MONGODB_URI: mongod.getUri(),
    MONGODB_DB: "api_test_local",
    SESSION_SECRET: "a-secret-for-tests-only-0123456789",
    GOOGLE_CLIENT_ID: CLIENT.clientId,
    GOOGLE_CLIENT_SECRET: CLIENT.clientSecret,
    OIDC_ISSUER: issuer.url,
  };
  const config = readConfig(env);
  const store = await connect(config.mongo);
  await prepare(store);
  const logs: string[] = [];
  const servers: Server[] = [];
  return {
    config,
    store,
    issuer,
    logs,
    async serve(options = {}, more = {}) {
      const app = createApp(readConfig({ ...env, ...more }), store, {
        limits: { logins: 1000, requests: 10_000 },
        log: (line) => logs.push(JSON.stringify(line)),
        ...options,
      });
      const server = await new Promise<Server>((ready) => {
        const s = app.listen(0, "127.0.0.1", () => ready(s));
      });
      servers.push(server);
      const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return { browser: () => new Browser(at) };
    },
    async close() {
      for (const server of [...servers, issuer.server]) {
        server.close();
        server.closeAllConnections();
      }
      await store.client.close();
      await mongod.stop();
    },
  };
}
