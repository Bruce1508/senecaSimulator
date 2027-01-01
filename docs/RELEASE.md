# Release: the public page

How to package the game, check the package, put it online, watch it and take it back. The public alpha is live at https://playseneca.online since 2026-12-26. Each step that reaches the internet needs the owner's approval at the time, and approval for a preview is not approval for production.

## The package

`web/dist-release/` is the only folder to upload. From the repo root, with the real bake in `data/processed/k_cite/` (`make -C pipeline fetch process bake navcheck`) and Google Chrome and Playwright's WebKit installed:

```bash
npm --prefix web run release:verify
```

It publishes nothing and stops at the first failure. It runs, in order:

| Command (in `web/`) | Does |
|---|---|
| `npm run release:build` | Refuses any world but the one in `release/approved.json`; builds twice and refuses if the two differ; checks the result; only then replaces `dist-release/` and writes `release-inventory.json` beside it: every file's size and SHA-256, the digest of that list, the source digest, the commit, the world and the tools |
| `npm run release:check` | Refuses a folder with a missing, extra, empty, altered, linked or HTML-in-place-of-an-asset file, a local path or address, a source map, a missing worker or layer, or a size over budget; and one that is not the package of the inventory, or not built from the files here now |
| `npm run release:smoke` | Serves that exact folder on port 4321 with its own headers and runs `e2e/public.e2e.ts` in Chrome and WebKit, without building. `SMOKE_URL=https://playseneca.online` reads the live page instead, and changes nothing |
| `npm run release:preflight` | The check, plus what only the owner can give. Exits 1 and lists every blocker until there is an address and `data/release/5.2/review/gates.json` names this package as its `candidate` and has a result for each of the gates A to I that is PASS, N/A, or PENDING DEPLOYMENT. Not part of `release:verify` |

To look at the package: `node release/serve.ts dist-release 4321` in `web/`, then open http://127.0.0.1:4321/. Opening `index.html` as a file does not work.

**A new world.** After a bake that is meant to ship, review it, then put its `world_version` and the SHA-256 of its `manifest.json` in `web/release/approved.json`. A source id the page has no credit for stops the build: add it to `web/release/credits.ts`.

**Accounts.** `web/release/site.json` holds `accounts`: it names the account server, and `entry` is on, so the game offers sign-in; off, only `/signin/` and `/privacy/` remain. With `accounts.api` the package gains `/signin/` and `/privacy/`, the policy allows that one address in `connect-src`, and `release:preflight` also asks for the privacy page's three facts. The account server is deployed first and by itself: [AUTH.md](AUTH.md), "Going live" and "Taking it back".

**The address.** The same file holds `origin`, now `https://playseneca.online`, the owner's domain since 2026-12-26, attached to the Cloudflare Pages project `seneca-simulator` (which also answers at `seneca-simulator.pages.dev` and `www.`). If the address changes, set the new one, `https://` and the host with nothing after it, and run `release:verify` again. Only then does the page carry its canonical address and link preview, because a preview image needs an absolute address. This makes a new package with a new digest.

## Hosting proposal: Cloudflare Pages, Direct Upload

Any static host works that serves `404.html` for missing files with status 404 and applies the rules in `_headers`. The proposal is Cloudflare Pages, free plan, with Direct Upload, because it reads both files as they are and keeps earlier deployments to roll back to. Its limits, read from its documentation on 2026-12-25, are 20,000 files and 25 MiB a file; the package has 26 files and its largest is 3.8 MB. The page must be at the root of its host: `404.html` and the links to it use root addresses.

Two things to know first. A project made with Direct Upload cannot be switched to Git integration later; that takes a new project. Preview addresses are public unless the project's **Enable access policy** setting is on.

Before the first upload, the owner:
1. chooses the project name, which gives the address `https://<project>.pages.dev`, and may attach a domain of their own to the project;
2. puts the address to be shared in `web/release/site.json`, runs `release:verify` and then `release:preflight`;
3. compares the digest printed by `release:check` with the one that was reviewed.

**Preview** (its own approval; anyone with the link can open it):

```bash
npx wrangler pages deploy web/dist-release --project-name <project> --branch preview
```

**Production** (a separate approval, only after the live checks below pass on the preview):

```bash
npx wrangler pages deploy web/dist-release --project-name <project> --branch main
```

Wrangler is not a dependency of this repo; `npx` downloads it and asks for a Cloudflare login the first time. A drag and drop of the same folder in the dashboard does the same.

### Caching
Only `/assets/*`, whose names hold a hash of their content, is kept for good. The page, `manifest.json` and the world files are checked with the host on every visit and answer 304 when unchanged. So a deployment or a rollback reaches the next visit, and an old tab that asks for a file that has changed is told to reload: the manifest's hashes refuse a mixed world.

### Headers
`web/release/public/_headers` allows only what the game uses: its own scripts, styles and workers, WebAssembly for the mesh decoder (`'wasm-unsafe-eval'`), and `data:`/`blob:` images and requests that the model loader makes for embedded textures. No other site is contacted; with accounts on, scripts may also call the account server, and nothing else. The game needs no `SharedArrayBuffer`, so there are no COOP or COEP headers.

## Live checks

These can only be done on the live address, so all of them are **PENDING DEPLOYMENT**. Do them on the preview, then again on production.

1. The address opens over HTTPS, and `http://` redirects to it.
2. `curl -sI` on `/`, `/manifest.json`, `/collision.glb` and one `/assets/*.js` shows the type, the cache rule and the policy of `_headers`; `/no-such-file.glb` answers 404. Look at the cache rule of `/assets/no-such-file.js` too: the rule of `/assets/*` may be put on a 404 as well, as the local server does. If it is, a visitor who asked for a script while another version was live keeps that 404 after a rollback, until they clear the site's data.
3. In Safari and Chrome, in a private window: Play, walk, pause, resume, change the character, reach the entrance, restart. No error in the console. Then `SMOKE_URL=https://playseneca.online npm run release:smoke` in `web/` passes in full. Cloudflare's Web Analytics and Email Obfuscation must stay off: each puts a script of its own into the page, which the policy blocks. Until Web Analytics was turned off on 2026-12-31, 12 of the 64 tests failed on its script.
4. On a phone on mobile data: the page for a computer appears, **Copy link** works, and no `.glb` is requested.
5. The first visit is playable within 5 s on a 50 Mbit/s connection.
6. The footer of About & Credits shows the version of the reviewed package.
7. Production only: LinkedIn's Post Inspector shows the title, the description and the 1200 × 627 picture. LinkedIn keeps a preview for days, so do this before posting.

## Taking it back

**Roll back when** the page does not load for a visitor on a supported browser, the console shows an error on a normal visit, the world is refused (a message about a file that does not match), or a credit or right turns out to be wrong. Do not debug on the live page.

1. In the Cloudflare dashboard, open the project, Deployments, the last good production deployment, and **Rollback to this deployment**. Preview deployments cannot be rolled back to.
2. Run live checks 1 to 3 again. Visitors get the earlier version at their next visit, with no cache to clear unless live check 2 found the 404 it describes.
3. With no good earlier deployment, as on the first day, upload the page that says the game is offline. It is one file and no part of the package:

```bash
npx wrangler pages deploy web/maintenance --project-name <project> --branch main
```

`web/release/rollback.test.ts` rehearses this locally with a browser cache's rules: version A, then B, then A again, with a warm cache and with a tab left open. It cannot show how fast the host itself switches.

## After launch
There are no analytics, so problems arrive only as messages. **Copy bug report** gives a visitor the version, the browser's name and major version, the system's name and the message that was shown; nothing is sent. For the first day, repeat live check 3 morning and evening.
