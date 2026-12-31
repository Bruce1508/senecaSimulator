import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import MongoStore from "connect-mongo";
import express, { type CookieOptions, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import session from "express-session";
import { MongoError, MongoServerError, ObjectId } from "mongodb";
import { isAppearance, nickname } from "./codec.ts";
import type { Config } from "./config.ts";
import type { Store, Transaction, User } from "./db.ts";
import { Cancelled, type Challenge, challenge, Provider } from "./provider.ts";

declare module "express-session" {
  /** Written once, at sign-in: a session that is never changed cannot be stored again after it has been revoked. */
  interface SessionData {
    userId: string;
    issuedAt: number;
    csrf: string;
    hint: string | null;
  }
}

const MINUTE_MS = 60_000;
export const LIFE = {
  login_ms: 10 * MINUTE_MS,
  proof_ms: 5 * MINUTE_MS,
  idle_ms: 24 * 60 * MINUTE_MS,
  session_ms: 7 * 24 * 60 * MINUTE_MS,
} as const;

/** Requests from one address, which a whole campus can share: sign-ins in ten minutes, and everything in one. */
export const LIMITS = { logins: 100, requests: 240 } as const;

const CALLBACK = "/v1/auth/google/callback";
const SESSION_COOKIE = "__Host-playseneca";
const LOGIN_COOKIE = "__Host-playseneca-login";
const COOKIE = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;

type Outcome =
  "done" | "cancelled" | "expired" | "cookies" | "failed" | "confirm" | "other-account";
type Context = NonNullable<Transaction["context"]>;

/** An answer that is not the one asked for; `code` is all the page is told. */
class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  readonly more: object;
  constructor(status: number, code: string, more: object = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.more = more;
  }
}

/** An error for the log. MongoDB's own words can quote the document, and with it whose it is. */
const named = (error: unknown) =>
  error instanceof MongoError
    ? `${error.name} ${error.code ?? ""}`
    : error instanceof Error
      ? `${error.name}: ${error.message}`
      : "unknown";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const same = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
const after = (ms: number) => new Date(Date.now() + ms);

function cookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** The body's fields, or a refusal unless it is an object with none but `allowed`. */
function fields(req: Request, ...allowed: string[]): Record<string, unknown> {
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body))
    throw new Refusal(400, "invalid");
  if (Object.keys(body).some((key) => !allowed.includes(key))) throw new Refusal(400, "invalid");
  return body as Record<string, unknown>;
}

function contextOf(value: unknown): Context {
  if (value !== "title" && value !== "pause") throw new Refusal(400, "invalid");
  return value;
}

export interface Options {
  readonly limits?: { readonly logins: number; readonly requests: number };
  readonly log?: (line: object) => void;
}

export function createApp(config: Config, store: Store, options: Options = {}): express.Express {
  const { users, sessions, transactions, deletions } = store;
  const { limits = LIMITS, log = (line) => console.log(JSON.stringify(line)) } = options;
  const provider = new Provider(config);
  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");
  app.set("trust proxy", config.proxyHops);

  app.use((req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      ...(config.env === "local" ? {} : { "Strict-Transport-Security": "max-age=31536000" }),
      "X-Content-Type-Options": "nosniff",
      Vary: "Origin",
    });
    const begun = performance.now();
    // The path without its query: the callback's holds the provider's code.
    const { method, path } = req;
    res.on("finish", () =>
      log({
        method,
        path,
        status: res.statusCode,
        ms: Math.round(performance.now() - begun),
        ...(res.locals.code === undefined ? {} : { code: res.locals.code }),
      }),
    );
    next();
  });

  app.use((req, res, next) => {
    const { origin } = req.headers;
    if (origin === config.web)
      res.set({
        "Access-Control-Allow-Origin": config.web,
        "Access-Control-Allow-Credentials": "true",
      });
    else if (origin !== undefined || !["GET", "HEAD"].includes(req.method))
      throw new Refusal(403, "origin");
    if (req.method !== "OPTIONS") return next();
    res
      .set({
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE",
        "Access-Control-Allow-Headers": "Content-Type, X-PlaySeneca, X-CSRF-Token",
        "Access-Control-Max-Age": "600",
      })
      .status(204)
      .end();
  });

  const limited = (windowMs: number, limit: number) =>
    rateLimit({
      windowMs,
      limit,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      // Its complaint about an address it cannot read would print that address.
      validate: { ip: false },
      handler: () => {
        throw new Refusal(429, "busy");
      },
    });
  app.use(limited(MINUTE_MS, limits.requests));
  // Counted apart, so that a rush of sign-ins cannot keep anybody from deleting.
  const loginsLimited = limited(10 * MINUTE_MS, limits.logins);
  const checksLimited = limited(10 * MINUTE_MS, limits.logins);

  app.get("/healthz", async (_req, res) => {
    await store.db.command({ ping: 1 });
    res.json({ ok: true });
  });

  app.use(
    session({
      name: SESSION_COOKIE,
      secret: [...config.sessionSecrets],
      // No lifetime: the browser drops it with its session, and the server ends it by the times in LIFE.
      cookie: COOKIE,
      resave: false,
      saveUninitialized: false,
      store: new MongoStore({
        client: store.client,
        dbName: config.mongo.db,
        collectionName: "sessions",
        ttl: LIFE.idle_ms / 1000,
        autoRemove: "disabled",
        stringify: false,
        transformId: sha256,
      }),
    }),
  );
  app.use((req, _res, next) => {
    if (["POST", "PATCH", "DELETE"].includes(req.method) && !req.is("application/json"))
      throw new Refusal(415, "invalid");
    next();
  });
  app.use(express.json({ limit: "2kb" }));

  interface Account {
    readonly user: User;
    readonly csrf: string;
    readonly hint: string | null;
    readonly sessionKey: string;
  }

  const endSession = (req: Request, res: Response) =>
    new Promise<void>((done, failed) =>
      req.session.destroy((error: unknown) => {
        if (error) return failed(error);
        res.clearCookie(SESSION_COOKIE, COOKIE);
        done();
      }),
    );

  /** Who this request is from. A session past its time, or whose account is gone, ends here. */
  async function accountOf(req: Request, res: Response): Promise<Account | undefined> {
    const { userId, issuedAt = 0, csrf = "", hint = null } = req.session;
    if (userId === undefined) return undefined;
    const user =
      Date.now() < issuedAt + LIFE.session_ms
        ? await users.findOne({ _id: new ObjectId(userId) })
        : null;
    if (user !== null) return { user, csrf, hint, sessionKey: sha256(req.sessionID) };
    await endSession(req, res);
    return undefined;
  }

  function checkCsrf(req: Request, csrf: string | undefined): void {
    const sent = req.get("X-CSRF-Token");
    if (csrf === undefined || sent === undefined || !same(sent, csrf))
      throw new Refusal(403, "csrf");
  }

  /** The account a change is for. */
  async function owner(req: Request, res: Response): Promise<Account> {
    const account = await accountOf(req, res);
    if (account === undefined) throw new Refusal(401, "signed-out");
    checkCsrf(req, account.csrf);
    return account;
  }

  const profile = (user: User, { csrf, hint }: Pick<Account, "csrf" | "hint">) => ({
    signedIn: true,
    account: user._id.toHexString(),
    nickname: user.nickname,
    appearanceCode: user.appearanceCode,
    revision: user.revision,
    hint,
    csrf,
  });

  /** Keeps a new login for this browser and answers with the provider's address. */
  async function leave(
    req: Request,
    res: Response,
    about: Pick<Transaction, "kind" | "userId" | "sessionKey"> & { context: Context },
  ): Promise<void> {
    const asked = challenge();
    const url = await provider.address(asked).catch((error: unknown) => {
      log({ provider: String(error) });
      throw new Refusal(503, "provider");
    });
    // One value for the browser, so that a second tab does not end the first one's login.
    const known = cookie(req, LOGIN_COOKIE);
    const browser = known !== undefined && /^[\w-]{43}$/.test(known) ? known : secret();
    const { state, nonce, verifier } = asked;
    await transactions.insertOne({
      ...about,
      _id: sha256(state),
      browser: sha256(browser),
      nonce,
      verifier,
      createdAt: new Date(),
      expiresAt: after(LIFE.login_ms),
    });
    const kept: CookieOptions = { ...COOKIE, maxAge: LIFE.login_ms };
    res.cookie(LOGIN_COOKIE, browser, kept).json({ url });
  }

  app.get("/v1/session", async (req, res) => {
    const account = await accountOf(req, res);
    res.json(account === undefined ? { signedIn: false } : profile(account.user, account));
  });

  app.post("/v1/auth/google/start", loginsLimited, async (req, res) => {
    if (req.get("X-PlaySeneca") !== "1") throw new Refusal(403, "csrf");
    await leave(req, res, { kind: "login", context: contextOf(fields(req, "context").context) });
  });

  app.post("/v1/me/reauth", checksLimited, async (req, res) => {
    const { user, sessionKey } = await owner(req, res);
    const context = contextOf(fields(req, "context").context);
    await leave(req, res, { kind: "delete", userId: user._id, sessionKey, context });
  });

  /** The user with this identity, made if there is none. A sign-in begun before the account was deleted makes none. */
  async function enter(issuer: string, subject: string, begun: Date): Promise<ObjectId> {
    const now = new Date();
    const made = {
      nickname: null,
      appearanceCode: null,
      revision: 0,
      createdAt: now,
      updatedAt: now,
    };
    const add = () =>
      users.updateOne({ issuer, subject }, { $setOnInsert: made }, { upsert: true });
    const { upsertedId } = await add().catch((error: unknown) => {
      // Two first sign-ins at once: the unique index let one of them in, and this one finds it.
      if (error instanceof MongoServerError && error.code === 11_000) return add();
      throw error;
    });
    // Asked after the user is there: whichever way the two cross, a deletion that came later is seen.
    const gone = await deletions.findOne({ _id: sha256(`${issuer} ${subject}`) });
    if (gone !== null && gone.deletedAt >= begun) {
      if (upsertedId !== null) await users.deleteOne({ _id: upsertedId });
      throw new Error("the account was deleted while this sign-in was open");
    }
    const user = await users.findOne({ issuer, subject });
    if (user === null) throw new Error("the account was deleted while this sign-in ended");
    return user._id;
  }

  async function arrive(req: Request, tx: Transaction, res: Response): Promise<Outcome> {
    const { nonce = "", verifier = "" } = tx;
    const query = req.originalUrl.slice(req.path.length);
    const asked: Challenge = { state: String(req.query.state), nonce, verifier };
    const { issuer, subject, hint } = await provider.identity(query, asked);
    if (tx.kind === "delete") {
      const account = await accountOf(req, res);
      if (
        account === undefined ||
        tx.userId === undefined ||
        !account.user._id.equals(tx.userId) ||
        account.sessionKey !== tx.sessionKey
      )
        return "expired";
      const { user, sessionKey } = account;
      if (user.issuer !== issuer || user.subject !== subject) return "other-account";
      await transactions.insertOne({
        _id: sha256(secret()),
        kind: "proof",
        userId: user._id,
        sessionKey,
        createdAt: new Date(),
        expiresAt: after(LIFE.proof_ms),
      });
      return "confirm";
    }
    const userId = await enter(issuer, subject, tx.createdAt);
    // A new id for the new identity; the session that was here, if any, is gone.
    await new Promise<void>((done, failed) =>
      req.session.regenerate((error: unknown) => (error ? failed(error) : done())),
    );
    Object.assign(req.session, {
      userId: userId.toHexString(),
      issuedAt: Date.now(),
      csrf: secret(),
      hint: hint ?? null,
    });
    await new Promise<void>((done, failed) =>
      req.session.save((error: unknown) => (error ? failed(error) : done())),
    );
    return "done";
  }

  app.get(CALLBACK, async (req, res) => {
    // Only ever one page of the game, and only one of these words: nothing of the request goes into the address.
    const back = (outcome: Outcome, context: Context = "title") => {
      if (outcome !== "done" && outcome !== "confirm") res.locals.code = outcome;
      res.redirect(303, `${config.web}/signin/#${outcome}-${context}`);
    };
    const browser = cookie(req, LOGIN_COOKIE);
    if (browser === undefined) return back("cookies");
    const { state } = req.query;
    const tx =
      typeof state === "string"
        ? await transactions.findOneAndDelete({
            _id: sha256(state),
            browser: sha256(browser),
            expiresAt: { $gt: new Date() },
          })
        : null;
    if (tx === null) return back("expired");
    try {
      back(await arrive(req, tx, res), tx.context);
    } catch (error: unknown) {
      if (error instanceof Cancelled) return back("cancelled", tx.context);
      log({ callback: named(error) });
      back("failed", tx.context);
    }
  });

  app.patch("/v1/me", async (req, res) => {
    const account = await owner(req, res);
    if (!config.writes) throw new Refusal(503, "paused");
    const { user } = account;
    const { revision, ...asked } = fields(req, "revision", "nickname", "appearanceCode");
    if (!Number.isSafeInteger(revision) || Object.keys(asked).length === 0)
      throw new Refusal(400, "invalid");
    const change: Partial<Pick<User, "nickname" | "appearanceCode">> = {};
    if ("nickname" in asked) {
      const name = nickname(asked.nickname);
      if (name === undefined) throw new Refusal(400, "nickname");
      change.nickname = name;
    }
    if ("appearanceCode" in asked) {
      if (!isAppearance(asked.appearanceCode)) throw new Refusal(400, "invalid");
      // Saved by a newer game than this server knows: it must not be replaced by what an older one offers.
      if (user.appearanceCode !== null && !isAppearance(user.appearanceCode))
        throw new Refusal(409, "newer", { profile: profile(user, account) });
      change.appearanceCode = asked.appearanceCode;
    }
    const updated = await users.findOneAndUpdate(
      { _id: user._id, revision: revision as number },
      { $set: { ...change, updatedAt: new Date() }, $inc: { revision: 1 } },
      { returnDocument: "after" },
    );
    if (updated !== null) return void res.json(profile(updated, account));
    const current = await users.findOne({ _id: user._id });
    if (current === null) throw new Refusal(401, "signed-out");
    throw new Refusal(409, "conflict", { profile: profile(current, account) });
  });

  app.post("/v1/logout", async (req, res) => {
    fields(req);
    if (req.session.userId !== undefined) {
      checkCsrf(req, req.session.csrf);
      await endSession(req, res);
    }
    res.status(204).end();
  });

  app.delete("/v1/me", async (req, res) => {
    const { userId, csrf, issuedAt = 0 } = req.session;
    if (userId === undefined) throw new Refusal(401, "signed-out");
    if (Date.now() >= issuedAt + LIFE.session_ms) {
      await endSession(req, res);
      throw new Refusal(401, "signed-out");
    }
    checkCsrf(req, csrf);
    if (fields(req, "confirm").confirm !== "delete") throw new Refusal(400, "invalid");
    const _id = new ObjectId(userId);
    const user = await users.findOne({ _id });
    // Without a user this repeats a deletion that did not finish: what is left of it needs no new proof.
    if (user !== null) {
      const proof = {
        kind: "proof",
        userId: _id,
        sessionKey: sha256(req.sessionID),
        expiresAt: { $gt: new Date() },
      } as const;
      if ((await transactions.findOne(proof)) === null) throw new Refusal(403, "reauth");
      const deletedAt = new Date();
      await deletions.updateOne(
        { _id: sha256(`${user.issuer} ${user.subject}`) },
        { $set: { deletedAt, expiresAt: after(LIFE.login_ms) } },
        { upsert: true },
      );
      // First: from here on no session of the account is accepted, whatever happens to the rest.
      await users.deleteOne({ _id });
    }
    await transactions.deleteMany({ userId: _id });
    await sessions.deleteMany({ "session.userId": userId });
    await endSession(req, res);
    res.status(204).end();
  });

  app.use(() => {
    throw new Refusal(404, "not-found");
  });
  app.use((error: unknown, req: Request, res: Response, next: express.NextFunction) => {
    // A session revoked by another request while this one ran cannot be kept alive; its answer is already on its way.
    if (res.headersSent) return log({ late: named(error) });
    if (!(error instanceof Error)) return next(error);
    const refused =
      error instanceof Refusal
        ? error
        : // What express.json refuses: not JSON, too large, or in an encoding it does not know.
          "status" in error && typeof error.status === "number" && error.status < 500
          ? new Refusal(error.status, "invalid")
          : new Refusal(500, "server");
    if (refused.status === 500) log({ error: named(error) });
    res.locals.code = refused.code;
    // The provider's code must not stay in the address bar, whatever went wrong before the login was looked at.
    if (req.path === CALLBACK) return res.redirect(303, `${config.web}/signin/#failed-title`);
    res.status(refused.status).json({ error: refused.code, ...refused.more });
  });
  return app;
}
