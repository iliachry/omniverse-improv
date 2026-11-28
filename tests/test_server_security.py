"""
Security tests for the local Studio server (usd_viewer/server.py).

Starts USDViewerHandler on a free loopback port against a temporary workspace and
checks that path traversal through /sdg_media/ and /api/stage is refused while the
listed stages and SDG media still load. Requests go through http.client so the
raw path (including ``..`` and ``%2e%2e``) reaches the server unnormalised.
"""

import http.client
import json
import os
import socketserver
import threading
import urllib.parse

import pytest
from pxr import Usd, UsdGeom

from usd_viewer import server


@pytest.fixture()
def studio(tmp_path, monkeypatch):
    workspace = tmp_path / "workspace"
    sdg_dir = workspace / "replicator" / "_sdg_output"
    sdg_dir.mkdir(parents=True)
    (sdg_dir / "rgb_0000.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")
    (sdg_dir / "sub").mkdir()
    (sdg_dir / "sub" / "mask 0000.png").write_bytes(b"mask")

    stage_path = workspace / "scenes" / "cube.usda"
    stage_path.parent.mkdir()
    stage = Usd.Stage.CreateNew(str(stage_path))
    UsdGeom.Cube.Define(stage, "/World/Cube")
    stage.GetRootLayer().Save()

    # A USD file and a secret outside the workspace that traversal would reach.
    (tmp_path / "outside.usda").write_text('#usda 1.0\n(\n)\ndef Xform "Hidden" {}\n')
    (tmp_path / "secret.txt").write_text("top secret")

    monkeypatch.setattr(server, "WORKSPACE_DIR", str(workspace))
    monkeypatch.setattr(server, "SDG_DIR", str(sdg_dir))

    httpd = socketserver.TCPServer(("127.0.0.1", 0), server.USDViewerHandler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield {"port": httpd.server_address[1], "tmp": tmp_path}
    finally:
        httpd.shutdown()
        httpd.server_close()


def _get(port, raw_path):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        conn.request("GET", raw_path)
        res = conn.getresponse()
        return res.status, res.read()
    finally:
        conn.close()


def _stage_url(path):
    return "/api/stage?path=" + urllib.parse.quote(path, safe="")


def test_default_bind_is_loopback():
    assert server.HOST == "127.0.0.1"
    assert server.run_server.__defaults__ == (server.PORT, "127.0.0.1")


def test_listed_stage_loads(studio):
    status, body = _get(studio["port"], "/api/stages")
    assert status == 200
    rel_paths = [s["relPath"] for s in json.loads(body)]
    assert rel_paths == ["scenes/cube.usda"]

    status, body = _get(studio["port"], _stage_url("scenes/cube.usda"))
    assert status == 200
    assert "Cube" in body.decode("utf-8")


@pytest.mark.parametrize("attack", [
    "../outside.usda",
    "scenes/../../outside.usda",
    "./scenes/cube.usda",
    "scenes//cube.usda",
    "/etc/passwd",
])
def test_stage_traversal_rejected(studio, attack):
    status, _ = _get(studio["port"], _stage_url(attack))
    assert status == 404


def test_stage_absolute_path_rejected(studio):
    for target in (studio["tmp"] / "outside.usda", studio["tmp"] / "workspace" / "scenes" / "cube.usda"):
        status, _ = _get(studio["port"], _stage_url(str(target)))
        assert status == 404


def test_stage_missing_param_is_400(studio):
    status, _ = _get(studio["port"], "/api/stage")
    assert status == 400


def test_sdg_media_served(studio):
    status, body = _get(studio["port"], "/sdg_media/rgb_0000.png")
    assert status == 200
    assert body.startswith(b"\x89PNG")

    status, body = _get(studio["port"], "/sdg_media/sub/mask%200000.png")
    assert status == 200
    assert body == b"mask"


@pytest.mark.parametrize("attack", [
    "/sdg_media/../../../secret.txt",
    "/sdg_media/../../../../../../etc/passwd",
    "/sdg_media/%2e%2e/%2e%2e/%2e%2e/secret.txt",
    "/sdg_media/%2E%2E%2F%2E%2E%2F%2E%2E%2Fsecret.txt",
    "/sdg_media/..%2f..%2f..%2fsecret.txt",
    "/sdg_media/%252e%252e/%252e%252e/%252e%252e/secret.txt",
    "/sdg_media/" + urllib.parse.quote("/etc/passwd", safe=""),
    "/sdg_media/",
    "/sdg_media/sub",
    "/sdg_media/missing.png",
])
def test_sdg_media_traversal_rejected(studio, attack):
    status, body = _get(studio["port"], attack)
    assert status in (403, 404)
    assert b"top secret" not in body
    assert b"root:" not in body
