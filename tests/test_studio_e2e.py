"""
Browser end-to-end test for the OpenUSD 3D Studio.

Builds docs/ (the static Studio), runs e2e/studio.spec.mjs in headless Chromium, then
checks two things Python can verify better than the browser:
  * the walkthrough reported every feature check passing with zero page errors,
    console errors, failed requests and HTTP errors (FEAT-01 .. FEAT-12, FEAT-14);
  * the .usda the Studio exported after editing a material and running physics
    (FEAT-06, FEAT-07) is valid OpenUSD, passes the AR QuickLook checks, and carries
    the simulated pose and the edited roughness.

Skipped when node or the `playwright` npm package (npm ci) is not available.
Feature catalog (docs/FEATURE_CATALOG.md): FEAT-01, FEAT-02, FEAT-03, FEAT-04, FEAT-05,
FEAT-06, FEAT-07, FEAT-08, FEAT-09, FEAT-10, FEAT-11, FEAT-12, FEAT-14.
"""

import json
import os
import shutil
import subprocess

import pytest

from core.openusd.validation import errors_only, validate_stage
from usd_viewer.export_static_demo import build_static_demo
from usd_viewer.usd_parser import parse_usd_stage

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPEC = os.path.join(REPO, "e2e", "studio.spec.mjs")


def _playwright_available() -> bool:
    if shutil.which("node") is None:
        return False
    probe = subprocess.run(
        ["node", "-e", "import('playwright').then(m => m.chromium.executablePath()).then(p => require('fs').accessSync(p))"],
        cwd=REPO, capture_output=True, text=True,
    )
    return probe.returncode == 0


pytestmark = pytest.mark.skipif(not _playwright_available(), reason="node + playwright (npm ci) required")


@pytest.fixture(scope="module")
def walkthrough(tmp_path_factory):
    out = tmp_path_factory.mktemp("e2e")
    build_static_demo()
    proc = subprocess.run(["node", SPEC, "--no-video", "--out", str(out)], cwd=REPO, capture_output=True, text=True, timeout=600)
    report_path = out / "playwright" / "report.json"
    assert report_path.exists(), proc.stdout[-2000:] + proc.stderr[-2000:]
    return out, json.loads(report_path.read_text()), proc


def test_every_feature_check_passes(walkthrough):
    _, report, proc = walkthrough
    failed = [f for f in report["features"] if not f["passed"]]
    assert failed == [], json.dumps(failed, indent=2)
    ids = {f["id"] for f in report["features"]}
    assert {f"FEAT-{n:02d}" for n in (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14)} <= ids
    assert proc.returncode == 0


def test_runtime_is_clean(walkthrough):
    _, report, _ = walkthrough
    for key in ("pageErrors", "consoleErrors", "failedRequests", "httpErrors"):
        assert report[key] == [], (key, report[key])
    assert report["zeroViolations"] is True


def test_first_paint_budgets(walkthrough):
    """Law L1/L4/L8 budgets and WCAG AA, measured in the live DOM at 1440x900 and 390x844."""
    _, r, _ = walkthrough
    assert r["headerRows"] == 1 and r["headerItems"] <= 7
    assert r["visibleInteractiveControls"] <= 24
    assert r["visibleChoiceGroups"] <= 4
    assert r["activeMacroRegions"] <= 3
    assert r["chromeToContentRatio"] <= 0.65
    assert r["horizontalOverflowPx"] == 0 and r["mobile"]["horizontalOverflowPx"] == 0
    assert r["minTapTargetPx"] >= 44 and r["mobile"]["minTapTargetPx"] >= 44
    assert r["wcagContrast"]["minTextContrastRatio"] >= 4.5
    assert r["primaryCtaCount"] == 1


def test_exported_usda_is_valid_and_keeps_edits(walkthrough):
    """FEAT-06 + FEAT-07: the browser export is valid USD carrying the simulated pose and the material edit."""
    out, _, _ = walkthrough
    usda = out / "exported_scene.usda"
    expect = json.loads((out / "exported_scene.expect.json").read_text())
    assert errors_only(validate_stage(str(usda), arkit=True)) == []

    data = parse_usd_stage(str(usda))
    prim = next(p for p in data["prims"] if p["path"] == expect["path"])
    assert all(abs(a - b) < 1e-3 for a, b in zip(prim["position"], expect["position"]))
    assert abs(data["materials"][prim["materialPath"]]["roughness"] - expect["roughness"]) < 1e-6
    assert data["metadata"]["rigidBodyCount"] > 0
