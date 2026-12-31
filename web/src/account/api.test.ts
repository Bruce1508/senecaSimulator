import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { leaveFor, remove, server } from "./api";

const PROFILE = {
  signedIn: true,
  account: "a1",
  nickname: null,
  appearanceCode: null,
  revision: 3,
  hint: "a•••@example.com",
  csrf: "token",
};
let answer: () => Response | Promise<Response>;
const calls: { url: string; init: RequestInit }[] = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("__ACCOUNTS__", "https://api.campus.example");
  vi.stubGlobal("__PROVIDER__", "https://accounts.google.com");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer();
  });
});
afterEach(() => vi.unstubAllGlobals());

const says = (status: number, body: unknown) => {
  answer = () => Response.json(body, { status });
};

test("who is signed in; anything that is not the server's answer is no answer", async () => {
  says(200, PROFILE);
  expect(await server.session()).toMatchObject({ account: "a1", revision: 3 });
  says(200, { signedIn: false });
  expect(await server.session()).toBe("signed-out");
  for (const bad of [
    { ...PROFILE, revision: "3" },
    { ...PROFILE, csrf: undefined },
    [],
    null,
    {},
  ]) {
    says(200, bad);
    expect(await server.session()).toBe("unreachable");
  }
  answer = () => new Response("<!doctype html>", { status: 200 });
  expect(await server.session()).toBe("unreachable");
  answer = () => Promise.reject(new TypeError("Failed to fetch"));
  expect(await server.session()).toBe("unreachable");
});

test("a write carries the cookie, the token and what it is over; a guest's reading carries neither header", async () => {
  says(200, PROFILE);
  await server.session();
  const profile = await server.session();
  if (typeof profile === "string") throw new Error(profile);
  await server.change(profile, { nickname: "Ada" });
  const [read, , write] = calls;
  expect(read?.init).toMatchObject({ method: "GET", credentials: "include", headers: {} });
  expect(write).toMatchObject({
    url: "https://api.campus.example/v1/me",
    init: {
      method: "PATCH",
      credentials: "include",
      headers: { "X-CSRF-Token": "token", "Content-Type": "application/json", "X-PlaySeneca": "1" },
      body: '{"nickname":"Ada","revision":3}',
    },
  });
});

test("a refusal keeps its reason, and a conflict what the account has", async () => {
  const from = { ...PROFILE };
  says(409, { error: "conflict", ...{ profile: { ...PROFILE, revision: 9 } } });
  expect(await server.change(from, { nickname: null })).toMatchObject({
    kind: "conflict",
    profile: { revision: 9 },
  });
  says(409, { error: "conflict" });
  expect(await server.change(from, { nickname: null })).toEqual({ kind: "unreachable" });
  for (const kind of ["signed-out", "csrf", "nickname", "paused", "busy"]) {
    says(400, { error: kind });
    expect(await server.change(from, { nickname: null })).toEqual({ kind });
  }
  says(500, { error: "server" });
  expect(await server.change(from, { nickname: null })).toEqual({ kind: "unreachable" });
});

test("sign-out and deletion are done only when the server says so", async () => {
  answer = () => new Response(null, { status: 204 });
  expect([await server.logout("token"), await remove("token")]).toEqual(["done", "done"]);
  says(403, { error: "csrf" });
  expect(await server.logout("token")).toBe("other");
  says(403, { error: "reauth" });
  expect(await remove("token")).toBe("reauth");
  answer = () => Promise.reject(new TypeError("Failed to fetch"));
  expect([await server.logout("token"), await remove("token")]).toEqual([
    "unreachable",
    "unreachable",
  ]);
});

test("the way to the provider is the address the server gives", async () => {
  says(200, { url: "https://accounts.google.com/o/oauth2/v2/auth" });
  expect(await leaveFor("title")).toEqual({ url: "https://accounts.google.com/o/oauth2/v2/auth" });
  expect(await leaveFor("pause", "token")).toEqual({
    url: "https://accounts.google.com/o/oauth2/v2/auth",
  });
  expect(calls.map(({ url, init }) => [new URL(url).pathname, init.body])).toEqual([
    ["/v1/auth/google/start", '{"context":"title"}'],
    ["/v1/me/reauth", '{"context":"pause"}'],
  ]);
  for (const url of ["https://accounts.google.com.evil.example/", "javascript:alert(1)", "/x"]) {
    says(200, { url });
    expect(await leaveFor("title"), url).toBe("unreachable");
  }
  says(429, { error: "busy" });
  expect(await leaveFor("title")).toBe("busy");
});
