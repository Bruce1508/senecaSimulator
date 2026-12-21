DATA ?= ../../data
RAW := $(DATA)/raw
OUT := $(DATA)/processed
PY := uv run --frozen python -I
EXP := experiments
THREE := $(EXP)/node_modules/three
export GDAL_DISABLE_READDIR_ON_OPEN := EMPTY_DIR
export UV_PROJECT_ENVIRONMENT ?= $(abspath ../../.venv-validation)

.PHONY: all fetch process navcheck preview test clean-processed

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
	$(PY) crossval.py $(RAW)/osm/campus_bbox.osm $(RAW)/toronto $(RAW)/hrdem $(OUT)/massing_2026_campus.geojson $(RAW)/seneca_map/NH-Campus-Map-2025.pdf $(OUT)/conflicts.json $(OUT)/preview.json $(OUT) > $(OUT)/crossval.log
	cp $(OUT)/audit.json $(OUT)/conflicts.json $(OUT)/crossval.json results/

navcheck: $(EXP)/node_modules
	$(PY) navscene.py build $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json $(OUT)/conflicts.json $(RAW)/hrdem agent.json $(OUT)/navscenes
	cd $(EXP) && node navmesh_check.mjs $(abspath $(OUT))/navscenes $(abspath $(OUT))/navpaths.json
	$(PY) navscene.py check $(OUT)/navscenes $(OUT)/navpaths.json agent.json $(OUT)/navcheck.json
	cp $(OUT)/navcheck.json results/

preview: $(EXP)/node_modules
	$(PY) build_preview.py preview_template.html $(OUT)/preview.json $(OUT)/audit.json $(OUT)/preview_extra.json $(THREE)/build/three.module.js $(THREE)/examples/jsm/controls/OrbitControls.js ../CAMPUS_PREVIEW.html

test:
	uv run --frozen pytest -q

clean-processed:
	rm -rf $(OUT)
