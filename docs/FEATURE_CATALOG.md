# Feature Catalog

Every user-facing capability, the code that implements it, and the test that exercises it.
`e2e/studio.spec.mjs` is the browser walkthrough (run by `tests/test_studio_e2e.py`); its
results land in `evidence/playwright/report.json`.

| ID | Feature | Implementation | Verified by |
|----|---------|----------------|-------------|
| FEAT-01 | Studio renders USD stages on `WebGPURenderer` with automatic WebGL2 fallback (`?renderer=webgl` forces it) | `usd_viewer/static/js/core/scene_builder.js`, `usd_viewer/usd_parser.py` | `e2e/studio.spec.mjs`, `tests/test_studio_e2e.py`, `tests/test_usd_generators.py` |
| FEAT-02 | Stage outliner: ARIA tree, keyboard navigation, path filter | `usd_viewer/static/js/core/outliner.js` | `e2e/studio.spec.mjs`, `tests/test_studio_e2e.py` |
| FEAT-03 | Prim selection from tree or viewport pick, inspector with USD / physics / BIM data | `usd_viewer/static/js/core/inspector.js`, `usd_viewer/static/js/main.js` | `e2e/studio.spec.mjs`, `tests/test_studio_e2e.py` |
| FEAT-04 | Live UsdPreviewSurface editor (base colour, emissive, roughness, metallic, opacity) | `usd_viewer/static/js/core/inspector.js` | `e2e/studio.spec.mjs`, `tests/test_studio_e2e.py` |
| FEAT-05 | TSL look editor (Fresnel rim, blueprint grid, emissive pulse, height ramp) with live uniforms | `usd_viewer/static/js/core/tsl_looks.js` | `e2e/studio.spec.mjs`, `tests/test_studio_e2e.py` |
| FEAT-06 | Export the edited, simulated scene to `.usda` that round-trips through `usd_parser` | `usd_viewer/static/js/core/usda_writer.js`, `scripts/usda_writer_cli.mjs` | `tests/test_usd_roundtrip.py`, `tests/test_studio_e2e.py`, `e2e/studio.spec.mjs` |
| FEAT-07 | Rapier rigid-body simulation from UsdPhysics with contact presets, gravity presets, kick, deterministic stepping | `usd_viewer/static/js/engines/physics_engine.js` | `e2e/studio.spec.mjs`, `tests/test_studio_e2e.py` |
| FEAT-08 | BIM storey / discipline isolation, X-ray, solar study | `usd_viewer/static/js/bim/bim_manager.js` | `e2e/studio.spec.mjs`, `tests/test_studio_e2e.py` |
| FEAT-09 | BIM clash detection, review drawer and BCF JSON export | `core/bim/spatial_clash.py`, `usd_viewer/static/js/bim/clash_viewer.js` | `tests/test_bim_cesium.py`, `tests/test_refactored_core.py`, `e2e/studio.spec.mjs` |
| FEAT-10 | 4D construction phasing schedule, scrubber and playback | `core/bim/phasing_schedule.py`, `usd_viewer/static/js/bim/phasing_timeline.js` | `tests/test_bim_cesium.py`, `tests/test_refactored_core.py`, `e2e/studio.spec.mjs` |
| FEAT-11 | WGS84 Cesium georeference, OGC 3D Tiles export, lazily loaded Cesium globe | `usd_generators/generate_bim_cesium_stage.py`, `usd_generators/export_3dtiles.py`, `usd_viewer/static/js/engines/cesium_engine.js` | `tests/test_bim_cesium.py`, `e2e/studio.spec.mjs` |
| FEAT-12 | Synthetic dataset generation, YOLO/COCO export and annotation viewer | `replicator/`, `usd_viewer/static/js/sdg/sdg_manager.js` | `tests/test_advanced_features.py`, `e2e/studio.spec.mjs` |
| FEAT-13 | Byte-deterministic USD generators that pass the OpenUSD validators (defaultPrim, canonical floats) | `core/openusd/stage_utils.py`, `core/openusd/validation.py`, `usd_generators/` | `tests/test_usd_roundtrip.py`, `tests/test_usd_generators.py`, `tests/test_refactored_core.py` |
| FEAT-14 | 6-DOF robot articulation, IK solver, capsule geometry in the Studio | `robotics/`, `usd_generators/generate_robotics_arm.py` | `tests/test_advanced_features.py`, `tests/test_robotics_and_sdg.py`, `e2e/studio.spec.mjs` |
| FEAT-15 | Reproducible, 64-byte-aligned AR QuickLook USDZ packages (`export_usdz.py --check`) | `usd_generators/export_usdz.py`, `core/openusd/validation.py` | `tests/test_usd_roundtrip.py`, `tests/test_robotics_and_sdg.py` |
| FEAT-16 | Omniverse Kit extension: stage builder, physics helper, seeded spawners | `exts/omni.improv.starter/` | `tests/test_extension_core.py` |
| FEAT-17 | Prompt-to-USD scene generator and warehouse digital twin | `usd_generators/prompt_to_usd.py`, `usd_generators/generate_warehouse_digital_twin.py` | `tests/test_advanced_features.py` |
