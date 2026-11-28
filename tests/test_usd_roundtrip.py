"""
Round-trip, determinism and AR QuickLook compliance tests.

Covers three guarantees the repository makes:
1. Generators are byte-deterministic (same bytes on every run and platform).
2. Every generated stage and USDZ package passes the OpenUSD validators and the
   AR QuickLook rules (defaultPrim, Y-up, stored + 64-byte-aligned archive).
3. The browser "Export USDA" writer (usd_viewer/static/js/core/usda_writer.js),
   driven through Node, writes a layer that usd_parser reads back to the same
   prims, transforms, materials, physics, lights, cameras, BIM and Cesium data.

Feature catalog (docs/FEATURE_CATALOG.md): FEAT-06 (browser USDA writer round-trip), FEAT-13 (deterministic generators + validators), FEAT-15 (reproducible AR QuickLook USDZ).
"""

import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import zipfile

import numpy as np
import pytest
from hypothesis import HealthCheck, assume, given, settings
from hypothesis import strategies as st
from pxr import Gf, Usd, UsdGeom

from core.openusd.stage_utils import (
    CANONICAL_DECIMALS,
    canonicalize_stage,
    create_pbr_material,
    bind_material,
    save_stage,
)
from core.openusd.validation import check_usdz_archive, errors_only, validate_stage
from usd_generators.export_usdz import _write_aligned_usdz, package_to_usdz
from usd_generators.generate_bim_cesium_stage import build_bim_cesium_stage
from usd_generators.generate_block_tower import build_block_tower_stage
from usd_generators.generate_physics_playground import build_physics_playground
from usd_generators.generate_procedural_scene import build_procedural_scene
from usd_generators.generate_robotics_arm import build_robotics_stage
from usd_generators.generate_warehouse_digital_twin import build_warehouse_digital_twin
from usd_generators.prompt_to_usd import generate_usd_from_prompt
from usd_viewer.usd_parser import parse_usd_stage

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WRITER_CLI = os.path.join(REPO, "scripts", "usda_writer_cli.mjs")
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(NODE is None, reason="node is required to run the browser USDA writer")

GENERATORS = {
    "physics_playground": build_physics_playground,
    "procedural_scene": build_procedural_scene,
    "robotics_arm": build_robotics_stage,
    "block_tower": build_block_tower_stage,
    "warehouse": build_warehouse_digital_twin,
    "prompt": lambda p: generate_usd_from_prompt("Cyberpunk neon arena with 12 pillars and floating ruby crystal core", p),
    "bim_cesium": build_bim_cesium_stage,
}


@pytest.fixture(scope="module")
def generated(tmp_path_factory):
    """Build every stage twice, in two directories, so determinism can be compared."""
    out = {}
    for run in ("a", "b"):
        d = tmp_path_factory.mktemp(f"gen_{run}")
        for name, build in GENERATORS.items():
            path = str(d / f"{name}.usda")
            build(path)
            out.setdefault(name, []).append(path)
    return out


def _sha(path):
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


# ---------------------------------------------------------------------------
# 1. Determinism
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("name", sorted(GENERATORS))
def test_generator_output_is_byte_deterministic(generated, name):
    a, b = generated[name]
    with open(a, encoding="utf-8") as fa, open(b, encoding="utf-8") as fb:
        # Paths embedded in the layer differ between the two tmp dirs; nothing else may.
        ta = fa.read().replace(os.path.dirname(a), "<D>")
        tb = fb.read().replace(os.path.dirname(b), "<D>")
    assert ta == tb


@pytest.mark.parametrize("name", sorted(GENERATORS))
def test_generator_floats_are_canonical(generated, name):
    """No authored float literal carries more than CANONICAL_DECIMALS decimals (no libm ULP noise)."""
    with open(generated[name][0], encoding="utf-8") as fh:
        text = fh.read()
    long_decimals = re.findall(r"(?<![\w.])-?\d+\.(\d{%d,})(?!\w)" % (CANONICAL_DECIMALS + 1), text)
    assert long_decimals == []


def test_committed_stages_match_generators(generated):
    """The .usda files committed under usd_generators/ are exactly what the generators produce."""
    committed = {
        "physics_playground": "output_physics_playground.usda",
        "procedural_scene": "output_procedural_scene.usda",
        "robotics_arm": "output_robotics_arm.usda",
        "block_tower": "output_block_tower.usda",
        "warehouse": "output_warehouse_digital_twin.usda",
        "prompt": "output_prompt_generated.usda",
        "bim_cesium": "output_bim_cesium.usda",
    }
    for name, fname in committed.items():
        a = parse_usd_stage(generated[name][0])
        b = parse_usd_stage(os.path.join(REPO, "usd_generators", fname))
        assert a["prims"] == b["prims"], name
        assert a["materials"] == b["materials"], name


# ---------------------------------------------------------------------------
# 2. Validation + USDZ
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("name", sorted(GENERATORS))
def test_generated_stage_passes_validators(generated, name):
    path = generated[name][0]
    stage = Usd.Stage.Open(path)
    assert stage.GetDefaultPrim().GetPath() == "/World"
    assert errors_only(validate_stage(path, arkit=True)) == []


def test_usdz_is_reproducible_and_arkit_compliant(generated, tmp_path):
    src = generated["physics_playground"][0]
    first = package_to_usdz(src, str(tmp_path / "a.usdz"))
    os.utime(src, (1_900_000_000, 1_900_000_000))  # change mtime; output must not change
    second = package_to_usdz(src, str(tmp_path / "b.usdz"))
    assert _sha(first) == _sha(second)
    assert check_usdz_archive(first) == []
    assert errors_only(validate_stage(first, arkit=True)) == []
    with zipfile.ZipFile(first) as zf:
        assert all(i.date_time == (1980, 1, 1, 0, 0, 0) for i in zf.infolist())


@pytest.mark.parametrize("name_len", [1, 7, 33, 60])
def test_fallback_usdz_writer_aligns_every_entry(tmp_path, name_len):
    """The no-UsdUtils fallback must also honour the 64-byte data alignment rule."""
    layer = tmp_path / ("s" * name_len + ".usda")
    stage = Usd.Stage.CreateNew(str(layer))
    UsdGeom.Xform.Define(stage, "/World")
    save_stage(stage)
    out = tmp_path / "f.usdz"
    _write_aligned_usdz([str(layer)], str(out))
    assert check_usdz_archive(str(out)) == []


def test_validator_flags_missing_default_prim(tmp_path):
    p = tmp_path / "nodefault.usda"
    stage = Usd.Stage.CreateNew(str(p))
    UsdGeom.Xform.Define(stage, "/World")
    stage.GetRootLayer().Save()  # deliberately bypasses save_stage
    rules = [i["rule"] for i in validate_stage(str(p))]
    assert any(r.endswith("MissingDefaultPrim") or r == "stage.default_prim" for r in rules)


# ---------------------------------------------------------------------------
# 3. Browser writer round-trip
# ---------------------------------------------------------------------------

def _close(a, b, tol):
    if isinstance(a, dict):
        return isinstance(b, dict) and a.keys() == b.keys() and all(_close(a[k], b[k], tol) for k in a)
    if isinstance(a, (list, tuple)):
        return isinstance(b, (list, tuple)) and len(a) == len(b) and all(_close(x, y, tol) for x, y in zip(a, b))
    if isinstance(a, float) or isinstance(b, float):
        return math.isclose(float(a), float(b), rel_tol=1e-6, abs_tol=tol)
    return a == b


def _without(d, *keys):
    return {k: v for k, v in d.items() if k not in keys}


def _angle_free(items):
    """Euler angles are not unique (gimbal lock); compare rotations through the world matrix."""
    return [_without(i, "rotation", "matrix") for i in items]


def _matrices_close(xs, ys, tol=1e-3):
    return all(np.allclose(x["matrix"], y["matrix"], atol=tol, rtol=1e-6) for x, y in zip(xs, ys))


def _roundtrip(stage_json, tmp_path):
    proc = subprocess.run(
        [NODE, WRITER_CLI], input=json.dumps(stage_json), capture_output=True, text=True, check=True
    )
    out = tmp_path / "roundtrip.usda"
    out.write_text(proc.stdout, encoding="utf-8")
    return str(out), parse_usd_stage(str(out))


def _assert_same_scene(a, b, tol=1e-4):
    assert _close(a["materials"], b["materials"], tol)
    assert _close(_angle_free(a["prims"]), _angle_free(b["prims"]), tol)
    assert _matrices_close(a["prims"], b["prims"])
    assert _close(_angle_free(a["lights"]), _angle_free(b["lights"]), tol)
    assert _matrices_close([l for l in a["lights"]], [l for l in b["lights"]])
    assert _close(_angle_free(a["cameras"]), _angle_free(b["cameras"]), tol)
    assert _close(a["cesium"], b["cesium"], tol)
    assert a["metadata"]["upAxis"] == b["metadata"]["upAxis"]
    assert math.isclose(a["metadata"]["metersPerUnit"], b["metadata"]["metersPerUnit"])


@needs_node
@pytest.mark.parametrize("name", sorted(GENERATORS))
def test_browser_writer_roundtrips_every_stage(generated, name, tmp_path):
    original = parse_usd_stage(generated[name][0])
    path, again = _roundtrip(original, tmp_path)
    _assert_same_scene(original, again)
    assert errors_only(validate_stage(path, arkit=True)) == []


@needs_node
def test_browser_writer_preserves_live_edits(generated, tmp_path):
    """Edits made in the Studio (moved prim, retuned material) survive export -> parse."""
    data = parse_usd_stage(generated["physics_playground"][0])
    prim = next(p for p in data["prims"] if p["physics"]["isRigidBody"])
    prim["position"] = [12.5, 340.25, -7.0]
    prim["rotation"] = [10.0, 20.0, 30.0]
    mat = data["materials"][prim["materialPath"]]
    mat["roughness"], mat["metallic"], mat["diffuseColor"] = 0.123, 0.987, [0.1, 0.2, 0.3]
    _, again = _roundtrip(data, tmp_path)
    got = next(p for p in again["prims"] if p["path"] == prim["path"])
    assert _close(got["position"], prim["position"], 1e-4)
    assert _close(got["rotation"], prim["rotation"], 1e-4)
    assert _close(again["materials"][prim["materialPath"]], mat, 1e-5)


def test_rotation_convention_matches_threejs_xyz():
    """usd_parser angles (Decompose X,Y,Z) == USD rotateZYX == three.js Euler 'XYZ'.

    The viewer applies them as Euler 'XYZ' and the writer emits rotateZYX; a regression
    here (e.g. writing rotateXYZ) mis-rotates every multi-axis prim on export.
    """
    stage = Usd.Stage.CreateInMemory()
    x = UsdGeom.Xform.Define(stage, "/a")
    x.AddRotateXYZOp().Set(Gf.Vec3d(-30, 40, 25))
    m = x.ComputeLocalToWorldTransform(0)
    a = m.ExtractRotation().Decompose(Gf.Vec3d.XAxis(), Gf.Vec3d.YAxis(), Gf.Vec3d.ZAxis())

    def rot(axis, deg):
        t = math.radians(deg)
        c, s = math.cos(t), math.sin(t)
        return {
            "x": np.array([[1, 0, 0], [0, c, -s], [0, s, c]]),
            "y": np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]]),
            "z": np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]]),
        }[axis]

    three_xyz = rot("x", a[0]) @ rot("y", a[1]) @ rot("z", a[2])  # THREE.Matrix4.makeRotationFromEuler
    usd_col = np.array([[m[r][c] for c in range(3)] for r in range(3)]).T
    assert np.allclose(three_xyz, usd_col)

    y = UsdGeom.Xform.Define(stage, "/b")
    y.AddRotateZYXOp().Set(Gf.Vec3d(*a))
    assert Gf.IsClose(y.ComputeLocalToWorldTransform(0), m, 1e-6)  # rotate ops evaluate in float


# ---------------------------------------------------------------------------
# 4. Property-based tests
# ---------------------------------------------------------------------------

finite = st.floats(min_value=-1e4, max_value=1e4, allow_nan=False, allow_infinity=False)
angle = st.floats(min_value=-179.0, max_value=179.0, allow_nan=False)
positive = st.floats(min_value=0.5, max_value=500.0, allow_nan=False)
unit = st.floats(min_value=0.0, max_value=1.0, allow_nan=False)


@settings(max_examples=60, deadline=None)
@given(values=st.lists(finite, min_size=1, max_size=12))
def test_canonicalize_is_idempotent(values):
    stage = Usd.Stage.CreateInMemory()
    xf = UsdGeom.Xform.Define(stage, "/World")
    ops = [xf.AddTranslateOp(opSuffix=f"t{i}") for i in range(len(values))]
    for op, v in zip(ops, values):
        op.Set(Gf.Vec3d(v, -v, v / 3.0))
    canonicalize_stage(stage)
    snapshot = stage.GetRootLayer().ExportToString()
    assert canonicalize_stage(stage) == 0
    assert stage.GetRootLayer().ExportToString() == snapshot
    for op, v in zip(ops, values):
        got = op.Get()
        assert all(abs(g - round(e, CANONICAL_DECIMALS)) < 1e-9 for g, e in zip(got, (v, -v, v / 3.0)))


prim_strategy = st.fixed_dictionaries({
    "kind": st.sampled_from(["Cube", "Sphere", "Cylinder", "Capsule"]),
    "pos": st.tuples(finite, finite, finite),
    "rot": st.tuples(angle, angle, angle),
    "scale": st.tuples(*[st.floats(min_value=0.2, max_value=5.0, allow_nan=False)] * 3),
    "size": positive,
    "color": st.tuples(unit, unit, unit),
    "rough": unit,
    "metal": unit,
    "rigid": st.booleans(),
    "mass": st.floats(min_value=0.1, max_value=100.0, allow_nan=False),
})


@needs_node
@settings(max_examples=25, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(prims=st.lists(prim_strategy, min_size=1, max_size=6))
def test_random_scenes_roundtrip_through_browser_writer(prims, tmp_path):
    from pxr import UsdPhysics

    import uuid

    # Gf.Matrix4d.Factor() (used by the RigidBodyOrientationScale validator) has no unique
    # scale orientation when two scale components are equal: rounding noise in the exported
    # rotation then flips it between 0 and 90 degrees. Skip that degenerate input for rigid bodies.
    for p in prims:
        sx, sy, sz = p["scale"]
        assume(not p["rigid"] or min(abs(sx - sy), abs(sy - sz), abs(sx - sz)) > 1e-3)

    src = tmp_path / f"random_{uuid.uuid4().hex}.usda"  # USD keeps layers registered per identifier
    stage = Usd.Stage.CreateNew(str(src))
    UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.y)
    UsdGeom.SetStageMetersPerUnit(stage, 0.01)
    UsdGeom.Xform.Define(stage, "/World")
    for i, p in enumerate(prims):
        g = getattr(UsdGeom, p["kind"]).Define(stage, f"/World/P{i}")
        if p["kind"] == "Cube":
            g.CreateSizeAttr(p["size"])
        else:
            g.CreateRadiusAttr(p["size"] / 2)
            if p["kind"] != "Sphere":
                g.CreateHeightAttr(p["size"])
        xf = UsdGeom.Xformable(g)
        xf.AddTranslateOp().Set(Gf.Vec3d(*p["pos"]))
        xf.AddRotateXYZOp().Set(Gf.Vec3d(*p["rot"]))
        xf.AddScaleOp().Set(Gf.Vec3f(*p["scale"]))  # non-uniform: exercises scale/rotation split
        mat = create_pbr_material(stage, f"/World/Looks/M{i}", p["color"], p["rough"], p["metal"])
        bind_material(g.GetPrim(), mat)
        if p["rigid"]:
            UsdPhysics.RigidBodyAPI.Apply(g.GetPrim())
            UsdPhysics.CollisionAPI.Apply(g.GetPrim())
            UsdPhysics.MassAPI.Apply(g.GetPrim()).CreateMassAttr(p["mass"])
    save_stage(stage)

    original = parse_usd_stage(str(src))
    path, again = _roundtrip(original, tmp_path)
    _assert_same_scene(original, again, tol=1e-3)
    # Random inputs can be invalid on their own (e.g. a non-uniformly scaled sphere
    # collider); the writer must not add errors the source did not already have.
    rules = lambda p: sorted(i["rule"] for i in errors_only(validate_stage(p, arkit=True)))
    assert rules(path) == rules(str(src))
