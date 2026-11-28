# 🤖 AI Agent Engineering Guidelines (`AGENTS.md`)

> **Repository:** [iliachry/omniverse-improv](https://github.com/iliachry/omniverse-improv)  
> **Mission:** Production-grade NVIDIA Omniverse Kit, OpenUSD, Isaac Sim Robotics, WebGL 3D Studio, and Synthetic Data (SDG) starter repository.

---

## 🚨 Cardinal Rule: CI/CD Pipelines Must Never Fail

1. **Local Pre-Verification**: Before pushing, every AI agent **MUST** run and pass the full local validation protocol (unit tests, USD generators, robotics solvers, and static bundle build).
2. **Push & Monitor**: The agent **MUST** push commits to `origin main` and monitor GitHub Actions CI runs via the GitHub API to guarantee that remote CI runners on all platforms (`ubuntu-latest`, `windows-latest`) report **SUCCESS** (`conclusion: "success"`).
3. **Zero Tolerance for Failures**: If any CI pipeline fails remotely, the agent must immediately inspect run logs, fix the failure, re-verify locally, push again, and confirm green status before declaring the task complete.

---

## ✅ Mandatory Pre-Completion Verification Checklist

Run these commands in order. If any step fails, diagnose and fix the issue before declaring work done:

```powershell
# 1. Run the entire automated unit test suite (must pass 100%)
pytest tests/ -v

# 2. Validate all standalone OpenUSD scene generators & robotics solvers
python usd_generators/generate_physics_playground.py
python usd_generators/generate_procedural_scene.py
python usd_generators/generate_robotics_arm.py
python usd_generators/generate_block_tower.py
python usd_generators/generate_warehouse_digital_twin.py
python usd_generators/generate_bim_cesium_stage.py
python usd_generators/clash_detector.py
python usd_generators/export_3dtiles.py
python usd_generators/prompt_to_usd.py
python robotics/ik_solver.py

# 3. Validate the Synthetic Data Generation (SDG) pipeline & dataset export
python replicator/generate_synthetic_dataset_standalone.py
python replicator/export_coco_yolo.py

# 4. Validate Apple USDZ packaging pipeline (OpenUSD validators + AR QuickLook rules)
python usd_generators/export_usdz.py --input usd_generators/output_physics_playground.usda --check

# 5. Rebuild the static GitHub Pages bundle and validate JavaScript syntax
python usd_viewer/export_static_demo.py
for f in $(find usd_viewer/static/js e2e scripts -name '*.js' -o -name '*.mjs'); do node --check "$f"; done

# 5b. Browser walkthrough (needs `npm ci`); after any usd_viewer/static change also re-record the video
node e2e/studio.spec.mjs --no-video
scripts/render_walkthrough.sh

# 6. Push and Verify Remote GitHub Actions CI Run Status
git push origin main
# Query GitHub Actions API to confirm conclusion is "success"
```

---

## 📐 Architecture & Coding Guidelines

### 1. Robust Import Paths & Cross-Platform Execution
* Standalone scripts in `usd_generators/`, `replicator/`, `robotics/`, and `usd_viewer/` are executed both from the root directory (by CI/CD runners) and directly inside their subfolders.
* **Always** bootstrap `sys.path` defensively at the top of standalone scripts:
  ```python
  import os
  import sys

  CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
  WORKSPACE_DIR = os.path.dirname(CURRENT_DIR)
  if CURRENT_DIR not in sys.path:
      sys.path.insert(0, CURRENT_DIR)
  if WORKSPACE_DIR not in sys.path:
      sys.path.insert(0, WORKSPACE_DIR)
  ```

### 2. Relative URLs for Web Assets & Dual-Mode Endpoints
* The WebGL 3D Studio runs both locally (`python usd_viewer/server.py`) and as a static build on GitHub Pages / Custom Domains (`https://iliachry.gr/omniverse-improv/`).
* **Never hardcode absolute web paths** (e.g. `/api/...` or `/sdg_media/...`).
* Use dual-mode relative fetching:
  ```javascript
  let res = await fetch("api/stages.json").catch(() => null);
  if (!res || !res.ok) {
    res = await fetch("/api/stages");
  }
  ```

### 3. Omniverse Kit API Guardrails
* **Window Styling**: In `omni.ui`, assign styles to `self._window.frame.style = STYLE` (not `self._window.style`).
* **Window Flags**: Do not pass unsupported bitflags (e.g. `flags=ui.WINDOW_FLAGS_NO_SCROLLBAR`) to `omni.ui.Window` constructor.
* **Dual Runtimes**: Ensure all core logic in `core/` can run headless with `pxr` alone without requiring `omni.usd` / Kit to be present.

### 4. Determinism, Validation & the Studio
* Generators must save with `core.openusd.stage_utils.save_stage(stage)` (sets `defaultPrim`, rounds floats to 6 decimals); never call `stage.GetRootLayer().Save()` directly.
* `usd_parser` rotation angles equal three.js Euler order `"XYZ"` and USD `rotateZYX`; the browser writer (`usda_writer.js`) depends on this (`tests/test_usd_roundtrip.py::test_rotation_convention_matches_threejs_xyz`).
* Web libraries are vendored (`scripts/vendor_web_deps.sh`); do not add CDN `<script>` tags. CesiumJS is the one lazy CDN load.
* New user-facing features get a `FEAT-XX` row in `docs/FEATURE_CATALOG.md` and a check in `e2e/studio.spec.mjs` or `tests/`.

### 5. Git Hygiene & Artifact Safety
* Never commit heavy build directories:
  * `kit-app-template/_build/`, `kit-app-template/_repo/`, `.venv/`, `.pytest_cache/`, `_sdg_output/`
* Keep all test artifacts temporary or cleaned up via `pytest` fixtures (`tmp_path`).

---

## 🧪 CI/CD Matrix Reference

The GitHub Actions workflow runs on every push and PR:
* **Operating Systems:** `ubuntu-latest`, `windows-latest`
* **Python Versions:** `3.10`, `3.11` (plus an `e2e` job: Node 22 + Playwright Chromium on `ubuntu-latest`)
* **Checks:**
  1. `pip install -r requirements.txt`
  2. Execution of all generator scripts in `usd_generators/`
  3. Execution of `replicator/generate_synthetic_dataset_standalone.py`
  4. Execution of `pytest tests/ -v`
  5. Deployment of `docs/` to GitHub Pages
