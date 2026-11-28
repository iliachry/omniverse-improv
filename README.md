# Omniverse OpenUSD Starter & 3D Studio

[![CI / USD Validation & Unit Tests](https://github.com/iliachry/omniverse-improv/actions/workflows/ci.yml/badge.svg)](https://github.com/iliachry/omniverse-improv/actions/workflows/ci.yml)
[![Deploy 3D Studio to GitHub Pages](https://github.com/iliachry/omniverse-improv/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/iliachry/omniverse-improv/actions/workflows/deploy-pages.yml)
[![OpenUSD](https://img.shields.io/badge/OpenUSD-usd--core_23.11+-00599C)](https://openusd.org/)
[![Three.js](https://img.shields.io/badge/Three.js-r187_WebGPU-black?logo=three.js)](https://threejs.org/)
[![Rapier](https://img.shields.io/badge/Physics-Rapier_0.21-orange)](https://rapier.rs/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A starter toolkit for **NVIDIA Omniverse Kit** and **OpenUSD**: standalone USD scene
generators (robotics, physics, BIM + Cesium, warehouse, prompt-to-USD), a synthetic-data
pipeline, an Omniverse Kit extension, and a zero-install **browser 3D Studio** that renders
any of those stages, edits them, simulates them and exports them back to USD.

---

## 3D Studio (`usd_viewer/`)

* **WebGPU rendering with WebGL2 fallback** — Three.js r187 `WebGPURenderer`; `?renderer=webgl` forces WebGL2.
* **Outliner** — ARIA tree with keyboard navigation (arrows, Enter) and a path filter.
* **Live material editor** — base colour, emissive, roughness, metallic and opacity of the bound `UsdPreviewSurface`.
* **TSL look editor** — Fresnel rim, blueprint grid, emissive pulse and height ramp node shaders whose uniforms update live (no recompile). Looks are a preview layer; export writes the `UsdPreviewSurface` values.
* **Rapier physics** — rigid bodies and colliders from `UsdPhysics`, contact presets (concrete, rubber, ice, steel), gravity presets, a kick impulse, and deterministic fixed-step simulation.
* **Export `.usda`** — the edited, simulated scene is written by `js/core/usda_writer.js`; `tests/test_usd_roundtrip.py` proves it parses back to the same prims, transforms, materials, physics, BIM and Cesium data.
* **BIM tools** — storey and discipline isolation, X-ray, solar study, clash review with BCF JSON export, 4D construction phasing, and a Cesium globe (CesiumJS is loaded only when you open it).
* **Synthetic dataset viewer** — RGB frames with segmentation masks and 2D boxes drawn from the annotation JSON.

Every feature, where it lives and which test exercises it: [docs/FEATURE_CATALOG.md](docs/FEATURE_CATALOG.md).

## USD toolkit

* **Deterministic generators** — every generator saves through `core.openusd.stage_utils.save_stage`, which sets `defaultPrim` and rounds authored floats to 6 decimals, so output is byte-identical across runs and platforms.
* **Validation** — `core/openusd/validation.py` runs the OpenUSD `UsdValidation` validators plus AR QuickLook rules (Y-up, `defaultPrim`, `metersPerUnit`, stored + 64-byte-aligned USDZ entries).
* **USDZ** — `usd_generators/export_usdz.py` packages reproducibly (zip timestamps pinned) and `--check` validates the result.
* **BIM + Cesium** — IFC-style hierarchy and property sets, WGS84 georeference, OGC 3D Tiles `tileset.json` export.
* **Robotics** — 6-DOF arm with gripper (`UsdPhysics` articulation + drives) and an IK / pick-and-place solver.
* **Synthetic data** — offline multi-modal dataset generator and YOLO / COCO exporters.
* **Kit extension** — `exts/omni.improv.starter`, an `omni.ui` window with stage builders and a physics helper.

---

## Quickstart

```bash
git clone https://github.com/iliachry/omniverse-improv.git
cd omniverse-improv
uv venv && uv pip install -r requirements.txt pytest hypothesis
```

### Run the 3D Studio

```bash
uv run python usd_viewer/server.py
```

Open `http://localhost:8088`. The server binds to `127.0.0.1` only; pass `--host 0.0.0.0` to
reach it from other machines on your LAN (and `--port` to change the port). It serves only the
stages `/api/stages` lists and files inside `replicator/_sdg_output/`. The same Studio is published as a static site from `docs/`
(rebuild it with `uv run python usd_viewer/export_static_demo.py`).

### Generate stages

```bash
uv run python usd_generators/generate_physics_playground.py
uv run python usd_generators/generate_procedural_scene.py
uv run python usd_generators/generate_robotics_arm.py
uv run python usd_generators/generate_block_tower.py
uv run python usd_generators/generate_warehouse_digital_twin.py
uv run python usd_generators/prompt_to_usd.py --prompt "Cyberpunk arena with 12 pillars and floating ruby crystal"
uv run python usd_generators/generate_bim_cesium_stage.py --lat 37.9753 --lon 23.7361 --height 120.0
uv run python usd_generators/export_3dtiles.py --input usd_generators/output_bim_cesium.usda
uv run python usd_generators/clash_detector.py
uv run python robotics/ik_solver.py
uv run python replicator/generate_synthetic_dataset_standalone.py
uv run python replicator/export_coco_yolo.py --format all
```

### Package for AR QuickLook

```bash
uv run python usd_generators/export_usdz.py --input usd_generators/output_bim_cesium.usda --check
```

### Native Omniverse Kit (RTX GPU, Windows)

```powershell
.\launch_omniverse_editor.bat
.\launch_omniverse_usd.bat usd_generators\output_bim_cesium.usda
```

---

## Testing

```bash
uv run pytest tests/ -v
```

90 tests across 9 files. The 4 browser tests in `tests/test_studio_e2e.py` run
`e2e/studio.spec.mjs` in headless Chromium and are skipped unless Node and Playwright are installed:

```bash
npm ci
npx playwright install chromium
```

| File | Tests | Covers |
|------|------:|--------|
| `tests/test_usd_roundtrip.py` | 39 | determinism, validators, USDZ, browser writer round-trip, property-based tests (Hypothesis) |
| `tests/test_bim_cesium.py` | 8 | BIM stage, 3D Tiles, clashes, 4D phasing |
| `tests/test_advanced_features.py` | 5 | IK, pick-and-place, prompt-to-USD, warehouse, YOLO/COCO |
| `tests/test_refactored_core.py` | 5 | stage utils, clash AABB, BCF, phasing engine, facility builder |
| `tests/test_extension_core.py` | 4 | Kit extension stage builder and physics helper |
| `tests/test_studio_e2e.py` | 4 | browser walkthrough, runtime errors, first-paint budgets, exported USDA |
| `tests/test_usd_generators.py` | 3 | physics playground, procedural scene, parser |
| `tests/test_robotics_and_sdg.py` | 2 | articulated robot, USDZ packaging |

### Walkthrough video and evidence

```bash
scripts/render_walkthrough.sh
```

Records the browser walkthrough and writes `artifacts/walkthrough.mp4` (narrated with macOS
`say`, normalised to −14 LUFS), `artifacts/walkthrough_compressed.mp4` (≤ 20 MB),
`artifacts/walkthrough.srt`, `artifacts/ebu_r128_report.txt`, keyframes in `artifacts/frames/`
and a 3×3 contact sheet. `evidence/playwright/report.json` holds every feature check plus
first-paint UX telemetry and runtime diagnostics measured in the page.

### Vendored web libraries

`usd_viewer/static/vendor/` holds pinned builds of three@0.187.0 (WebGPU + TSL + OrbitControls)
and @dimforge/rapier3d-compat@0.21.0. Rebuild them with `scripts/vendor_web_deps.sh`.

---

## Project structure

```text
omniverse-improv/
├── core/
│   ├── openusd/            # stage_utils.py (create, materials, save_stage), validation.py
│   └── bim/                # facility builder, spatial clash, phasing schedule
├── usd_generators/         # stage generators, export_usdz.py, export_3dtiles.py, clash_detector.py
├── usd_viewer/
│   ├── server.py           # local API + static server (port 8088)
│   ├── usd_parser.py       # USD stage -> JSON for the Studio
│   ├── export_static_demo.py
│   └── static/             # index.html, style.css, js/ (ES modules), vendor/
├── replicator/             # synthetic data generation and YOLO/COCO export
├── robotics/               # IK solver, Isaac Sim sandbox
├── exts/omni.improv.starter/  # Omniverse Kit extension
├── apps/                   # Kit app definition
├── e2e/studio.spec.mjs     # Playwright walkthrough
├── tests/                  # pytest suite
├── scripts/                # render_walkthrough.sh, narrate_walkthrough.py, vendor_web_deps.sh, usda_writer_cli.mjs
├── evidence/               # Playwright report, screenshots, exported scene
└── docs/                   # static Studio build (GitHub Pages) + FEATURE_CATALOG.md
```

## License

MIT, see [LICENSE](LICENSE). Vendored Three.js (MIT) and Rapier (Apache-2.0) keep their own
licences in `usd_viewer/static/vendor/`.
