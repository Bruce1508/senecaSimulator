import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { MongoServerError, ObjectId } from "mongodb";
import type { Fault } from "../dev/issuer.ts";
import { LIFE } from "../src/app.ts";
import { prepare, SCHEMA } from "../src/db.ts";
import { API, type Bench, type Browser, bench, CODE, type Host, OTHER, WEB } from "./harness.ts";

let b: Bench;
let host: Host;
before(async () => {
  b = await bench();
  host = await b.serve();
});
after(() => b.close());
beforeEach(async () => {
  b.issuer.fault = undefined;
  b.logs.length = 0;
  const { users, sessions, transactions, deletions } = b.store;
  await Promise.all([users, sessions, transactions, deletions].map((c) => c.deleteMany({})));
});

const as = async (person: "ada" | "lin" | "sam"): Promise<Browser> => {
  const browser = host.browser();
  await browser.signIn(person);
  return browser;
};
const users = () => b.store.users.find().toArray();

test("a first sign-in makes one empty profile, and the answer holds nothing of the provider's", async () => {
  const browser = host.browser();
  assert.deepEqual(await browser.session(), { signedIn: false });
  const profile = await browser.signIn("ada");
  const [user, ...more] = await users();
  assert.equal(more.length, 0);
  assert.deepEqual(profile, {
    signedIn: true,
    account: user?._id.toHexString(),
    nickname: null,
    appearanceCode: null,
    revision: 0,
    hint: "a•••@example.com",
    csrf: profile.csrf,
  });
  assert.equal(user?.subject, "100000000000000000001");
  assert.doesNotMatch(JSON.stringify(await users()), /example\.com/, "the address is not stored");
  assert.doesNotMatch(JSON.stringify(profile), /1000000000/, "no Google identifier in the answer");
});

test("an address that is not verified is not shown", async () => {
  assert.equal((await host.browser().signIn("sam")).hint, null);
});

test("signing in again finds the same profile and leaves it as it is", async () => {
  const first = await as("ada");
  await first.ask("PATCH", "/v1/me", { revision: 0, nickname: "Ada", appearanceCode: CODE });
  const again = await host.browser().signIn("ada");
  assert.deepEqual([again.nickname, again.appearanceCode, again.revision], ["Ada", CODE, 1]);
  assert.equal((await users()).length, 1);
});

test("many first sign-ins at once make one user", async () => {
  const profiles = await Promise.all(Array.from({ length: 8 }, () => host.browser().signIn("ada")));
  assert.equal(new Set(profiles.map(({ account }) => account)).size, 1);
  assert.equal((await users()).length, 1);
});

test("the session's cookie is host-only, and its id and the login's are stored only as hashes", async () => {
  const browser = host.browser();
  const { headers, body } = await browser.ask("POST", "/v1/auth/google/start", {
    context: "title",
  });
  const login = headers.getSetCookie()[0] ?? "";
  assert.match(
    login,
    /^__Host-playseneca-login=[\w-]{43}; Max-Age=600; Path=\/; Expires=.*; HttpOnly; Secure; SameSite=Lax$/,
  );
  const state = new URL(body.url).searchParams.get("state") ?? "";
  const kept = JSON.stringify(await b.store.transactions.find().toArray());
  assert.ok(kept.includes(createHash("sha256").update(state).digest("hex")));
  assert.ok(
    !kept.includes(state) && !kept.includes(browser.cookies.get("__Host-playseneca-login") ?? "?"),
  );

  const back = await browser.choose(body.url, "ada");
  const landed = await browser.ask("GET", back);
  const cookie =
    landed.headers.getSetCookie().find((c) => c.startsWith("__Host-playseneca=")) ?? "";
  assert.match(cookie, /^__Host-playseneca=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
  const id =
    decodeURIComponent(cookie.split(/[=;]/)[1] ?? "")
      .slice(2)
      .split(".")[0] ?? "";
  const stored = JSON.stringify(await b.store.sessions.find().toArray());
  assert.ok(id.length >= 32 && !stored.includes(id));
  assert.ok(stored.includes(createHash("sha256").update(id).digest("hex")));
});

test("the provider is asked for no more than it takes: PKCE, state, nonce, and an address to choose by", async () => {
  const url = new URL(await host.browser().start());
  const q = Object.fromEntries(url.searchParams);
  assert.equal(q.scope, "openid email");
  assert.equal(q.code_challenge_method, "S256");
  assert.equal(q.redirect_uri, `${API}/v1/auth/google/callback`);
  assert.equal(q.prompt, "select_account");
  for (const random of [q.state, q.nonce, q.code_challenge]) assert.ok((random ?? "").length >= 43);
});

test("a login ends once, in the browser that began it, and in time", async () => {
  const browser = host.browser();
  const back = await browser.choose(await browser.start(), "ada");
  assert.equal(
    await host.browser().land(back),
    "cookies-title",
    "a browser with no login of its own",
  );
  const other = host.browser();
  await other.start();
  assert.equal(await other.land(back), "expired-title", "another browser's login");
  assert.equal(await browser.land(back), "done-title");
  assert.equal(await browser.land(back), "expired-title", "replayed");

  const late = await browser.choose(await browser.start(), "ada");
  await b.store.transactions.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1) } });
  assert.equal(await browser.land(late), "expired-title");
  assert.equal(
    await browser.land("/v1/auth/google/callback?state=a&state=b&code=x"),
    "expired-title",
  );
  assert.equal(await browser.land("/v1/auth/google/callback"), "expired-title");
});

test("two tabs of one browser can each finish their login", async () => {
  const browser = host.browser();
  const [one, two] = [await browser.start(), await browser.start("/v1/auth/google/start", "pause")];
  assert.equal(await browser.land(await browser.choose(two, "ada")), "done-pause");
  assert.equal(await browser.land(await browser.choose(one, "ada")), "done-title");
});

test("cancelling is no error and makes nothing", async () => {
  const browser = host.browser();
  const url = await browser.start("/v1/auth/google/start", "pause");
  assert.equal(await browser.land(await browser.choose(url, "nobody")), "cancelled-pause");
  assert.deepEqual(await browser.session(), { signedIn: false });
  assert.equal((await users()).length, 0);
});

test("a token that is wrong in any way signs nobody in", async () => {
  const faults: Fault[] = ["issuer", "audience", "nonce", "expired", "signature", "token"];
  for (const fault of faults) {
    const browser = host.browser();
    const back = await browser.choose(await browser.start(), "ada");
    b.issuer.fault = fault;
    assert.equal(await browser.land(back), "failed-title", fault);
    b.issuer.fault = undefined;
    assert.deepEqual(await browser.session(), { signedIn: false }, fault);
  }
  assert.equal((await users()).length, 0);
});

test("a provider that cannot be reached is said to be so, and asked again the next time", async () => {
  const fresh = (await b.serve()).browser();
  b.issuer.fault = "down";
  const { status, body } = await fresh.ask("POST", "/v1/auth/google/start", { context: "title" });
  assert.deepEqual([status, body], [503, { error: "provider" }]);
  b.issuer.fault = undefined;
  await fresh.signIn("ada");
});

test("signing in changes the session's id, so one planted before is worth nothing", async () => {
  const browser = await as("ada");
  const planted = browser.copy();
  await browser.signIn("lin");
  assert.deepEqual(await planted.session(), { signedIn: false });
  assert.equal((await browser.session()).hint, "l•••@example.com");
});

test("only the game's own page may ask for anything", async () => {
  const browser = await as("ada");
  const body = { revision: 0, appearanceCode: CODE };
  const refused = async (what: string, status: number, ...ask: Parameters<Browser["ask"]>) => {
    const answer = await browser.ask(...ask);
    assert.equal(answer.status, status, what);
    assert.equal(answer.headers.get("cache-control"), "no-store", what);
    return answer;
  };
  for (const origin of [
    "https://evil.example",
    "null",
    "http://playseneca.test",
    `${WEB}.evil.example`,
  ]) {
    const { headers } = await refused(origin, 403, "PATCH", "/v1/me", body, { Origin: origin });
    assert.equal(headers.get("access-control-allow-origin"), null);
    await refused(origin, 403, "GET", "/v1/session", undefined, { Origin: origin });
    await refused(origin, 403, "OPTIONS", "/v1/me", undefined, { Origin: origin });
  }
  await refused("no token", 403, "PATCH", "/v1/me", body, { "X-CSRF-Token": "" });
  await refused("another token", 403, "PATCH", "/v1/me", body, { "X-CSRF-Token": "x".repeat(43) });
  await refused("logout without a token", 403, "POST", "/v1/logout", {}, { "X-CSRF-Token": "" });
  await refused(
    "delete without a token",
    403,
    "DELETE",
    "/v1/me",
    { confirm: "delete" },
    { "X-CSRF-Token": "" },
  );
  await refused("a form", 415, "PATCH", "/v1/me", "a=b", {
    "Content-Type": "application/x-www-form-urlencoded",
  });
  await refused("plain text", 415, "POST", "/v1/logout", "{}", { "Content-Type": "text/plain" });
  await refused("not JSON", 400, "PATCH", "/v1/me", "{");
  await refused("too much", 413, "PATCH", "/v1/me", { revision: 0, nickname: "x".repeat(4000) });
  await refused("no such page", 404, "GET", "/v1/users");
  await refused(
    "no custom header",
    403,
    "POST",
    "/v1/auth/google/start",
    { context: "title" },
    { "X-PlaySeneca": "" },
  );
  await refused("another way back", 400, "POST", "/v1/auth/google/start", {
    context: "https://evil.example",
  });
  assert.equal((await users())[0]?.revision, 0);

  const { status, headers } = await browser.ask("OPTIONS", "/v1/me");
  assert.equal(status, 204);
  assert.equal(headers.get("access-control-allow-origin"), WEB);
  assert.equal(headers.get("access-control-allow-credentials"), "true");
  assert.match(headers.get("vary") ?? "", /Origin/);
});

test("a change names what it changes and from which revision, and nothing else", async () => {
  const browser = await as("ada");
  const id = new ObjectId().toHexString();
  for (const wrong of [
    {},
    [],
    { revision: 0 },
    { appearanceCode: CODE },
    { revision: "0", appearanceCode: CODE },
    { revision: { $gte: 0 }, appearanceCode: CODE },
    { revision: 0, appearanceCode: { $set: 1 } },
    { revision: 0, appearanceCode: null },
    { revision: 0, appearanceCode: "1.zzzzzzzzzzzzzzzzzz" },
    { revision: 0, nickname: { $ne: null } },
    { revision: 0, nickname: "x".repeat(25) },
    { revision: 0, appearanceCode: CODE, account: id },
    { revision: 0, appearanceCode: CODE, _id: id, subject: "1" },
  ])
    assert.equal((await browser.ask("PATCH", "/v1/me", wrong)).status, 400, JSON.stringify(wrong));
  assert.equal((await users())[0]?.revision, 0);

  const named = await browser.ask("PATCH", "/v1/me", { revision: 0, nickname: " Ada " });
  assert.deepEqual([named.status, named.body.nickname, named.body.revision], [200, "Ada", 1]);
  const dressed = await browser.ask("PATCH", "/v1/me", { revision: 1, appearanceCode: CODE });
  assert.deepEqual([dressed.body.nickname, dressed.body.appearanceCode], ["Ada", CODE]);
  const unnamed = await browser.ask("PATCH", "/v1/me", { revision: 2, nickname: null });
  assert.deepEqual([unnamed.body.nickname, unnamed.body.appearanceCode], [null, CODE]);
});

test("of many changes from one revision one is made, and the others are shown it", async () => {
  const browser = await as("ada");
  const codes = Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? CODE : OTHER));
  const answers = await Promise.all(
    codes.map((appearanceCode) => browser.ask("PATCH", "/v1/me", { revision: 0, appearanceCode })),
  );
  const made = answers.filter(({ status }) => status === 200);
  assert.equal(made.length, 1);
  for (const { status, body } of answers.filter((a) => a !== made[0])) {
    assert.deepEqual([status, body.error], [409, "conflict"]);
    assert.equal(body.profile.appearanceCode, made[0]?.body.appearanceCode);
    assert.equal(body.profile.revision, 1);
  }
});

test("a look saved by a newer game is never replaced", async () => {
  const browser = await as("ada");
  await b.store.users.updateOne({}, { $set: { appearanceCode: "2.future", revision: 5 } });
  const { status, body } = await browser.ask("PATCH", "/v1/me", {
    revision: 5,
    appearanceCode: CODE,
  });
  assert.deepEqual([status, body.error, body.profile.appearanceCode], [409, "newer", "2.future"]);
  assert.equal(
    (await browser.ask("PATCH", "/v1/me", { revision: 5, nickname: "Ada" })).status,
    200,
  );
  assert.equal((await users())[0]?.appearanceCode, "2.future");
});

test("one account sees and changes nothing of another", async () => {
  const [ada, lin] = [await as("ada"), await as("lin")];
  await ada.ask("PATCH", "/v1/me", { revision: 0, nickname: "Ada", appearanceCode: CODE });
  assert.deepEqual((await lin.session()).nickname, null);
  // The cookies of one with the token of the other: what a stale tab would send after a switch.
  const stale = lin.copy();
  stale.csrf = ada.csrf;
  const mixed = await stale.ask("PATCH", "/v1/me", { revision: 0, appearanceCode: OTHER });
  assert.deepEqual([mixed.status, mixed.body], [403, { error: "csrf" }]);
  assert.equal((await lin.session()).appearanceCode, null);
  assert.equal((await ada.session()).appearanceCode, CODE);
});

test("writes can be paused while people can still read, leave and delete", async () => {
  const paused = (await b.serve({}, { CLOUD_WRITES: "off" })).browser();
  await paused.signIn("ada");
  const { status, body } = await paused.ask("PATCH", "/v1/me", { revision: 0, nickname: "Ada" });
  assert.deepEqual([status, body], [503, { error: "paused" }]);
  assert.equal(await paused.prove("ada"), "confirm-title");
  assert.equal((await paused.ask("DELETE", "/v1/me", { confirm: "delete" })).status, 204);
});

test("signing out ends the session for every copy of its cookie, and can be asked for again", async () => {
  const browser = await as("ada");
  const elsewhere = await as("ada");
  const copy = browser.copy();
  assert.equal((await browser.ask("POST", "/v1/logout", {})).status, 204);
  assert.equal(browser.cookies.has("__Host-playseneca"), false);
  assert.deepEqual(await copy.session(), { signedIn: false });
  assert.equal((await copy.ask("PATCH", "/v1/me", { revision: 0, nickname: "x" })).status, 401);
  assert.equal((await copy.ask("POST", "/v1/logout", {})).status, 204);
  assert.equal((await host.browser().ask("POST", "/v1/logout", {})).status, 204);
  assert.equal((await elsewhere.session()).signedIn, true, "another browser stays signed in");
});

test("requests still running when a session ends do not bring it back", async () => {
  for (let i = 0; i < 10; i++) {
    const browser = await as("ada");
    const copy = browser.copy();
    await Promise.all([
      ...Array.from({ length: 6 }, () => copy.ask("GET", "/v1/session")),
      browser.ask("POST", "/v1/logout", {}),
      ...Array.from({ length: 6 }, () => copy.ask("GET", "/v1/session")),
    ]);
    assert.equal(await b.store.sessions.countDocuments(), 0);
  }
});

test("a session ends after a day unused and after a week in any case, whatever the database has cleaned", async () => {
  const idle = await as("ada");
  await b.store.sessions.updateMany({}, { $set: { expires: new Date(Date.now() - 1) } });
  assert.deepEqual(await idle.session(), { signedIn: false });

  const old = await as("ada");
  await old.session();
  const [kept] = await b.store.sessions.find({ expires: { $gt: new Date() } }).toArray();
  const left =
    ((kept as unknown as { expires: Date }).expires.getTime() - Date.now()) / LIFE.idle_ms;
  assert.ok(left > 0.99 && left <= 1, `idle for ${left} of a day`);
  await b.store.sessions.updateMany(
    {},
    { $set: { "session.issuedAt": Date.now() - LIFE.session_ms - 1 } },
  );
  assert.equal((await old.ask("PATCH", "/v1/me", { revision: 0, nickname: "x" })).status, 401);
  assert.deepEqual(await old.session(), { signedIn: false });

  const late = await as("ada");
  assert.equal(await late.prove("ada"), "confirm-title");
  await b.store.sessions.updateMany(
    {},
    { $set: { "session.issuedAt": Date.now() - LIFE.session_ms - 1 } },
  );
  assert.equal((await late.ask("DELETE", "/v1/me", { confirm: "delete" })).status, 401);
  assert.equal((await users()).length, 1, "a session past its time deletes nothing");
});

test("deleting takes the owner, checked again, and a plain yes", async () => {
  const [ada, elsewhere, lin] = [await as("ada"), await as("ada"), await as("lin")];
  const remove = (browser: Browser) => browser.ask("DELETE", "/v1/me", { confirm: "delete" });
  assert.deepEqual((await remove(ada)).body, { error: "reauth" });
  assert.equal(await ada.prove("lin"), "other-account-title");
  assert.deepEqual((await remove(ada)).body, { error: "reauth" }, "someone else's check");
  assert.equal((await ada.session()).hint, "a•••@example.com", "the check signs nobody in or out");
  assert.equal(await ada.prove("ada"), "confirm-title");
  assert.equal((await users()).length, 2, "coming back deletes nothing by itself");
  assert.deepEqual((await remove(elsewhere)).body, { error: "reauth" }, "another session's check");
  assert.equal((await ada.ask("DELETE", "/v1/me", {})).status, 400);

  const copy = ada.copy();
  assert.equal((await remove(ada)).status, 204);
  assert.deepEqual(
    (await users()).map(({ subject }) => subject),
    ["100000000000000000002"],
  );
  for (const gone of [ada, copy, elsewhere])
    assert.deepEqual(await gone.session(), { signedIn: false });
  assert.equal(await b.store.sessions.countDocuments(), 1);
  assert.equal(await b.store.transactions.countDocuments(), 0);
  assert.equal((await lin.session()).signedIn, true);
});

test("a check for deleting expires, and does for no other session", async () => {
  const ada = await as("ada");
  await ada.prove("ada");
  await b.store.transactions.updateMany({ kind: "proof" }, { $set: { expiresAt: new Date(0) } });
  assert.equal((await ada.ask("DELETE", "/v1/me", { confirm: "delete" })).status, 403);

  const back = await ada.choose(await ada.start("/v1/me/reauth"), "ada");
  await ada.ask("POST", "/v1/logout", {});
  assert.equal(await ada.land(back), "expired-title");
  assert.deepEqual(
    await ada.session(),
    { signedIn: false },
    "a check for deleting signs nobody in",
  );
});

test("a sign-in begun before the deletion cannot bring the account back; a new one starts empty", async () => {
  const ada = await as("ada");
  await ada.ask("PATCH", "/v1/me", { revision: 0, nickname: "Ada", appearanceCode: CODE });
  const before = await ada.session();
  const tab = host.browser();
  const open = await tab.choose(await tab.start(), "ada");
  await ada.prove("ada");
  await ada.ask("DELETE", "/v1/me", { confirm: "delete" });
  assert.equal(await tab.land(open), "failed-title");
  assert.equal((await users()).length, 0);
  const again = await host.browser().signIn("ada");
  assert.notEqual(again.account, before.account);
  assert.deepEqual([again.nickname, again.appearanceCode, again.revision], [null, null, 0]);
});

test("a deletion that stopped halfway is finished by asking again", async () => {
  const ada = await as("ada");
  await as("ada");
  await b.store.users.deleteMany({});
  assert.equal((await ada.ask("DELETE", "/v1/me", { confirm: "delete" })).status, 204);
  assert.equal(await b.store.sessions.countDocuments(), 0);
});

test("too many sign-ins or requests from one address are told to wait", async () => {
  const strict = (await b.serve({ limits: { logins: 2, requests: 6 } })).browser();
  const start = () => strict.ask("POST", "/v1/auth/google/start", { context: "title" });
  assert.deepEqual([(await start()).status, (await start()).status], [200, 200]);
  const third = await start();
  assert.deepEqual([third.status, third.body], [429, { error: "busy" }]);
  assert.ok(Number(third.headers.get("retry-after")) > 0);
  assert.equal(
    third.headers.get("access-control-allow-origin"),
    WEB,
    "or the page could not read it",
  );
  for (let i = 0; i < 3; i++) await strict.ask("GET", "/v1/session");
  assert.equal((await strict.ask("GET", "/v1/session")).status, 429);
  assert.equal((await strict.navigate("/healthz")).status, 429, "each asks the database");
  const back = await strict.land("/v1/auth/google/callback?code=c&state=s");
  assert.equal(back, "failed-title");
});

test("the log holds no code, state, cookie, token, address or identity", async () => {
  const browser = host.browser();
  const back = await browser.choose(await browser.start(), "ada");
  await browser.land(back);
  await browser.session();
  await browser.ask("PATCH", "/v1/me", {
    revision: 0,
    nickname: "Private Name",
    appearanceCode: CODE,
  });
  b.issuer.fault = "nonce";
  await browser.land(await browser.choose(await browser.start(), "ada"));
  const log = b.logs.join("\n");
  assert.match(log, /"path":"\/v1\/auth\/google\/callback","status":303/);
  const { code = "", state = "" } = Object.fromEntries(new URLSearchParams(back.split("?")[1]));
  for (const secret of [
    code,
    state,
    browser.csrf,
    "Private Name",
    CODE,
    "example.com",
    "1000000000",
    "127.0.0.1",
    ...browser.cookies.values(),
  ])
    assert.ok(secret !== "" && !log.includes(secret), secret);
});

test("a database that cannot answer is an error without details", async () => {
  const lost = host.browser();
  lost.cookies.set("__Host-playseneca", (await as("ada")).cookies.get("__Host-playseneca") ?? "");
  const find = b.store.users.findOne;
  b.store.users.findOne = () => Promise.reject(new Error("connect ECONNREFUSED 10.0.0.7:27017"));
  const { status, body } = await lost.ask("GET", "/v1/session");
  b.store.users.findOne = find;
  assert.deepEqual([status, body], [500, { error: "server" }]);
});

test("a way back that fails before it is looked at still takes the provider's code out of the address", async () => {
  const browser = host.browser();
  const back = await browser.choose(await browser.start(), "ada");
  const take = b.store.transactions.findOneAndDelete;
  const quoting = new MongoServerError({ message: 'dup key: { subject: "s3cret" }', code: 11_000 });
  b.store.transactions.findOneAndDelete = (() => Promise.reject(quoting)) as unknown as typeof take;
  const page = await browser.land(back);
  b.store.transactions.findOneAndDelete = take;
  assert.equal(page, "failed-title");
  assert.ok(b.logs.some((line) => line.includes("MongoServerError 11000")));
  assert.doesNotMatch(b.logs.join("\n"), /s3cret/, "the database's words quote what it holds");
});

test("the database is prepared again without harm, and one from a newer server is refused", async () => {
  await prepare(b.store);
  const meta = b.store.db.collection<{ _id: string; version: number }>("meta");
  await meta.updateOne({ _id: "schema" }, { $set: { version: SCHEMA + 1 } });
  await assert.rejects(prepare(b.store), /this server knows/);
  await meta.updateOne({ _id: "schema" }, { $set: { version: SCHEMA } });
  await b.store.db.collection("users").dropIndex("identity");
  await b.store.db.collection("users").createIndex({ issuer: 1, subject: 1 }, { name: "identity" });
  await assert.rejects(prepare(b.store), /identity|IndexKeySpecsConflict/);
  await b.store.db.collection("users").dropIndex("identity");
  await prepare(b.store);
});
