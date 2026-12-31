import { expect, test } from "vitest";
import type { Change, Changed, Profile, Server } from "./api";
import type { Hint } from "./hint";
import { Account, type Guest } from "./sync";

/** One account server in memory with the rules of api/src/app.ts, and any number of browsers of it. */
class Cloud {
  readonly users = new Map<
    string,
    { nickname: string | null; code: string | null; revision: number }
  >();
  /** Which account each browser's cookie belongs to. */
  readonly sessions = new Map<string, string>();
  /** Every look written, with whose browser wrote it over what. */
  readonly writes: { by: string; account: string; code: string; over: string | null }[] = [];
  user(id: string) {
    const found = this.users.get(id) ?? { nickname: null, code: null, revision: 1 };
    this.users.set(id, found);
    return found;
  }
  profile(id: string): Profile {
    const { nickname, code, revision } = this.user(id);
    return { account: id, nickname, appearanceCode: code, revision, hint: null, csrf: id };
  }
  put(id: string, code: string) {
    const user = this.user(id);
    user.code = code;
    user.revision++;
  }
}

type Fault = "ok" | "lost-request" | "lost-answer";

function browser(cloud: Cloud, name = "one", stores = true) {
  let hint: Hint = "out";
  let guest: Guest = { kind: "absent" };
  let worn = "default";
  let still = true;
  let fault = (): Fault => "ok";
  let gate = Promise.resolve();
  const over = async <T>(answer: () => T): Promise<T | "unreachable"> => {
    const kind = fault();
    await gate;
    if (kind === "lost-request") return "unreachable";
    const found = answer();
    await Promise.resolve();
    return kind === "lost-answer" ? "unreachable" : found;
  };
  const mine = (csrf: string) => cloud.sessions.get(name) === csrf;
  const server: Server = {
    session: () =>
      over(() => {
        const id = cloud.sessions.get(name);
        return id === undefined ? "signed-out" : cloud.profile(id);
      }),
    async change(from: Profile, change: Change): Promise<Changed> {
      const found = await over((): Changed => {
        const id = cloud.sessions.get(name);
        if (id === undefined) return { kind: "signed-out" };
        if (!mine(from.csrf)) return { kind: "csrf" };
        const user = cloud.user(id);
        if (user.revision !== from.revision)
          return { kind: "conflict", profile: cloud.profile(id) };
        if ("nickname" in change) user.nickname = change.nickname;
        else {
          cloud.writes.push({
            by: name,
            account: id,
            code: change.appearanceCode,
            over: user.code,
          });
          user.code = change.appearanceCode;
        }
        user.revision++;
        return { kind: "made", profile: cloud.profile(id) };
      });
      return found === "unreachable" ? { kind: "unreachable" } : found;
    },
    logout: (csrf) =>
      over(() => {
        if (!cloud.sessions.has(name)) return "done";
        if (!mine(csrf)) return "other";
        cloud.sessions.delete(name);
        return "done";
      }),
  };
  const account = new Account(
    server,
    {
      read: () => (stores ? hint : "unknown"),
      write: (next) => {
        hint = next;
      },
    },
    () => {},
  );
  return {
    account,
    lend: () =>
      account.lend({
        worn: () => worn,
        wear: (code) => {
          if (still) worn = code;
          return still;
        },
        knows: (code) => !code.startsWith("new:"),
        read: () => (stores ? guest : { kind: "unavailable" }),
        save: (code) => {
          if (stores) guest = { kind: "saved", code };
          return stores;
        },
      }),
    /** Done in the creator. */
    done(code: string) {
      worn = code;
      return account.keep(code);
    },
    signIn: async (id: string) => {
      cloud.sessions.set(name, id);
      await account.check(true);
      await settle();
    },
    faults(next: () => Fault) {
      fault = next;
    },
    hold() {
      let open = () => {};
      gate = new Promise((done) => {
        open = () => done();
      });
      return open;
    },
    play(playing: boolean) {
      still = !playing;
      if (still) account.rest();
    },
    get worn() {
      return worn;
    },
    get guest() {
      return guest.kind === "saved" ? guest.code : guest.kind;
    },
    get hint() {
      return hint;
    },
    setHint(next: Hint) {
      hint = next;
    },
  };
}

/** Lets every answer that is on its way arrive. */
const settle = () => new Promise<void>((done) => setImmediate(done));

async function signedIn(code: string | null, guest?: string) {
  const cloud = new Cloud();
  if (code !== null) cloud.put("ada", code);
  const one = browser(cloud);
  one.lend();
  if (guest !== undefined) one.done(guest);
  await one.signIn("ada");
  return { cloud, one };
}

test("a guest's look goes into the browser, and nothing is asked of the server", async () => {
  const cloud = new Cloud();
  const one = browser(cloud);
  one.faults(() => {
    throw new Error("a guest contacted the account server");
  });
  one.lend();
  expect(one.done("red")).toBe("browser");
  await settle();
  expect([one.guest, one.account.phase]).toEqual(["red", "guest"]);
});

test("an account without a character is offered the guest's, and takes it only on yes", async () => {
  const { cloud, one } = await signedIn(null, "red");
  expect(one.account.offer).toBe("red");
  one.account.skip();
  await settle();
  expect(cloud.user("ada").code).toBeNull();
  one.account.bring(one.account.here ?? "");
  await settle();
  expect([cloud.user("ada").code, one.account.sync]).toEqual(["red", "saved"]);
});

test("the account's character is worn, and the guest's comes back at sign-out", async () => {
  const { cloud, one } = await signedIn("blue", "red");
  expect([one.worn, one.guest, one.account.sync]).toEqual(["blue", "red", "saved"]);
  expect(one.done("green")).toBe("account");
  await settle();
  expect([cloud.user("ada").code, one.guest]).toEqual(["green", "red"]);
  await one.account.signOut();
  expect([one.worn, one.hint, one.account.profile]).toEqual(["red", "out", undefined]);
});

test("an account's character is not called missing while the game is still loading", async () => {
  const cloud = new Cloud();
  cloud.put("ada", "blue");
  const one = browser(cloud);
  await one.signIn("ada");
  expect(one.account.sync).toBe("waiting");
  one.lend();
  expect([one.account.sync, one.worn]).toEqual(["saved", "blue"]);
});

test("a look waits until the game stands still", async () => {
  const cloud = new Cloud();
  cloud.put("ada", "blue");
  const one = browser(cloud);
  one.lend();
  one.play(true);
  await one.signIn("ada");
  expect(one.worn).toBe("default");
  one.play(false);
  expect(one.worn).toBe("blue");
});

test("a guest who changed the look while the account was being asked chooses", async () => {
  const cloud = new Cloud();
  cloud.put("ada", "blue");
  const one = browser(cloud);
  one.lend();
  const open = one.hold();
  const arrived = one.signIn("ada");
  expect(one.done("red")).toBe("browser");
  open();
  await arrived;
  expect([one.account.sync, one.worn, cloud.user("ada").code]).toEqual(["conflict", "red", "blue"]);
  one.account.choose("mine");
  await settle();
  expect(cloud.user("ada").code).toBe("red");
});

test("two devices: an edit over a look not seen is never sent without a choice", async () => {
  const { cloud, one } = await signedIn("blue");
  cloud.put("ada", "gold");
  one.done("green");
  await settle();
  expect([one.account.sync, cloud.user("ada").code]).toEqual(["conflict", "gold"]);
  one.account.choose("account");
  await settle();
  expect([one.worn, one.account.sync, one.account.loses]).toEqual(["gold", "saved", false]);
});

test("a nickname changed on another device is no conflict of characters", async () => {
  const { cloud, one } = await signedIn("blue");
  cloud.user("ada").nickname = "Ada";
  cloud.user("ada").revision++;
  one.done("green");
  await settle();
  expect([one.account.sync, cloud.user("ada").code]).toEqual(["saved", "green"]);
});

test("edits made while one is being saved are sent after it, and only the last", async () => {
  const { cloud, one } = await signedIn("blue");
  const open = one.hold();
  for (const code of ["a", "b", "c"]) one.done(code);
  expect(one.account.sync).toBe("saving");
  open();
  await settle();
  expect(cloud.writes.map(({ code }) => code)).toEqual(["a", "c"]);
  expect(one.account.sync).toBe("saved");
});

test("an edit whose answer was lost is unsynced, and a retry knows it as its own", async () => {
  const { cloud, one } = await signedIn("blue");
  one.faults(() => "lost-answer");
  one.done("green");
  await settle();
  expect([one.account.sync, one.account.loses]).toEqual(["unsynced", true]);
  one.done("gold");
  await settle();
  one.faults(() => "ok");
  one.account.retry();
  await settle();
  expect([one.account.sync, cloud.user("ada").code]).toEqual(["saved", "gold"]);
});

test("an edit taken back while its request may still arrive is sent again", async () => {
  const { cloud, one } = await signedIn("blue");
  one.faults(() => "lost-request");
  one.done("green");
  await settle();
  one.faults(() => "ok");
  one.done("blue");
  await settle();
  expect(cloud.writes.map(({ code }) => code)).toEqual(["blue"]);
});

test("a session that ended keeps the edit, and gives it only to the same account", async () => {
  for (const [who, saved] of [
    ["ada", "green"],
    ["lin", null],
  ] as const) {
    const { cloud, one } = await signedIn("blue");
    cloud.sessions.clear();
    one.done("green");
    await settle();
    expect([one.account.phase, one.account.edit]).toEqual(["expired", "green"]);
    await one.signIn(who);
    expect(cloud.user(who).code).toBe(saved);
    if (who === "lin") {
      expect([one.account.notice, one.account.loses]).toEqual(["dropped", false]);
      expect(cloud.user("ada").code).toBe("blue");
    }
  }
});

test("another account in the same browser starts with nothing of the last", async () => {
  const { cloud, one } = await signedIn("blue", "red");
  cloud.put("lin", "gold");
  await one.signIn("lin");
  expect([one.worn, one.account.notice, one.guest]).toEqual(["gold", "other-account", "red"]);
  one.done("green");
  await settle();
  expect([cloud.user("ada").code, cloud.user("lin").code]).toEqual(["blue", "green"]);
});

test("an answer for the last account is not taken for the next", async () => {
  const { cloud, one } = await signedIn("blue");
  const open = one.hold();
  one.done("green");
  const out = one.account.signOut();
  open();
  await out;
  await settle();
  expect([one.account.phase, one.account.profile, one.worn]).toEqual([
    "guest",
    undefined,
    "default",
  ]);
  expect(cloud.sessions.size).toBe(0);
});

test("a sign-out the server did not confirm hides the account, says so, and is finished later", async () => {
  const { cloud, one } = await signedIn("blue", "red");
  one.faults(() => "lost-request");
  await one.account.signOut();
  expect([one.account.phase, one.hint, one.worn]).toEqual(["leaving", "leaving", "red"]);
  expect(cloud.sessions.size).toBe(1);

  const again = browser(cloud);
  again.setHint("leaving");
  again.lend();
  again.account.resume(false);
  await settle();
  expect([again.account.phase, again.hint, again.worn]).toEqual(["guest", "out", "default"]);
  expect(cloud.sessions.size).toBe(0);
});

test("a sign-out in another tab takes the account from this one, edit and all", async () => {
  const { cloud, one } = await signedIn("blue", "red");
  one.faults(() => "lost-request");
  one.done("green");
  await settle();
  cloud.sessions.clear();
  one.setHint("out");
  one.account.hinted(false);
  expect([one.account.phase, one.worn, one.account.loses]).toEqual(["guest", "red", false]);
});

test("a look made over the account's is the account's, though another device changed it meanwhile", async () => {
  for (const theirs of ["pink", "new:cape"]) {
    const { cloud, one } = await signedIn("blue", "red");
    one.play(true);
    cloud.put("ada", theirs);
    await one.account.check();
    expect(one.done("green"), "the guest's own save is not the place for it").toBe("account");
    one.play(false);
    await settle();
    expect([one.guest, one.worn, one.account.edit]).toEqual(["red", "green", "green"]);
    expect([cloud.user("ada").code, one.account.sync]).toEqual([
      theirs,
      theirs === "pink" ? "conflict" : "newer",
    ]);
  }
});

test("an offer ends when another device gives the account a character", async () => {
  const { cloud, one } = await signedIn(null, "red");
  expect(one.account.offer).toBe("red");
  cloud.put("ada", "blue");
  await one.account.check();
  expect([one.account.offer, one.worn, one.guest]).toEqual([undefined, "blue", "red"]);
});

test("a session another tab found ended keeps this tab's edit", async () => {
  const { cloud, one } = await signedIn("blue", "red");
  one.faults(() => "lost-request");
  one.done("green");
  await settle();
  cloud.sessions.clear();
  one.setHint("expired");
  one.account.hinted(false);
  await settle();
  expect([one.account.phase, one.account.edit], "not reached: nothing is known yet").toEqual([
    "in",
    "green",
  ]);
  one.faults(() => "ok");
  one.account.hinted(false);
  await settle();
  expect([one.account.phase, one.account.edit, one.worn]).toEqual(["expired", "green", "green"]);
});

test("a sign-out another tab began is not called done before it is", async () => {
  const { cloud, one } = await signedIn("blue", "red");
  one.setHint("leaving");
  one.account.hinted(false);
  expect([one.account.phase, one.account.notice, one.account.profile, one.worn]).toEqual([
    "leaving",
    undefined,
    undefined,
    "red",
  ]);
  one.setHint("out");
  one.account.hinted(false);
  expect([one.account.phase, one.account.notice]).toEqual(["guest", "signed-out"]);
  await one.signIn("lin");
  expect([one.account.phase, cloud.sessions.size]).toEqual(["in", 1]);
});

test("a character of a newer game is not worn, not replaced, and leaves the guest's own editable", async () => {
  const { cloud, one } = await signedIn("new:cape", "red");
  expect([one.account.sync, one.worn]).toEqual(["newer", "red"]);
  expect(one.done("green")).toBe("browser");
  await settle();
  expect([cloud.user("ada").code, one.guest, one.account.loses]).toEqual([
    "new:cape",
    "green",
    false,
  ]);
});

test("without storage a guest's look is offered to the account it signs in to", async () => {
  const cloud = new Cloud();
  const one = browser(cloud, "one", false);
  one.lend();
  expect(one.done("red")).toBe("memory");
  expect(one.account.stored).toBe(false);
  await one.signIn("ada");
  expect(one.account.offer).toBe("red");
});

test("a server that cannot be reached leaves a guest who can go on", async () => {
  const { cloud, one } = await signedIn("blue", "red");
  const later = browser(cloud);
  later.setHint("in");
  later.lend();
  later.faults(() => "lost-request");
  later.account.resume(false);
  await settle();
  expect(later.account.phase).toBe("unreachable");
  expect(later.done("gold")).toBe("browser");
  later.faults(() => "ok");
  later.account.retry();
  await settle();
  expect([later.account.sync, cloud.user("ada").code]).toEqual(["conflict", "blue"]);
  expect(one.worn).toBe("blue");
});

test("a nickname: saved, refused, and not written over another device's unseen", async () => {
  const { cloud, one } = await signedIn("blue");
  expect(await one.account.rename("Ada")).toBe("saved");
  cloud.put("ada", "gold");
  expect(await one.account.rename("Ada L")).toBe("saved");
  expect(one.worn).toBe("gold");
  cloud.user("ada").nickname = "Countess";
  cloud.user("ada").revision++;
  expect(await one.account.rename("Ada")).toBe("changed");
  expect(cloud.user("ada").nickname).toBe("Countess");
  one.faults(() => "lost-request");
  expect(await one.account.rename("Ada")).toBe("failed");
});

/** A small generator with a seed, so that a failure can be run again. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

test("any order of edits, faults, sign-ins and sign-outs on two devices loses and leaks nothing", async () => {
  for (let seed = 1; seed <= 400; seed++) {
    const pick = random(seed);
    const cloud = new Cloud();
    const devices = ["one", "two"].map((name) => browser(cloud, name));
    /** The looks each device has worn, sent or been shown: only these may it replace unasked. */
    const seen = devices.map(() => new Set<string | null>([null]));
    const guests: (string | undefined)[] = [undefined, undefined];
    /** Whose look each device has put on since it signed in. */
    const shownTo: (string | undefined)[] = [undefined, undefined];
    for (const device of devices) {
      device.lend();
      device.faults(
        () => (["ok", "ok", "ok", "lost-request", "lost-answer"] as const)[pick(5)] ?? "ok",
      );
    }
    for (let step = 0; step < 30; step++) {
      const i = pick(2);
      const device = devices[i];
      if (device === undefined) break;
      const { account } = device;
      const before = cloud.writes.length;
      const look = `look-${seed}-${step}`;
      switch (pick(8)) {
        case 0:
        case 1:
        case 2: {
          const signed = account.profile?.account;
          const theirs = account.phase === "in" && shownTo[i] !== undefined;
          const where = device.done(look);
          if (theirs)
            expect(where, `seed ${seed}: an account's look became the guest's`).toBe("account");
          if (where === "browser") guests[i] = look;
          if (where === "account" && account.phase === "in") expect(signed).toBeDefined();
          break;
        }
        case 3:
          await device.signIn(["ada", "lin"][pick(2)] ?? "ada");
          break;
        case 4:
          await account.signOut();
          break;
        case 5:
          cloud.sessions.delete(["one", "two"][i] ?? "");
          void account.check();
          break;
        case 6:
          if (account.sync === "conflict") {
            seen[i]?.add(account.profile?.appearanceCode ?? null);
            account.choose(pick(2) === 0 ? "account" : "mine");
          } else account.retry();
          break;
        default:
          device.play(pick(2) === 0);
      }
      // Half the time the next thing happens before the answers do.
      if (pick(2) === 0) await settle();
      if (account.profile !== undefined && device.worn === account.profile.appearanceCode)
        seen[i]?.add(device.worn);
      const whose = account.phase === "in" ? account.profile?.account : undefined;
      if (whose === undefined || (shownTo[i] !== undefined && shownTo[i] !== whose))
        shownTo[i] = undefined;
      else if (device.worn === account.profile?.appearanceCode) shownTo[i] = whose;
      for (const { by, code, over } of cloud.writes.slice(before)) {
        const known = seen[by === "one" ? 0 : 1];
        expect(
          known?.has(over),
          `seed ${seed}: ${by} replaced ${over}, which it had not shown`,
        ).toBe(true);
        known?.add(code);
      }
      expect(device.guest, `seed ${seed}: an account changed the guest's own save`).toBe(
        guests[i] ?? "absent",
      );
    }
    for (const device of devices) {
      device.faults(() => "ok");
      device.play(false);
      await settle();
      if (device.account.phase !== "in") continue;
      await device.account.check();
      await settle();
      if (device.account.sync === "conflict") device.account.choose("account");
      await settle();
      const { account } = device;
      if (account.phase !== "in") continue;
      const code = cloud.user(account.profile?.account ?? "").code;
      if (code !== null) expect([seed, device.worn, account.sync]).toEqual([seed, code, "saved"]);
      expect(account.loses, `seed ${seed}: an edit was left behind`).toBe(false);
    }
  }
});
