import site from "./site.json" with { type: "json" };

/**
 * Whether the public page has accounts (docs/AUTH.md), from release/site.json: none without `api`; with it the pages to
 * manage an account; with `entry` too, the game offers to sign in. Tests give the server's origin in ACCOUNTS_API.
 */
export interface Accounts {
  /** The account server's origin, or "". */
  readonly api: string;
  readonly entry: boolean;
}

export type Settings = typeof site.accounts | Record<keyof typeof site.accounts, unknown>;

export function accounts(
  { api: listed, entry }: Pick<Settings, "api" | "entry"> = site.accounts,
  override = process.env.ACCOUNTS_API,
): Accounts {
  const api = override ?? listed;
  if (api === null) {
    if (entry) throw new Error("release/site.json: accounts.entry needs accounts.api");
    return { api: "", entry: false };
  }
  const url = typeof api === "string" ? URL.parse(api) : null;
  if (url?.protocol !== "https:" || url.origin !== api)
    throw new Error(`release/site.json: accounts.api ${api} must be https://host and nothing more`);
  return { api: url.origin, entry: override !== undefined || entry === true };
}

/** The pages that exist only with accounts, from the site's root. */
export const PAGES = ["privacy/index.html", "signin/index.html"] as const;

/** What the privacy page must say and only the owner knows. */
const OWNERS = ["contact", "hosting", "backups"] as const;

/** `html` with the owner's facts, and only the parts between `<!--if …-->` and `<!--end-->` that this build has. */
export function assemble(html: string, { api, entry }: Accounts, facts: Settings = site.accounts) {
  const has: Readonly<Record<string, boolean>> = {
    accounts: api !== "",
    guests: api === "",
    entry,
  };
  const kept = html.replace(
    /[ \t]*<!--if (\w+)-->\n([\s\S]*?)[ \t]*<!--end-->\n/g,
    (_, part: string, inside: string) => {
      if (has[part] === undefined) throw new Error(`the page has a part for "${part}"`);
      return has[part] ? inside : "";
    },
  );
  return OWNERS.reduce(
    (text, fact) =>
      text.replace(`%${fact.toUpperCase()}%`, () => String(facts[fact] ?? "Not decided yet.")),
    kept,
  );
}

/** The host's headers, with the account server as the one other place that scripts may call. */
export const headers = (text: string, { api }: Accounts) =>
  api === "" ? text : text.replace("connect-src 'self'", `connect-src 'self' ${api}`);

/** Why a page with accounts may not go public yet. */
export function undecided(facts: Settings = site.accounts): string[] {
  if (facts.api === null) return [];
  return OWNERS.filter((fact) => typeof facts[fact] !== "string" || facts[fact] === "").map(
    (fact) => `the privacy page needs accounts.${fact} in release/site.json`,
  );
}
