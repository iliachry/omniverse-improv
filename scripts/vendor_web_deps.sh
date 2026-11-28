#!/usr/bin/env bash
# Rebuild usd_viewer/static/vendor/ from pinned npm releases (no CDN at runtime).
#   three.bundle.min.js     three@0.187.0: three/webgpu + three/tsl (as TSL) + OrbitControls
#   rapier3d-compat.min.js  @dimforge/rapier3d-compat@0.21.0 (WASM inlined), lazy-loaded on Simulate
# Usage: scripts/vendor_web_deps.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/usd_viewer/static/vendor"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

cd "$WORK"
npm init -y >/dev/null
npm i --no-audit --no-fund three@0.187.0 @dimforge/rapier3d-compat@0.21.0 esbuild@0.25 >/dev/null
cat > three-entry.js <<'EOF'
export * from "three/webgpu";
export * as TSL from "three/tsl";
export { OrbitControls } from "three/addons/controls/OrbitControls.js";
EOF

# Both libraries call Math.random only for object UUIDs / handle salts, never for
# simulation state; stepping determinism is asserted by e2e/studio.spec.mjs (FEAT-07).
BANNER='/* gwi:allow-random - vendored third-party code; Math.random is used only for object UUIDs. */'

mkdir -p "$OUT"
npx esbuild three-entry.js --bundle --format=esm --minify --legal-comments=eof --banner:js="$BANNER" --outfile="$OUT/three.bundle.min.js"
npx esbuild node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs --bundle --format=esm --minify --legal-comments=eof --banner:js="$BANNER" --outfile="$OUT/rapier3d-compat.min.js"
cp node_modules/three/LICENSE "$OUT/LICENSE-three.txt"
cp node_modules/@dimforge/rapier3d-compat/LICENSE "$OUT/LICENSE-rapier.txt"
ls -l "$OUT"
