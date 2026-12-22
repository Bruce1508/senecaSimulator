# web/: browser runtime

Read the root [AGENTS.md](../AGENTS.md) first. This file adds only the rules specific to `web/`.

## Commands (from `web/`)

| Command | Does |
|---|---|
| `npm ci` | Install exactly what `package-lock.json` pins |
| `npm run dev` | Vite dev server |
| `npm run verify` | typecheck → `biome check` → Vitest → `vite build` → Playwright, which is what CI runs |
| `npm run format` | Apply Biome formatting and safe fixes |
| `npm run e2e` | Playwright against the **production build** through `vite preview`; run `npm run build` first |

Add dependencies with `npm install --save-exact <pkg>@<version>` and commit `package-lock.json`.

## Rules

- TypeScript `strict` with `noUncheckedIndexedAccess`. No `any` and no non-null `!`: Biome rejects both.
- World data enters only through `manifest.json` ([ASSET_CONTRACTS](../docs/ASSET_CONTRACTS.md)). Check it with `isManifest` (`src/contracts.ts`), which refuses an unknown major `schema` version.
- Geometry arrives already in the world frame. The browser never reprojects coordinates and never runs GIS code.
- The simulation `step()` is pure: no DOM, `Date`, `performance.now`, `Math.random` or `requestAnimationFrame` inside it. Only the loop module owns the frame callback.
- Every Playwright test fails on any `pageerror` or console error. Never filter an error out to make a test pass; fix its cause.
- File naming: unit tests are `src/**/*.test.ts` (Vitest), and browser tests are `e2e/*.e2e.ts` (Playwright).
- Performance numbers are targets until measured. Report measured ones with device, browser and command.
