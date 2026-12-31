# Seneca Simulator

A 3D walk around part of Seneca Polytechnic's Newnham Campus in Toronto, in a desktop browser. Start in the parking lot, find the entrance of the CITE building (K on campus), then explore the grounds. It is an independent student project, not an official Seneca Polytechnic product.

![The south face of the CITE building in the game](web/release/public/share.jpg)

- **The campus** is baked offline from lidar, OpenStreetMap and City of Toronto open data. Some façades and plants are estimated.
- **The player** walks, runs, jumps, vaults, climbs and crouches at a fixed 60 Hz step, in first or third person, as a character you can change.
- **In the browser:** TypeScript and three.js, with no analytics. Nobody needs an account; signing in with Google is optional and keeps a character across devices ([docs/AUTH.md](docs/AUTH.md)).

**Status:** the public alpha is live at https://playseneca.online (desktop browsers). [docs/RELEASE.md](docs/RELEASE.md) says how it is released, and [research/HANDOFF.md](research/HANDOFF.md) has the current state and the next action.

## Quick start

Requires Node 24+, [uv](https://docs.astral.sh/uv/) and make.

```bash
make install                 # npm ci (web, api), Playwright Chromium, uv sync (all from lockfiles)
make verify                  # every check CI runs
npm --prefix web run dev     # the bake in data/processed/k_cite/ (make -C pipeline fetch process bake navcheck)
npm --prefix web run release:verify   # package that bake into web/dist-release/ and check it; publishes nothing
```

## Layout

| Path | Contents |
|---|---|
| `web/` | Browser runtime: TypeScript, Vite, Vitest, Playwright |
| `api/` | Optional account server: TypeScript, Express, MongoDB; the live game offers sign-in with it |
| `pipeline/` | Offline world bake: Python, uv, pytest, Ruff |
| `research/` | Phase 1–3 research reports and evidence |
| `docs/` | Product, architecture, pipeline, contracts, budgets, tests, plan, decisions |
| `data/` | Local downloads and processed data; not in Git |

## Docs

- [Product](docs/PRODUCT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Implementation plan](docs/IMPLEMENTATION_PLAN.md)
- [Decisions](docs/DECISIONS.md)
- [Test strategy](docs/TEST_STRATEGY.md)
- [Release and rollback](docs/RELEASE.md)
- [Accounts](docs/AUTH.md)
- [Contributing](CONTRIBUTING.md)
- Agent instructions: [AGENTS.md](AGENTS.md)

## Data and licences

Raw datasets are not stored in Git. Each source is listed with its URL, licence and SHA-256 in [pipeline/sources.json](pipeline/sources.json), and `make -C pipeline fetch` downloads and hash-verifies them into `data/raw/`.

Shipped exterior data is limited to:
- OpenStreetMap (ODbL, © OpenStreetMap contributors);
- NRCan HRDEM (Open Government Licence – Canada);
- City of Toronto open data (Open Government Licence – Toronto).

The character's head shapes come from MakeHuman (CC0 1.0). The game's About & Credits lists every source of the shipped world.

This project is not affiliated with or endorsed by Seneca Polytechnic.
