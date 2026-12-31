/** The account server as the browser sees it (docs/AUTH.md). The address is the build's; every answer is checked. */

export interface Profile {
  /** An id that means nothing outside the server: it tells one account from another. */
  readonly account: string;
  readonly nickname: string | null;
  readonly appearanceCode: string | null;
  readonly revision: number;
  /** The Google address with its name masked. */
  readonly hint: string | null;
  readonly csrf: string;
}

export type Change = { readonly nickname: string | null } | { readonly appearanceCode: string };

export type Refusal =
  | "signed-out"
  | "csrf"
  | "reauth"
  | "nickname"
  | "paused"
  | "busy"
  | "provider"
  /** No answer, or one that is not this server's. */
  | "unreachable";

export type Changed =
  | { readonly kind: "made" | "conflict" | "newer"; readonly profile: Profile }
  | { readonly kind: Refusal };

export interface Server {
  session(): Promise<Profile | "signed-out" | "unreachable">;
  change(from: Profile, change: Change): Promise<Changed>;
  /** `other`: the browser's session is no longer the one with this token. */
  logout(csrf: string): Promise<"done" | "other" | "unreachable">;
}

const TIMEOUT_MS = 10_000;
const REFUSALS: readonly string[] = [
  "signed-out",
  "csrf",
  "reauth",
  "nickname",
  "paused",
  "busy",
  "provider",
] satisfies Refusal[];

interface Answer {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

const text = (value: unknown) => value === null || typeof value === "string";

function isProfile(value: unknown): value is Profile {
  if (typeof value !== "object" || value === null) return false;
  const { account, nickname, appearanceCode, revision, hint, csrf } = value as Partial<Profile>;
  return (
    typeof account === "string" &&
    typeof csrf === "string" &&
    Number.isSafeInteger(revision) &&
    text(nickname) &&
    text(appearanceCode) &&
    text(hint)
  );
}

async function ask(
  method: string,
  path: string,
  body?: object,
  csrf?: string,
): Promise<Answer | undefined> {
  try {
    const answer = await fetch(`${__ACCOUNTS__}${path}`, {
      method,
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json", "X-PlaySeneca": "1" }),
        ...(csrf === undefined ? {} : { "X-CSRF-Token": csrf }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const found: unknown = answer.status === 204 ? {} : await answer.json();
    if (typeof found !== "object" || found === null) return undefined;
    return { status: answer.status, body: found as Answer["body"] };
  } catch {
    return undefined;
  }
}

function refusal(answer: Answer | undefined): Refusal {
  const code = answer?.body.error;
  return typeof code === "string" && REFUSALS.includes(code) ? (code as Refusal) : "unreachable";
}

export const server: Server = {
  async session() {
    const answer = await ask("GET", "/v1/session");
    if (answer?.status !== 200) return "unreachable";
    if (answer.body.signedIn === false) return "signed-out";
    return isProfile(answer.body) ? answer.body : "unreachable";
  },
  async change({ csrf, revision }, change) {
    const answer = await ask("PATCH", "/v1/me", { ...change, revision }, csrf);
    if (answer?.status === 200 && isProfile(answer.body))
      return { kind: "made", profile: answer.body };
    const { error, profile } = answer?.body ?? {};
    if ((error === "conflict" || error === "newer") && isProfile(profile))
      return { kind: error, profile };
    return { kind: refusal(answer) };
  },
  async logout(csrf) {
    const answer = await ask("POST", "/v1/logout", {}, csrf);
    if (answer?.status === 204) return "done";
    return refusal(answer) === "csrf" ? "other" : "unreachable";
  },
};

export type Context = "title" | "pause";

/** The provider's address for a sign-in, or with `csrf` for the check before a deletion. */
export async function leaveFor(
  context: Context,
  csrf?: string,
): Promise<{ readonly url: string } | Refusal> {
  const path = csrf === undefined ? "/v1/auth/google/start" : "/v1/me/reauth";
  const answer = await ask("POST", path, { context }, csrf);
  const url = answer?.status === 200 ? answer.body.url : undefined;
  if (typeof url !== "string") return refusal(answer);
  return __PROVIDER__ === "" || URL.parse(url)?.origin === __PROVIDER__ ? { url } : "unreachable";
}

export async function remove(csrf: string): Promise<"done" | Refusal> {
  const answer = await ask("DELETE", "/v1/me", { confirm: "delete" }, csrf);
  return answer?.status === 204 ? "done" : refusal(answer);
}
