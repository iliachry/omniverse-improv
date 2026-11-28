#!/usr/bin/env bash
# Record the Studio walkthrough and render the deliverables in artifacts/:
#   walkthrough.mp4 (+ narration, -14 LUFS), walkthrough_compressed.mp4 (<= 20,000,000 bytes),
#   walkthrough.srt, ebu_r128_report.txt, frames/kf_NN.png, walkthrough_contact_sheet.png (3x3)
# Usage: scripts/render_walkthrough.sh   (needs node + `npm ci`, python with usd-core, ffmpeg, macOS `say`)
set -euo pipefail
cd "$(dirname "$0")/.."

PY="${PYTHON:-python3}"
[ -x .venv/bin/python ] && PY=.venv/bin/python

"$PY" usd_viewer/export_static_demo.py >/dev/null
node e2e/studio.spec.mjs --out evidence
"$PY" scripts/narrate_walkthrough.py

V=artifacts
dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$V/walkthrough.mp4")
fps=$("$PY" -c "print(9 / float('$dur'))")
ffmpeg -y -loglevel error -i "$V/walkthrough.mp4" -vf "fps=$fps,scale=640:-2,tile=3x3" -frames:v 1 "$V/walkthrough_contact_sheet.png"
ls -l "$V"/walkthrough*
