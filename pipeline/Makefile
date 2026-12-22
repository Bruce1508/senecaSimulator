DATA ?= ../data
RAW := $(DATA)/raw
OUT := $(DATA)/processed
PY := uv run --locked python -I
EXP := experiments
THREE := $(EXP)/node_modules/three
export GDAL_DISABLE_READDIR_ON_OPEN := EMPTY_DIR
export PROJ_NETWORK := OFF

.PHONY: all fetch process navcheck navfixture bake preview test lint clean-processed

all: fetch process navcheck test

$(EXP)/node_modules: $(EXP)/package-lock.json
	npm ci --prefix $(EXP) --no-audit --no-fund
	touch $@

fetch:
	$(PY) fetch.py $(RAW)

process:
	mkdir -p $(OUT)
	$(PY) analyze.py $(RAW)/osm/campus_bbox.osm $(RAW)/toronto $(RAW)/hrdem $(OUT) > $(OUT)/analyze.log
	$(PY) massing_clip.py $(RAW)/toronto_3d_massing/3dmassingshapefile_2026_wgs84.zip $(OUT)/massing_2026_campus.geojson
	$(PY) conflicts.py $(RAW)/osm/campus_bbox.osm $(RAW)/hrdem $(OUT)/conflicts.json > $(OUT)/conflicts.log
	$(PY) crossval.py $(RAW)/osm/campus_bbox.osm $(RAW)/toronto $(RAW)/hrdem $(RAW)/proj $(OUT)/massing_2026_campus.geojson $(RAW)/seneca_map/NH-Campus-Map-2025.pdf $(OUT)/conflicts.json $(OUT)/preview.json $(OUT) > $(OUT)/crossval.log

navcheck: $(EXP)/node_modules
	$(PY) navscene.py build $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json $(OUT)/conflicts.json $(RAW)/hrdem agent.json $(OUT)/navscenes
	cd $(EXP) && node navmesh_check.mjs $(abspath $(OUT))/navscenes $(abspath $(OUT))/navpaths.json
	$(PY) navscene.py check $(OUT)/navscenes $(OUT)/navpaths.json agent.json $(OUT)/navcheck.json

navfixture:
	$(PY) navscene.py fixture $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json $(OUT)/conflicts.json $(RAW)/hrdem tests/fixtures/navslice

bake: $(EXP)/node_modules
	$(PY) terrain.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json $(RAW)/hrdem $(OUT)/k_cite
	node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/terrain.glb $(OUT)/k_cite/bake_report.json terrain
	$(PY) buildings.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json agent.json $(RAW)/hrdem $(OUT)/k_cite
	node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/buildings.glb $(OUT)/k_cite/bake_report.json buildings
	$(PY) collision.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json agent.json $(OUT)/k_cite
	node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/collision.glb $(OUT)/k_cite/bake_report.json collision

preview: $(EXP)/node_modules
	$(PY) build_preview.py preview_template.html $(OUT)/preview.json $(OUT)/audit.json $(OUT)/preview_extra.json $(THREE)/build/three.module.js $(THREE)/examples/jsm/controls/OrbitControls.js $(OUT)/CAMPUS_PREVIEW.html

test: $(EXP)/node_modules
	uv run --locked pytest -q

lint:
	uv run --locked ruff check .
	uv run --locked ruff format --check .

clean-processed:
	rm -rf $(OUT)
