# Seneca Simulator

A browser-based 3D exploration of Seneca Polytechnic's Newnham Campus in Toronto, built from open geodata. The first milestone is the K/CITE exterior vertical slice: walk in first person from parking lot 231384816 to the K/CITE entrance.

**Status:** milestone M0, the engineering harness. There is no game code yet. [research/HANDOFF.md](research/HANDOFF.md) has the current state and the next action.

## Quick start

Requires Node 24+, [uv](https://docs.astral.sh/uv/) and make.

```bash
make install                 # npm ci, Playwright Chromium, uv sync (all from lockfiles)
make verify                  # every check CI runs
npm --prefix web run dev     # orbit view of the bake in data/processed/k_cite/ (make -C pipeline fetch process bake navcheck)
```

## Layout

| Path | Contents |
|---|---|
| `web/` | Browser runtime: TypeScript, Vite, Vitest, Playwright |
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
- [Contributing](CONTRIBUTING.md)
- Agent instructions: [AGENTS.md](AGENTS.md)

## Data and licences

Raw datasets are not stored in Git. Each source is listed with its URL, licence and SHA-256 in [pipeline/sources.json](pipeline/sources.json), and `make -C pipeline fetch` downloads and hash-verifies them into `data/raw/`.

Shipped exterior data is limited to:
- OpenStreetMap (ODbL, © OpenStreetMap contributors);
- NRCan HRDEM (Open Government Licence – Canada);
- City of Toronto open data (Open Government Licence – Toronto).

This project is not affiliated with or endorsed by Seneca Polytechnic.
