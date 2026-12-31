/** What the server is told by its environment. Anything missing or unsafe stops it before it listens. */
export interface Config {
  readonly env: Env;
  readonly port: number;
  /** The game's origin: the only one whose scripts may call this server. */
  readonly web: string;
  readonly api: string;
  readonly proxyHops: number;
  readonly mongo: { readonly uri: string; readonly db: string };
  /** The first signs; the others are still accepted while they are being replaced. */
  readonly sessionSecrets: readonly string[];
  readonly oidc: {
    readonly issuer: string;
    readonly clientId: string;
    readonly clientSecret: string;
  };
  readonly writes: boolean;
}

const ENVS = ["production", "staging", "local"] as const;
type Env = (typeof ENVS)[number];

export const GOOGLE = "https://accounts.google.com";
const MIN_SECRET = 32;

function httpsOrigin(value: string): string | undefined {
  const url = URL.parse(value);
  return url?.protocol === "https:" && url.origin === value ? url.origin : undefined;
}

/** Whether `issuer` is a stand-in for Google on this very machine. */
function onThisMachine(issuer: string): boolean {
  const url = URL.parse(issuer);
  return url !== null && ["127.0.0.1", "localhost"].includes(url.hostname);
}

/** Reads `from`, or throws one error that names every problem, and never a value. */
export function readConfig(from: Readonly<Record<string, string | undefined>>): Config {
  const problems: string[] = [];
  const need = (name: string): string => {
    const value = from[name]?.trim() ?? "";
    if (value === "") problems.push(`${name} is missing`);
    return value;
  };
  const whole = (name: string, value: string, max: number): number => {
    const n = Number(value);
    if (value !== "" && !(Number.isInteger(n) && n >= 0 && n <= max))
      problems.push(`${name} must be a whole number up to ${max}`);
    return n;
  };
  const asked = from.APP_ENV ?? "production";
  const env = ENVS.find((e) => e === asked) ?? "production";
  if (env !== asked) problems.push(`APP_ENV must be one of ${ENVS.join(", ")}`);
  const local = env === "local";

  const web = need("WEB_ORIGIN");
  const api = need("API_ORIGIN");
  for (const [name, value] of [
    ["WEB_ORIGIN", web],
    ["API_ORIGIN", api],
  ] as const)
    if (value !== "" && httpsOrigin(value) === undefined)
      problems.push(`${name} must be one exact https origin, with no path and no wildcard`);
  const [webHost, apiHost] = [URL.parse(web)?.hostname, URL.parse(api)?.hostname];
  if (webHost !== undefined && apiHost !== webHost && !apiHost?.endsWith(`.${webHost}`))
    problems.push("API_ORIGIN must be on WEB_ORIGIN's host or under it, or its cookie is not sent");

  const uri = need("MONGODB_URI");
  const encrypted = /^mongodb\+srv:|[?&](tls|ssl)=true(&|$)/i.test(uri);
  if (!local && uri !== "" && (!encrypted || /[?&](tls|ssl)=false/i.test(uri)))
    problems.push("MONGODB_URI must use TLS outside local");
  if (/[?&](tlsInsecure|tlsAllowInvalid\w+)=true/i.test(uri))
    problems.push("MONGODB_URI must not turn certificate checks off");
  const db = need("MONGODB_DB");
  if (db !== "" && !db.endsWith(`_${env}`)) problems.push(`MONGODB_DB must end in _${env}`);

  const sessionSecrets = need("SESSION_SECRET")
    .split(",")
    .map((s) => s.trim());
  if (sessionSecrets.some((s) => s.length < MIN_SECRET))
    problems.push(`SESSION_SECRET must have at least ${MIN_SECRET} characters`);

  const issuer = from.OIDC_ISSUER ?? GOOGLE;
  if (issuer !== GOOGLE && !(local && onThisMachine(issuer)))
    problems.push("OIDC_ISSUER can only be changed in local, to an address on this machine");
  const writes = from.CLOUD_WRITES ?? "on";
  if (writes !== "on" && writes !== "off") problems.push("CLOUD_WRITES must be on or off");

  const config: Config = {
    env,
    port: whole("PORT", from.PORT ?? "8080", 65_535),
    web,
    api,
    proxyHops: whole(
      "TRUST_PROXY_HOPS",
      local ? (from.TRUST_PROXY_HOPS ?? "0") : need("TRUST_PROXY_HOPS"),
      5,
    ),
    mongo: { uri, db },
    sessionSecrets,
    oidc: {
      issuer,
      clientId: need("GOOGLE_CLIENT_ID"),
      clientSecret: need("GOOGLE_CLIENT_SECRET"),
    },
    writes: writes === "on",
  };
  if (problems.length > 0)
    throw new Error(`configuration refused:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  return config;
}
