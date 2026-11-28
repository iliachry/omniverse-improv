"""OpenUSD stage and USDZ package validation.

Runs the validators that ship with OpenUSD (`pxr.UsdValidation`, usd-core >= 24.11)
and adds the Apple AR QuickLook rules that the stock validators do not cover:
Y-up, a defaultPrim, metersPerUnit authored, and only usdc/usda/png/jpg inside
a package. Returns plain dicts so callers (CLI, tests, CI) need no pxr types.
"""

from __future__ import annotations

import os
import zipfile
from typing import Dict, List

from pxr import Usd, UsdGeom

try:
    from pxr import UsdValidation

    HAS_USD_VALIDATION = True
except ImportError:  # usd-core < 24.11
    HAS_USD_VALIDATION = False

#: File types AR QuickLook accepts inside a .usdz archive.
ARKIT_PACKAGE_EXTENSIONS = {".usda", ".usdc", ".usd", ".png", ".jpg", ".jpeg"}

#: USDZ spec: every stored file's data must start on a 64-byte boundary.
USDZ_ALIGNMENT = 64


def _issue(rule: str, message: str, severity: str = "error") -> Dict[str, str]:
    return {"rule": rule, "severity": severity, "message": message}


def check_usdz_archive(path: str) -> List[Dict[str, str]]:
    """Check the zip-level USDZ rules: stored (uncompressed), 64-byte aligned, allowed types."""
    issues: List[Dict[str, str]] = []
    with zipfile.ZipFile(path) as zf, open(path, "rb") as raw:
        infos = zf.infolist()
        if not infos:
            return [_issue("usdz.empty", "archive has no entries")]
        if os.path.splitext(infos[0].filename)[1].lower() not in {".usda", ".usdc", ".usd"}:
            issues.append(_issue("usdz.root_layer", f"first entry {infos[0].filename!r} is not a USD layer"))
        for info in infos:
            if info.compress_type != zipfile.ZIP_STORED:
                issues.append(_issue("usdz.compression", f"{info.filename} is compressed"))
            ext = os.path.splitext(info.filename)[1].lower()
            if ext not in ARKIT_PACKAGE_EXTENSIONS:
                issues.append(_issue("arkit.file_type", f"{info.filename} has unsupported type {ext!r}"))
            # Local header: 30 fixed bytes + name + extra; data follows.
            raw.seek(info.header_offset + 26)
            name_len = int.from_bytes(raw.read(2), "little")
            extra_len = int.from_bytes(raw.read(2), "little")
            data_offset = info.header_offset + 30 + name_len + extra_len
            if data_offset % USDZ_ALIGNMENT:
                issues.append(_issue("usdz.alignment", f"{info.filename} data at offset {data_offset} is not 64-byte aligned"))
    return issues


def validate_stage(path: str, arkit: bool = False) -> List[Dict[str, str]]:
    """Validate a .usda/.usdc/.usdz file. `arkit=True` adds the AR QuickLook rules."""
    issues: List[Dict[str, str]] = []
    stage = Usd.Stage.Open(path)
    if stage is None:
        return [_issue("usd.open", f"cannot open {path}")]

    if HAS_USD_VALIDATION:
        registry = UsdValidation.ValidationRegistry()
        ctx = UsdValidation.ValidationContext(registry.GetOrLoadAllValidators())
        for err in ctx.Validate(stage):
            sev = "error" if err.GetType() == UsdValidation.ValidationErrorType.Error else "warning"
            name = err.GetValidator().GetMetadata().name if err.GetValidator() else "usdValidation"
            issues.append(_issue(f"{name}/{err.GetName()}", err.GetMessage(), sev))

    default_prim = stage.GetDefaultPrim()
    if not (default_prim and default_prim.IsValid()):
        if not any(i["rule"].endswith("MissingDefaultPrim") for i in issues):
            issues.append(_issue("stage.default_prim", "stage has no valid defaultPrim"))

    if arkit:
        if UsdGeom.GetStageUpAxis(stage) != UsdGeom.Tokens.y:
            issues.append(_issue("arkit.up_axis", "AR QuickLook expects upAxis = Y"))
        if not stage.HasAuthoredMetadata("metersPerUnit"):
            issues.append(_issue("arkit.meters_per_unit", "metersPerUnit is not authored"))
        if path.lower().endswith(".usdz"):
            issues.extend(check_usdz_archive(path))

    return issues


def errors_only(issues: List[Dict[str, str]]) -> List[Dict[str, str]]:
    return [i for i in issues if i["severity"] == "error"]
