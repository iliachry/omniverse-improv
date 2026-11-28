"""
Standalone Local Web Server for OpenUSD 3D Visualizer and Synthetic Data Dashboard.
Serves the interactive Three.js 3D viewport, USD Outliner, Live PBR Editor, and SDG APIs.
"""

import argparse
import http.server
import json
import mimetypes
import os
import socketserver
import sys
import urllib.parse
from typing import List, Optional

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
WORKSPACE_DIR = os.path.dirname(CURRENT_DIR)
if CURRENT_DIR not in sys.path:
    sys.path.insert(0, CURRENT_DIR)
if WORKSPACE_DIR not in sys.path:
    sys.path.insert(0, WORKSPACE_DIR)

from usd_parser import parse_usd_stage

PORT = 8088
#: Loopback by default; pass ``--host 0.0.0.0`` to expose the Studio on the LAN.
HOST = "127.0.0.1"
STATIC_DIR = os.path.join(CURRENT_DIR, "static")
SDG_DIR = os.path.join(WORKSPACE_DIR, "replicator", "_sdg_output")


#: Directories that hold build output or test evidence, never stages to browse.
SKIP_DIRS = {"node_modules", "__pycache__", "kit-app-template", "docs", "evidence", "artifacts", "e2e"}


def find_usd_files(base_dir: str) -> List[dict]:
    """Find all .usd, .usda, and .usdc files in the workspace."""
    usd_files = []
    for root, dirs, files in os.walk(base_dir):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d not in SKIP_DIRS)
        for file in files:
            if file.endswith((".usda", ".usd", ".usdc")):
                full_path = os.path.join(root, file)
                rel_path = os.path.relpath(full_path, base_dir).replace("\\", "/")
                usd_files.append({
                    "name": file,
                    "relPath": rel_path,
                    "fullPath": full_path,
                    "size": os.path.getsize(full_path)
                })
    usd_files.sort(key=lambda x: x["relPath"])
    return usd_files


def resolve_stage_path(requested: str) -> Optional[str]:
    """Map a ``relPath`` from :func:`find_usd_files` to its file, or ``None``.

    Only stages the workspace listing exposes can be opened: absolute paths,
    ``..`` segments and anything outside the listing are rejected.
    """
    for entry in find_usd_files(WORKSPACE_DIR):
        if entry["relPath"] == requested:
            return entry["fullPath"]
    return None


def resolve_sdg_media(name: str) -> Optional[str]:
    """Map a ``/sdg_media/<name>`` request to a regular file inside ``SDG_DIR``, or ``None``."""
    root = os.path.realpath(SDG_DIR)
    target = os.path.realpath(os.path.join(root, name))
    if os.path.commonpath([root, target]) != root or target == root:
        return None
    return target if os.path.isfile(target) else None


class USDViewerHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC_DIR, **kwargs)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if path == "/api/stages":
            stages = find_usd_files(WORKSPACE_DIR)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(json.dumps(stages).encode("utf-8"))
            return

        elif path == "/api/stage":
            requested = query.get("path", [""])[0]
            if not requested:
                self.send_error(400, "Missing 'path' query parameter")
                return

            target_path = resolve_stage_path(requested)
            if target_path is None:
                self.send_error(404, "Stage not found")
                return

            try:
                stage_data = parse_usd_stage(target_path)
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(json.dumps(stage_data).encode("utf-8"))
            except Exception as e:
                self.send_error(500, f"Error parsing USD stage: {str(e)}")
            return

        elif path == "/api/sdg":
            # Return dataset annotations if available
            annotations_path = os.path.join(SDG_DIR, "dataset_annotations.json")
            if os.path.exists(annotations_path):
                with open(annotations_path, "r") as f:
                    data = json.load(f)
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(json.dumps(data).encode("utf-8"))
            else:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(json.dumps({"totalFrames": 0, "frames": []}).encode("utf-8"))
            return

        elif path.startswith("/sdg_media/"):
            filename = urllib.parse.unquote(path[len("/sdg_media/"):])
            file_path = resolve_sdg_media(filename)
            if file_path is not None:
                mime, _ = mimetypes.guess_type(file_path)
                self.send_response(200)
                self.send_header("Content-Type", mime or "application/octet-stream")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                with open(file_path, "rb") as f:
                    self.wfile.write(f.read())
                return
            else:
                self.send_error(404, "SDG media file not found")
                return

        return super().do_GET()


def run_server(port: int = PORT, host: str = HOST):
    os.makedirs(STATIC_DIR, exist_ok=True)
    with socketserver.TCPServer((host, port), USDViewerHandler) as httpd:
        shown = "localhost" if host in ("127.0.0.1", "localhost") else host
        print(f"[*] OpenUSD 3D Studio & SDG Dashboard running at: http://{shown}:{port}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n[*] Shutting down server...")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default=HOST,
                        help="interface to bind (default 127.0.0.1; use 0.0.0.0 to serve the LAN)")
    parser.add_argument("--port", type=int, default=PORT, help=f"port to listen on (default {PORT})")
    args = parser.parse_args()
    run_server(port=args.port, host=args.host)
