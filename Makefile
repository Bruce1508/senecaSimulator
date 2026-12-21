.PHONY: install verify verify-web verify-py

install:
	npm ci --prefix web --no-audit --no-fund
	cd web && npx playwright install --only-shell chromium
	cd pipeline && uv sync --locked

verify: verify-web verify-py

verify-web:
	npm --prefix web run verify

verify-py:
	cd pipeline && uv run --locked pytest -q
