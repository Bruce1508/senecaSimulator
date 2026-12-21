# Validation evidence (Phases 2–3)

The pipeline code that produced these files moved to [`../../pipeline/`](../../pipeline/) in M1. Run it there: `make -C pipeline fetch process navcheck`, with outputs going to `data/processed/`.

This folder keeps the research record. It is read-only:

| File | What |
|---|---|
| `results/audit.json`, `results/audit_phase2.json` | Coverage and height audit (SENECA_DATA_AUDIT) |
| `results/conflicts.json` | Path × building × site conflicts (VALIDATION_REPORT §5) |
| `results/crossval.json` | Phase 2.5 cross-validation. Its routing section predates Phase 3's access and construction filters. |
| `results/navcheck.json` | Phase 3 navmesh variants A–E. It is read by `pipeline/tests/test_navscene.py::test_slice_regressions`, which is stale-artifact risk N-04. |
| `results/navmesh_experiment.json` | Phase 2.5 navmesh/BVH experiment, superseded by `navcheck.json` |
| `audit.json`, `provenance.json` | Phase 2 outputs as first written next to the code |

M1 re-ran the pipeline on the same pinned inputs. `audit.json`, `conflicts.json` and `navcheck.json` matched the Phase 3 outputs value for value, except Recast timings.
