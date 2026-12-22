.PHONY: install verify verify-web verify-py slice

install:
	npm ci --prefix web --no-audit --no-fund
	cd web && npx playwright install --only-shell chromium
	cd pipeline && uv sync --locked

verify: verify-web verify-py

# The committed navslice fixture, baked by the pipeline: the world of the route tests (M9). No GIS download.
slice:
	$(MAKE) -C pipeline fixture-inputs bake navcheck DATA=$(CURDIR)/data/slice

verify-web: slice
	npm --prefix web run verify

verify-py:
	$(MAKE) -C pipeline lint test
