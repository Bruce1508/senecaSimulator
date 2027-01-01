import assert from "node:assert/strict";
import { test } from "node:test";
import names from "../../contracts/account/nickname.v1.json" with { type: "json" };
import codec from "../../contracts/avatar/codec.v1.json" with { type: "json" };
import { isAppearance, nickname } from "../src/codec.ts";
import { readConfig } from "../src/config.ts";
import { mask } from "../src/provider.ts";

const LIVE = {
  WEB_ORIGIN: "https://playseneca.online",
  API_ORIGIN: "https://api.playseneca.online",
  TRUST_PROXY_HOPS: "1",
  MONGODB_URI: "mongodb+srv://user:hunter2@cluster.example.net/",
  MONGODB_DB: "playseneca_production",
  SESSION_SECRET: "x".repeat(32),
  GOOGLE_CLIENT_ID: "id",
  GOOGLE_CLIENT_SECRET: "secret",
};

test("a complete production configuration is accepted, and production is what is assumed", () => {
  const config = readConfig(LIVE);
  assert.equal(config.env, "production");
  assert.equal(config.oidc.issuer, "https://accounts.google.com");
  assert.equal(config.writes, true);
});

test("production refuses everything missing or unsafe, and says so without the value", () => {
  const refused: [Record<string, string>, RegExp][] = [
    [{ WEB_ORIGIN: "http://playseneca.online" }, /WEB_ORIGIN must be one exact https origin/],
    [{ WEB_ORIGIN: "https://*.playseneca.online" }, /WEB_ORIGIN/],
    [{ WEB_ORIGIN: "https://playseneca.online/" }, /WEB_ORIGIN/],
    [{ API_ORIGIN: "https://playseneca.example.com" }, /API_ORIGIN must be on WEB_ORIGIN's host/],
    [{ API_ORIGIN: "https://evilplayseneca.online" }, /API_ORIGIN must be on WEB_ORIGIN's host/],
    [{ OIDC_ISSUER: "http://localhost:9000" }, /OIDC_ISSUER can only be changed in local/],
    [{ MONGODB_URI: "mongodb://user:hunter2@db.example.net/" }, /MONGODB_URI must use TLS/],
    [{ MONGODB_URI: `${LIVE.MONGODB_URI}?tlsInsecure=true` }, /certificate checks/],
    [{ MONGODB_DB: "playseneca_staging" }, /MONGODB_DB must end in _production/],
    [{ SESSION_SECRET: "short" }, /SESSION_SECRET must have at least 32/],
    [{ SESSION_SECRET: `${"x".repeat(32)},short` }, /SESSION_SECRET must have at least 32/],
    [{ SESSION_SECRET: `,${"x".repeat(32)}` }, /SESSION_SECRET must have at least 32/],
    [{ MONGODB_URI: `${LIVE.MONGODB_URI}?tls=false` }, /MONGODB_URI must use TLS/],
    [{ TRUST_PROXY_HOPS: "" }, /TRUST_PROXY_HOPS is missing/],
    [{ TRUST_PROXY_HOPS: "true" }, /TRUST_PROXY_HOPS must be a whole number/],
    [{ APP_ENV: "prod" }, /APP_ENV must be one of/],
    [{ CLOUD_WRITES: "no" }, /CLOUD_WRITES must be on or off/],
  ];
  for (const [change, message] of refused)
    assert.throws(
      () => readConfig({ ...LIVE, ...change }),
      (error: Error) => {
        assert.match(error.message, message);
        assert.doesNotMatch(error.message, /hunter2/);
        return true;
      },
      JSON.stringify(change),
    );
  assert.throws(
    () => readConfig({}),
    /MONGODB_URI is missing[\s\S]*GOOGLE_CLIENT_SECRET is missing/,
  );
});

test("a stand-in provider is only ever on this machine", () => {
  const local = {
    ...LIVE,
    APP_ENV: "local",
    MONGODB_DB: "x_local",
    MONGODB_URI: "mongodb://127.0.0.1/",
  };
  assert.equal(readConfig({ ...local, OIDC_ISSUER: "http://localhost:9" }).env, "local");
  assert.throws(
    () => readConfig({ ...local, OIDC_ISSUER: "http://localhost.evil.com" }),
    /OIDC_ISSUER/,
  );
});

test("only a code of the catalogue is an appearance", () => {
  const last = codec.categories.map(({ choices }) => (choices.length - 1).toString(36)).join("");
  assert.ok(isAppearance(`1.${"0".repeat(codec.categories.length)}`));
  assert.ok(isAppearance(`1.${last}`));
  for (const [i, { choices }] of codec.categories.entries()) {
    const past = [...last];
    past[i] = choices.length.toString(36);
    assert.equal(isAppearance(`1.${past.join("")}`), false, `category ${i}`);
  }
  for (const wrong of [null, 1, {}, [], "", "1.", `2.${last}`, `1.${last}0`, `1.${last.slice(1)}`])
    assert.equal(isAppearance(wrong), false, JSON.stringify(wrong));
  assert.equal(isAppearance(`1.${"A".repeat(codec.categories.length)}`), false);
});

test("a nickname is short plain text", () => {
  assert.equal(nickname(null), null);
  assert.equal(nickname("   "), null);
  assert.equal(nickname("  Ada   L "), "Ada L");
  assert.equal(nickname("e\u0301"), "\u00e9");
  assert.equal(nickname("Đức Anh 👩‍🎓"), "Đức Anh 👩‍🎓");
  assert.equal(nickname("<b>x</b>"), "<b>x</b>");
  assert.equal(nickname("x".repeat(24)), "x".repeat(24));
  for (const wrong of [
    undefined,
    1,
    {},
    "x".repeat(25),
    "a\u202eb",
    "a\u0000b",
    "x".repeat(10_000),
  ])
    assert.equal(nickname(wrong), undefined, JSON.stringify(wrong)?.slice(0, 40));
});

test("a nickname is kept as the page expects it to be (contracts/account)", () => {
  for (const [typed, kept] of names.kept)
    assert.equal(nickname(typed), kept, JSON.stringify(typed));
  for (const wrong of names.refused)
    assert.equal(nickname(wrong), undefined, JSON.stringify(wrong));
});

test("an address is only ever shown masked, and only when verified", () => {
  assert.equal(mask("person@example.com", true), "p•••@example.com");
  assert.equal(mask("person@example.com", false), undefined);
  assert.equal(mask("person@example.com", undefined), undefined);
  assert.equal(mask("@example.com", true), undefined);
  assert.equal(mask({ $gt: "" }, true), undefined);
});
