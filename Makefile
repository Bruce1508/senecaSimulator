.PHONY: install verify verify-web verify-api verify-py slice

install:
	npm ci --prefix web --no-audit --no-fund
	npm ci --prefix api --no-audit --no-fund
	cd web && npx playwright install --only-shell chromium
	cd pipeline && uv sync --locked

verify: verify-web verify-api verify-py

# The committed navslice fixture, baked by the pipeline: the world of the route tests (M9). No GIS download.
slice:
	$(MAKE) -C pipeline fixture-inputs bake navcheck DATA=$(CURDIR)/data/slice

verify-web: slice
	npm --prefix web run verify

# The account server against a real MongoDB, downloaded once, and a pretend provider (docs/AUTH.md).
verify-api:
	npm --prefix api run verify

verify-py:
	$(MAKE) -C pipeline lint test
