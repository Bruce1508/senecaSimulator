# web/: browser runtime

Read the root [AGENTS.md](../AGENTS.md) first. This file adds only the rules specific to `web/`.

## Commands (from `web/`)

| Command | Does |
|---|---|
| `npm ci` | Install exactly what `package-lock.json` pins |
| `npm run dev` | Vite dev server on the real bake, `../data/processed/k_cite/` (`--mode bake`); `npx vite` serves the synthetic fixture world instead |
| `npm run verify` | typecheck → `biome check` → Vitest → `vite build` → Playwright, which is what CI runs. The route tests need the slice world: run `make slice` from the root first (`make verify-web` does) |
| `npm run format` | Apply Biome formatting and safe fixes |
| `npm run e2e` | Playwright against the **production build** through `vite preview` on port 4317; run `npm run build` first. The build ships the world in Vite's `publicDir`: the committed fixture `../contracts/fixtures/synthetic/`, or the bake with `npm run build -- --mode bake`. The `slice` project builds `dist-slice/` with `--mode slice` (the `make slice` bake, or `SLICE_WORLD=<dir>`) and serves it on port 4318. The `light` project serves `e2e/light/` from source on port 4316; the `avatar` project runs after `chromium` |
| `SLICE_WORLD=../data/processed/k_cite npx vitest run src/route.test.ts` and `… npx playwright test --project slice` | The route tests on the real bake instead of the fixture bake |
| `npm run e2e:webkit` | The same E2E in WebKit, before a release; once per machine `npx playwright install webkit`. Not in CI |
| `npm run release:verify` | Packages the public page around the approved bake into `dist-release/` and checks that exact folder in Chrome and WebKit; publishes nothing ([RELEASE](../docs/RELEASE.md)). `npm run build:public` alone builds it into `dist-public/`, for the `public` E2E project on port 4320 |
| `npm run e2e:accounts` | Builds the public page with accounts into `dist-accounts/` and tests it against `../api/` over local HTTPS ([AUTH](../docs/AUTH.md)); needs `npm --prefix ../api ci` and `make slice` |
| `npm run perf` | The perf replay ([PERFORMANCE_BUDGET](../docs/PERFORMANCE_BUDGET.md)): builds the real bake into `dist-bake/`, serves it on port 4319, replays the route 3 times at 1440×900, DPR 2, and writes `perf_report.json` with the device it ran on. Local only; never in `npm run e2e` |

Add dependencies with `npm install --save-exact <pkg>@<version>` and commit `package-lock.json`.

## Rules

- TypeScript `strict` with `noUncheckedIndexedAccess`. No `any` and no non-null `!`: Biome rejects both.
- Every `vite build` fails over the download budget (`budget.ts`). Shrink what exceeds it; never raise the limit.
- World data enters only through `manifest.json` ([ASSET_CONTRACTS](../docs/ASSET_CONTRACTS.md)), loaded by `loadWorld` (`src/world.ts`): it refuses what `isManifest` (`src/contracts.ts`) rejects, an unknown major `schema` included, and an asset (GLB, `trees.bin` or `shrubs.bin`) whose size or sha256 is not the manifest's, with a visible error.
- Geometry arrives already in the world frame. The browser never reprojects coordinates and never runs GIS code.
- The simulation `step()` is pure: no DOM, `Date`, `performance.now`, `Math.random` or `requestAnimationFrame` inside it. Only the loop module owns the frame callback.
- Every Playwright test fails on any `pageerror` or console error. Never filter an error out to make a test pass; fix its cause. One exception, in `accounts.e2e.ts`: the browser itself logs every refused or cut-off request to the account server, which those tests cause on purpose.
- `main.ts` serves both pages. What only one of them does goes behind `__PUBLIC__`; the public page takes no option from its address.
- Accounts live in `src/account/`, behind `__ACCOUNTS_ENTRY__`. The game calls four functions of `entry.ts` and never waits for one; `sync.ts` has no DOM. A build without accounts must hold no trace of them.
- File naming: unit tests are `src/**/*.test.ts` (Vitest), and browser tests are `e2e/*.e2e.ts` (Playwright).
- Performance numbers are targets until measured. Report measured ones with device, browser and command.
