# Accounts

Optional sign-in with Google that keeps one character per account (Phase 6A, D-44 to D-47). A guest needs none of this: the game never waits for it, and without a server named in `web/release/site.json` the page has no trace of it. The account server runs in staging and, since 2026-12-31, in production at `https://api.playseneca.online`. The live game has offered sign-in since the same day.

## Parts

| Part | Where | Does |
|---|---|---|
| Account server | `api/src/` | Express 5 on Node 24. The only holder of secrets, and the only one that reads the database |
| Database | MongoDB | `users`, `sessions`, `authTransactions`, `deletions`, `meta` |
| The game's side | `web/src/account/` | `entry.ts` is loaded with the page (the account line). `panel.ts`, `sync.ts` and the rest load at the first click, or when this browser was signed in |
| Pages | `/signin/`, `/privacy/` | Work without WebGL. `/signin/` leaves for Google, is where Google's answer ends, and signs out or deletes even when the game does not offer accounts |
| Shared contract | `contracts/avatar/codec.v1.json` | The character codes the server accepts. A Vitest case fails when it is not the game's own catalogue |

## Switches

`accounts` in `web/release/site.json`:

| `api` | `entry` | The page |
|---|---|---|
| `null` | `false` | No accounts, as in the first public page of 2026-12-26 |
| `"https://api.playseneca.online"` | `false` | The game offers no sign-in, but `/signin/` lets people sign out and delete, and sign in if they open it themselves. This is the first step of going live and of a rollback |
| the same | `true` | Accounts. **The committed setting** |

`contact`, `hosting` and `backups` are the sentences the privacy page needs and only the owner can write. While one is `null` the page says "Not decided yet." and `release:preflight` refuses it. `ACCOUNTS_API` in the environment turns accounts on for tests; `release:build` drops it, so it cannot reach a package.

On the server, `CLOUD_WRITES=off` refuses changes to a nickname or a character. Signing in, signing out and deleting go on working.

## Settings of the server

Names and shapes are in [`api/.env.example`](../api/.env.example). The values belong in the host's secret store, never in the repo or a chat. The server lists every problem with them and does not start: a missing secret, an origin that is not one exact `https://` address, a database whose name does not end in the environment's, a connection without TLS, or an identity provider other than Google outside `APP_ENV=local`.

The host's own access log, if it has one, must not record query strings: the redirect from Google carries a code in it, which works once.

`TRUST_PROXY_HOPS` is the number of proxies between the internet and the server. Too low and the session cookie is not set; too high and a visitor can choose the address the rate limit counts. It is not the same for two services at one host: measured on 2026-12-31 at Render, staging needs 3 and production 2. A plain request cannot show a number that is too high, so measure with a forged header too. `pk` in the answer's `RateLimit-Policy` is made from the address that was counted, and must be the same for both:

```bash
curl -sI https://api.playseneca.online/healthz | grep -i ratelimit-policy
curl -sI -H 'X-Forwarded-For: 203.0.113.7' https://api.playseneca.online/healthz | grep -i ratelimit-policy
```

If every request gives another `pk`, the number is too low.

## A session's life

| | Lasts |
|---|---|
| A login that was begun | 10 minutes, one use, only in the browser that began it |
| A session without a request | 24 hours |
| A session at most | 7 days |
| The second check before a deletion | 5 minutes, only in the session that asked |

The cookie `__Host-playseneca` is `Secure`, `HttpOnly`, `SameSite=Lax`, without a domain and without a lifetime: the browser drops it when it closes. **A browser that restores its tabs restores this cookie too**, so on a shared computer people must sign out; the privacy page says so, and so does a sign-out the server has not confirmed. The server checks both ends of a session at every request and does not rely on MongoDB's own clean-up, which can be late.

Login uses the authorization code flow with PKCE (S256), `state` and `nonce`, through `openid-client`. Google's tokens are dropped once the ID token is checked. Changes need the exact origin, JSON and the session's own `X-CSRF-Token`; beginning a login needs the exact origin, JSON and `X-PlaySeneca`.

**What the second check proves.** Google is asked to show its account chooser (`prompt=select_account`) and the same Google account has to come back. Google does not state when the password was last typed, so somebody at an unlocked computer that is signed in to both can pass it.

## What is kept

| | Where | Until |
|---|---|---|
| Google's issuer and subject, nickname, character code, revision, two dates | `users` | The account is deleted |
| Session: account, start, CSRF value, a masked address such as `a•••@example.com` | `sessions`, under a hash of its id | Signing out, or at most a day after it ends by itself, plus MongoDB's clean-up |
| A login under way | `authTransactions`, under a hash | 10 minutes, plus the clean-up |
| A hash of a deleted identity, so that a login begun before cannot bring the account back | `deletions` | 10 minutes, plus the clean-up |
| Method, path without its query, status, time, a short code | The server's output | **The owner decides, at the host** |
| Backups | The database's host | **The owner decides** |
| The guest's character `seneca.appearance`; whether to look for a session `seneca.account` | The visitor's browser | They clear it |

The full address, the name and the picture are never stored. In the browser, an account's character stays in memory only.

**Deleting** first removes the user, from when no session of the account is accepted, then its sessions and logins. If that breaks off, repeating it finishes it. Copies in backups last as long as the backups: do not promise otherwise.

## How the character is kept

`web/src/account/sync.ts`; its tests are the specification.

- The guest's character in this browser is never changed by an account, and comes back at sign-out.
- Nothing is sent before Done in the creator, or **Save to account**.
- Every change carries the revision it was made on, and the server changes the account only if that is still its revision. Otherwise the player chooses, and replacing the account's look asks once more.
- An answer that comes late, or for another account, is dropped.
- An edit belongs to whoever the character was when the creator opened: the guest, or one account. It is never kept anywhere else. If another account signs in or somebody signs out meanwhile, the creator closes, nothing is kept, and the account line says so. If the session only ended, the edit waits for the same account.
- A nickname is written as the server keeps it (`contracts/account/nickname.v1.json`, tested on both sides) and saved once for each press of Save. One that another device has changed since is asked about first.
- At `www.` the account server answers nobody, on purpose. A visitor with nothing saved there is sent to the game's own address. One with a character keeps playing there, and the account line leads to the game's own address with the look's code after the `#`, which asks before using it. The save at `www.` stays. Do not add a redirect from `www.` at Cloudflare: it would cut players off from that save.
- A look arrives from the account only in the title or the pause menu.
- A code from a newer game is kept, on both sides.
- Offline, the edit waits in memory with **Retry**, and leaving the page warns.

## On this computer

Nothing outside is needed: `mongodb-memory-server-core` runs a real `mongod`, downloaded once (`api/dev/mongod.ts`), and `api/dev/issuer.ts` stands in for Google.

```bash
npm ci --prefix api --no-audit --no-fund
```

| Command, from the repo root | Does |
|---|---|
| `make verify-api` | Type check, lint, and the server's tests against a real MongoDB and the pretend provider |
| `npm --prefix web run e2e:accounts` | Builds the page with accounts on and tests it in Chromium and WebKit over local HTTPS, `https://playseneca.test` and `https://api.playseneca.test`, then runs the guest tests on the same build |
| `npm --prefix api run stack -- --game 4340 --proxy 4341` | The same servers, to look at by hand. The page must be served on 4340; use a browser with the proxy `127.0.0.1:4341` that ignores the certificate |

The pretend provider is in `api/dev/`, outside what the server starts from, and `readConfig` refuses it outside `local`.

## Schema and migration

`node src/admin.ts migrate` in `api/` (also done at every start) makes the indexes, checks that they are the ones expected, and writes the schema's version. It changes no document and can be repeated. A server refuses a database made by a newer one. A later version may only add, so that the release before it goes on working; removing a field takes a release that no longer reads it first.

## Going live: staging first

Each step needs the owner, and each deployment its own approval. Staging has its own hosts, Google client, secret and database (`APP_ENV=staging`, a database ending in `_staging`), never production's.

1. Decide the contact address, where the server and database run, how long backups and logs are kept, and write the three sentences in `web/release/site.json`.
2. Database: a cluster with TLS, a user who can only read and write this one database, access only from the server's address.
3. Server: a host for Node 24 with HTTPS, at `api.` under the game's domain (the cookie needs the same site). Fill in the settings; find out the number of proxies. `GET /healthz` answers `{"ok":true}`.
4. Google Cloud: a consent screen with only `openid` and `email`, the home and privacy pages, the verified domain, and a web client with the one redirect address `https://api.<domain>/v1/auth/google/callback`.
5. Set `accounts.api`, then `accounts.entry`, run `release:verify` and `release:preflight`, and deploy the page as in [RELEASE.md](RELEASE.md).
6. Try it with a disposable Google account in ordinary Safari and Chrome and on a second computer: sign in, cancel, save, change on the other one, conflict, blocked tab, sign out, delete, sign in again. Look at the server's output: no address, no code, no name.

**Where this stands (2026-12-31).** Staging went through all six steps, with these parts of step 6 not proven: a conflict between two places, a blocked tab, a second computer, and Google's own Cancel button. The owner chose to go on without them. In production steps 1 to 4 are done: Google's consent screen is published, with a Google Group as its support address, and a real account signed in at `/signin/` on 2026-12-31. Google shows players `playseneca.online` instead of the game's name until it has verified the branding, which has not been asked for.

## Taking it back

Nothing here touches the guests' characters or the database.

1. Trouble with saving: `CLOUD_WRITES=off` and restart.
2. Trouble with accounts: `accounts.entry` to `false`, package and deploy. Keep the server running, because `/signin/` must go on letting people sign out and delete.
3. A leaked session: `node src/admin.ts sign-out-everyone`. A leaked `SESSION_SECRET`: the new one **alone**, then the same command. `new,old` is only for a replacement without a leak, because the old one goes on being accepted. For a leaked Google secret, make a new one in the console and remove the old.
4. A bad release of the server: start the one before it. The schema only ever gains.
