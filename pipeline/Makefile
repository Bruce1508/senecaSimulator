DATA ?= ../data
RAW := $(DATA)/raw
OUT := $(DATA)/processed
PY := uv run --locked python -I
EXP := experiments
FIX := tests/fixtures/navslice
THREE := $(EXP)/node_modules/three
export GDAL_DISABLE_READDIR_ON_OPEN := EMPTY_DIR
export PROJ_NETWORK := OFF

.PHONY: all fetch process navcheck navfixture webfixture avatarhead fixture-inputs bake preview test lint clean-processed

all: fetch process bake navcheck test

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
	rm -f $(OUT)/k_cite/manifest.json
	$(PY) navcheck.py build $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json agent.json $(RAW)/hrdem $(OUT)/k_cite/collision.glb $(OUT)/navscene.json
	cd $(EXP) && node navmesh_check.mjs $(abspath $(OUT))/navscene.json $(abspath $(OUT))/k_cite/collision.glb $(abspath $(OUT))/navpaths.json
	$(PY) navcheck.py check $(OUT)/navscene.json $(OUT)/navpaths.json $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json $(RAW)/hrdem $(OUT)/k_cite/collision.glb agent.json $(OUT)/navcheck.json
	cd $(EXP) && node pack.mjs $(abspath $(OUT))/k_cite hoarding.glb facades.glb ground.glb props.glb $$(cd $(abspath $(OUT))/k_cite && ls context.glb 2>/dev/null)
	$(PY) manifest.py sources.json agent.json $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json $(RAW)/hrdem $(OUT)/navcheck.json $(OUT)/k_cite

navfixture:
	$(PY) navcheck.py fixture $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json $(RAW)/hrdem $(FIX)

webfixture:
	$(PY) webfixture.py agent.json ../contracts/fixtures/synthetic

avatarhead:
	$(PY) avatar_head.py $(RAW)/makehuman ../contracts/avatar/head.json

fixture-inputs:
	$(if $(filter command line,$(origin DATA)),,$(error fixture-inputs overwrites raw inputs: give DATA=<scratch dir>))
	mkdir -p $(RAW)/osm $(RAW)/hrdem $(OUT)
	cp $(FIX)/campus_slice.osm $(RAW)/osm/campus_bbox.osm
	cp $(FIX)/hrdem/TRCA-GTA_2023_meta.json $(RAW)/hrdem/
	gunzip -c $(FIX)/hrdem/TRCA-GTA_2023_dtm.npy.gz > $(RAW)/hrdem/TRCA-GTA_2023_dtm.npy
	gunzip -c $(FIX)/hrdem/TRCA-GTA_2023_dsm.npy.gz > $(RAW)/hrdem/TRCA-GTA_2023_dsm.npy
	cp $(FIX)/crossval.json $(OUT)/crossval.json

bake: $(EXP)/node_modules
	rm -f $(OUT)/k_cite/manifest.json
	$(PY) terrain.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json $(RAW)/hrdem $(OUT)/k_cite
	node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/terrain.glb $(OUT)/k_cite/bake_report.json terrain
	$(PY) buildings.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json agent.json $(RAW)/hrdem $(OUT)/k_cite
	node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/buildings.glb $(OUT)/k_cite/bake_report.json buildings
	$(PY) collision.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json agent.json $(RAW)/hrdem $(OUT)/k_cite
	node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/collision.glb $(OUT)/k_cite/bake_report.json collision
	node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/hoarding.glb $(OUT)/k_cite/bake_report.json hoarding
	$(PY) facades.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json agent.json $(RAW)/hrdem $(OUT)/k_cite
	node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/facades.glb $(OUT)/k_cite/bake_report.json facades
	$(PY) ground.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json agent.json $(RAW)/hrdem $(OUT)/k_cite
	node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/ground.glb $(OUT)/k_cite/bake_report.json ground
	$(PY) props.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json agent.json $(RAW)/hrdem $(OUT)/k_cite
	node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/props.glb $(OUT)/k_cite/bake_report.json props
	$(PY) trees.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json agent.json $(RAW)/hrdem $(OUT)/k_cite
	$(PY) context.py $(RAW)/osm/campus_bbox.osm $(OUT)/crossval.json agent.json $(RAW)/hrdem $(RAW)/toronto/ortho/campus_2025.png $(OUT)/k_cite
	if [ -f $(OUT)/k_cite/context.glb ]; then node $(EXP)/gltf_validate.mjs $(OUT)/k_cite/context.glb $(OUT)/k_cite/bake_report.json context; fi

preview: $(EXP)/node_modules
	$(PY) build_preview.py preview_template.html $(OUT)/preview.json $(OUT)/audit.json $(OUT)/preview_extra.json $(THREE)/build/three.module.js $(THREE)/examples/jsm/controls/OrbitControls.js $(OUT)/CAMPUS_PREVIEW.html

test: $(EXP)/node_modules
	uv run --locked pytest -q

lint:
	uv run --locked ruff check .
	uv run --locked ruff format --check .

clean-processed:
	rm -rf $(OUT)
