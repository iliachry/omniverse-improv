#!/usr/bin/env python3
"""
OpenUSD to Apple USDZ & AR QuickLook Exporter.
Converts .usda / .usd scenes into standalone .usdz packages for iOS, macOS,
and Web 3D / AR QuickLook viewing.

Output is byte-reproducible: zip entry timestamps are pinned to the DOS epoch
(1980-01-01 00:00), so re-packaging an unchanged stage yields an identical file
regardless of the source file's mtime. `--check` validates the result against
the stock OpenUSD validators plus the AR QuickLook archive rules.
"""

import argparse
import os
import struct
import sys
import zipfile
from typing import List, Optional

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
WORKSPACE_DIR = os.path.dirname(CURRENT_DIR)
if WORKSPACE_DIR not in sys.path:
    sys.path.insert(0, WORKSPACE_DIR)

try:
    from pxr import Sdf, Usd, UsdUtils
    HAS_USDUTILS = hasattr(UsdUtils, "CreateNewUsdzPackage")
except ImportError:
    HAS_USDUTILS = False

#: DOS date/time for 1980-01-01 00:00:00 (the zip epoch).
_DOS_EPOCH_TIME = 0
_DOS_EPOCH_DATE = (0 << 9) | (1 << 5) | 1
_ALIGN = 64


def _pin_zip_timestamps(path: str) -> None:
    """Overwrite every local + central header timestamp in place (sizes and offsets unchanged)."""
    with zipfile.ZipFile(path) as zf:
        infos = zf.infolist()
        cd_offset = zf.start_dir
    with open(path, "r+b") as fh:
        for info in infos:
            fh.seek(info.header_offset + 10)  # local header: version(2) flags(2) method(2) time date
            fh.write(struct.pack("<HH", _DOS_EPOCH_TIME, _DOS_EPOCH_DATE))
        fh.seek(cd_offset)
        for _ in infos:
            header = fh.read(46)
            if header[:4] != b"PK\x01\x02":
                raise ValueError(f"unexpected central directory record in {path}")
            name_len, extra_len, comment_len = struct.unpack("<HHH", header[28:34])
            fh.seek(-46 + 12, os.SEEK_CUR)
            fh.write(struct.pack("<HH", _DOS_EPOCH_TIME, _DOS_EPOCH_DATE))
            fh.seek(46 - 16 + name_len + extra_len + comment_len, os.SEEK_CUR)


def _write_aligned_usdz(files: List[str], output_path: str) -> None:
    """Spec-compliant fallback writer: stored entries, data padded to 64-byte boundaries."""
    with zipfile.ZipFile(output_path, "w", compression=zipfile.ZIP_STORED) as zf:
        for src in files:
            info = zipfile.ZipInfo(os.path.basename(src), date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED
            name_len = len(info.filename.encode("utf-8"))
            offset = zf.fp.tell()
            pad = (-(offset + 30 + name_len + 4)) % _ALIGN  # +4 for the padding block header
            info.extra = struct.pack("<HH", 0x1986, pad) + b"\x00" * pad
            with open(src, "rb") as fh:
                zf.writestr(info, fh.read())


def package_to_usdz(input_stage_path: str, output_usdz_path: Optional[str] = None) -> str:
    """
    Packages an OpenUSD stage (.usda or .usd) into an Apple-compatible .usdz archive.
    """
    if not os.path.exists(input_stage_path):
        raise FileNotFoundError(f"Input stage not found: {input_stage_path}")

    if not output_usdz_path:
        base, _ = os.path.splitext(input_stage_path)
        output_usdz_path = f"{base}.usdz"

    print(f"[*] Packaging OpenUSD stage to USDZ: {input_stage_path} -> {output_usdz_path}")

    if HAS_USDUTILS:
        # Official Pixar packager: resolves and bundles every referenced asset.
        if UsdUtils.CreateNewUsdzPackage(Sdf.AssetPath(input_stage_path), output_usdz_path):
            _pin_zip_timestamps(output_usdz_path)
            print(f"[OK] USDZ Package created successfully via UsdUtils: {output_usdz_path}")
            return output_usdz_path

    print("[*] Creating USDZ package via the aligned stored-archive fallback...")
    _write_aligned_usdz([input_stage_path], output_usdz_path)
    print(f"[OK] Standalone USDZ Package ready for Apple AR QuickLook: {output_usdz_path}")
    return output_usdz_path


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Package OpenUSD stages to Apple USDZ archives.")
    parser.add_argument("--input", "-i", type=str, default="usd_generators/output_physics_playground.usda", help="Path to input .usda file")
    parser.add_argument("--output", "-o", type=str, default=None, help="Path to output .usdz file")
    parser.add_argument("--check", action="store_true", help="Validate the package (OpenUSD validators + AR QuickLook rules); exit 1 on errors")
    args = parser.parse_args(argv)

    out = package_to_usdz(args.input, args.output)
    print(f"File size: {os.path.getsize(out)} bytes")

    if args.check:
        from core.openusd.validation import errors_only, validate_stage

        issues = validate_stage(out, arkit=True)
        for issue in issues:
            print(f"  [{issue['severity'].upper()}] {issue['rule']}: {issue['message']}")
        errors = errors_only(issues)
        print(f"[{'FAIL' if errors else 'OK'}] AR QuickLook check: {len(errors)} error(s), {len(issues) - len(errors)} warning(s)")
        return 1 if errors else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
