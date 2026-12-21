# Contributing

[AGENTS.md](AGENTS.md) holds the engineering rules that apply to people and agents alike. This page covers the workflow.

## Workflow

1. Take the next milestone or scheduled fix from [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).
2. Branch from `main`: `m<N>-<slug>` for a milestone, `fix/<id>-<slug>` for a fix.
3. Keep each PR under about 400 changed lines. A milestone is one PR or a few.
4. Run `make verify`. In the PR description, paste its summary and list anything you did not run.
5. CI must be green. The owner merges, and nothing is pushed, deployed or published without the owner's approval.

## Changes that need more than code

| Change | Also required |
|---|---|
| Bug fix | A regression test that fails before the fix |
| New dependency | An exact version, the updated lockfile, and a reason in the PR |
| Architectural change | A `D-NN` entry in [DECISIONS.md](docs/DECISIONS.md) and the affected doc updated |
| New data source | A `sources.json` entry with URL, licence, SHA-256 and date; licence checked before shipping |
| Asset contract change | A manifest `schema` bump, as [ASSET_CONTRACTS.md](docs/ASSET_CONTRACTS.md) describes |
| Performance claim | The measured number, with device, browser and command; targets stay labelled as targets |

## Never commit

- `data/`
- baked worlds or GLBs
- zips
- `node_modules/` or virtual environments
- secrets or `.env` files

[`.gitignore`](.gitignore) enforces this. Check `git status` before every commit.
