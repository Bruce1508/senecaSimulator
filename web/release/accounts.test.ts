import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { accounts, assemble, headers, undecided } from "./accounts";

const API = "https://api.campus.example";
const read = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8");
const OFF = { api: "", entry: false };

test("no sign-in is offered until the owner switches it on, and the committed setting does not offer it", () => {
  expect(accounts(undefined, undefined)).toEqual({
    api: "https://api.playseneca.online",
    entry: false,
  });
  expect(undecided()).toEqual([]);
  expect(accounts({ api: null, entry: false }, undefined)).toEqual(OFF);
  expect(accounts({ api: API, entry: false }, undefined)).toEqual({ api: API, entry: false });
  expect(accounts({ api: API, entry: true }, undefined)).toEqual({ api: API, entry: true });
  expect(accounts({ api: null, entry: false }, API)).toEqual({ api: API, entry: true });
  expect(() => accounts({ api: null, entry: true }, undefined)).toThrow("needs accounts.api");
});

test("only a bare https address is a server", () => {
  for (const api of ["http://api.campus.example", `${API}/`, `${API}/v1`, "api.campus.example", ""])
    expect(() => accounts({ api, entry: false }, undefined), api).toThrow("must be https://host");
});

test("a page without accounts says nothing of them, and one with them no longer denies them", () => {
  const page = read("index.html");
  const without = assemble(page, OFF);
  expect(without).toContain("The game has no accounts");
  expect(without).not.toMatch(/data-account|id="account"|Google|privacy\/|<!--(if|end)/);
  const managed = assemble(page, { api: API, entry: false });
  expect(managed).toContain('href="/privacy/"');
  expect(managed).not.toMatch(/The game has no accounts|data-account|id="account"|<!--(if|end)/);
  const all = assemble(page, { api: API, entry: true });
  expect(all.match(/data-account="open"/g)).toHaveLength(2);
  expect(all).toContain('<dialog id="account"');
});

test("the privacy page says what is not decided, and a page with accounts does not go public so", () => {
  const facts = { api: API, entry: true, contact: "a@campus.example", hosting: null, backups: "" };
  const page = assemble(read("privacy/index.html"), { api: API, entry: true }, facts);
  expect(page).toContain("Contact: a@campus.example");
  expect(page).toContain("hosted: Not decided yet.");
  expect(page).not.toMatch(/%[A-Z]+%/);
  expect(undecided(facts)).toEqual([
    "the privacy page needs accounts.hosting in release/site.json",
    "the privacy page needs accounts.backups in release/site.json",
  ]);
  expect(undecided({ ...facts, api: null })).toEqual([]);
});

test("only the privacy page says what is kept in backups, in the owner's words", () => {
  expect(read("privacy/index.html")).toContain("%BACKUPS%");
  expect(
    read("../src/account/signin.ts"),
    "the page after a deletion repeats a fact that only site.json holds, and can contradict it",
  ).not.toMatch(/backup/i);
});

test("the server is the only other address that scripts may call", () => {
  const rules = read("public/_headers");
  expect(headers(rules, OFF)).toBe(rules);
  const more = headers(rules, { api: API, entry: false });
  expect(more).toContain(`connect-src 'self' ${API} data: blob:;`);
  expect(more.replace(` ${API}`, "")).toBe(rules);
});
